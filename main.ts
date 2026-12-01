import { LAMPORTS_PER_SOL, runBot, type BuyInput, type SellInput } from './vendor/makefun-bot.ts';

const SOL = LAMPORTS_PER_SOL;

const STAKE_LAMPORTS = (SOL * 8n) / 100n;
const MIN_BUY_LAMPORTS = (SOL * 12n) / 1000n;
const MIN_REAL_RESERVE = (SOL * 12n) / 10n;
const BUY_SLIPPAGE_BPS = 800;
const SELL_SLIPPAGE_BPS = 1000;

const MAX_COIN_AGE_SLOTS = 10800;
const MIN_TRADES_TO_ENTER = 10;
const LOOKBACK_TRADES = 10;
const ENTRY_RISE_BPS = 600;
const MAX_JUMP_BPS = 800;
const MAX_RUNUP_BPS = 10000;
const FLOW_WINDOW_SLOTS = 600;
const FLOW_BUY_SELL_NUM = 3;
const FLOW_BUY_SELL_DEN = 2;

const TAKE_PROFIT_BPS = 12000;
const STOP_LOSS_BPS = 9000;
const TRAIL_DROP_BPS = 8500;
const MAX_HOLD_SLOTS = 3600;

interface CoinTrack {
  createdSlot: number;
  firstPrice: number;
  prices: number[];
  peakPrice: number;
  lastTradeSlot: number;
  flow: { slot: number; buy: boolean; sol: bigint }[];
  entrySlot: number;
}

const traded = new Set<string>();
const coins = new Map<string, CoinTrack>();

function priceOf(curve: { virtual_token_reserves: bigint; virtual_quote_reserves: bigint }): number {
  const t = curve.virtual_token_reserves;
  if (t === 0n) return 0;
  return Number(curve.virtual_quote_reserves) / Number(t);
}

function track(mint: string, slot: number): CoinTrack {
  let c = coins.get(mint);
  if (c === undefined) {
    c = {
      createdSlot: slot,
      firstPrice: 0,
      prices: [],
      peakPrice: 0,
      lastTradeSlot: slot,
      flow: [],
      entrySlot: -1,
    };
    coins.set(mint, c);
  }
  return c;
}

function prune(nowSlot: number): void {
  if (coins.size <= 5000) return;
  for (const [mint, c] of coins) {
    if (!traded.has(mint) && c.lastTradeSlot < nowSlot - 20000) coins.delete(mint);
  }
}

await runBot({
  onBatch(state, batch) {
    const slot = batch.slot;
    const orders: Array<BuyInput | SellInput> = [];
    const txFee = state.txFeeLamports();
    const caps = state.hello.caps;

    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const c = track(e.mint, e.slot);
        c.createdSlot = e.slot;
        continue;
      }
      if (e.event === 'TradeEvent') {
        const curve = state.curves.get(e.mint);
        if (curve === undefined) continue;
        const c = track(e.mint, e.slot);
        const p = priceOf(curve);
        if (p > 0) {
          if (c.firstPrice === 0) c.firstPrice = p;
          c.prices.push(p);
          if (c.prices.length > 24) c.prices.shift();
        }
        c.lastTradeSlot = e.slot;
        c.flow.push({ slot: e.slot, buy: e.is_buy, sol: BigInt(e.sol_amount) });
        continue;
      }
      if (e.event === 'CompleteEvent') coins.delete(e.mint);
    }

    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      const c = coins.get(f.mint);
      if (c === undefined) continue;
      if (f.side === 'buy') c.entrySlot = f.slot;
      if (f.side === 'sell') {
        c.entrySlot = -1;
        c.peakPrice = 0;
      }
    }

    const pendingSell = new Set<string>();
    for (const p of state.pending.values()) {
      if (p.order.side === 'sell') pendingSell.add(p.order.mint);
    }
    for (const [mint, holding] of state.positions) {
      if (pendingSell.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const p = priceOf(curve);
      if (p <= 0) continue;
      const c = coins.get(mint);
      const cost = holding.cost_lamports;
      if (cost === 0n) continue;
      const valueBps = Math.round((Number(holding.token_amount) * p * 10000) / Number(cost));
      if (c !== undefined) {
        if (c.entrySlot >= 0 && p > c.peakPrice) c.peakPrice = p;
      }
      const ageSlots = c !== undefined && c.entrySlot >= 0 ? slot - c.entrySlot : 0;
      let exit = false;
      if (valueBps >= TAKE_PROFIT_BPS) exit = true;
      else if (valueBps <= STOP_LOSS_BPS) exit = true;
      else if (
        c !== undefined &&
        c.entrySlot >= 0 &&
        c.peakPrice > 0 &&
        p * 10000 <= c.peakPrice * TRAIL_DROP_BPS
      ) {
        exit = true;
      } else if (c !== undefined && c.entrySlot >= 0 && ageSlots >= MAX_HOLD_SLOTS) {
        exit = true;
      }
      if (exit && orders.length < caps.max_orders_per_batch) {
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
      }
    }

    let free = state.freeCashLamports();
    let slotsOpen = caps.max_open_positions - state.committedPositionCount();
    const selling = new Set<string>();
    for (const o of orders) if (o.side === 'sell') selling.add(o.mint);
    slotsOpen += selling.size;

    for (const e of batch.events) {
      if (orders.length >= caps.max_orders_per_batch) break;
      if (slotsOpen <= 0) break;
      if (e.event !== 'TradeEvent' && e.event !== 'CreateEvent') continue;
      const mint = e.mint;
      const c = coins.get(mint);
      const curve = state.curves.get(mint);
      if (c === undefined || curve === undefined || curve.complete) continue;
      if (traded.has(mint)) continue;
      if (state.positions.has(mint)) continue;
      if (slot - c.createdSlot > MAX_COIN_AGE_SLOTS) continue;
      if (c.prices.length < MIN_TRADES_TO_ENTER) continue;
      if (curve.real_quote_reserves < MIN_REAL_RESERVE) continue;

      const latest = c.prices[c.prices.length - 1];
      const idx = c.prices.length - 1 - LOOKBACK_TRADES;
      const base = idx >= 0 ? c.prices[idx] : c.prices[0];
      if (base <= 0 || latest <= 0) continue;
      const riseBps = Math.round(((latest - base) / base) * 10000);
      if (riseBps < ENTRY_RISE_BPS) continue;
      if (c.firstPrice > 0) {
        const runupBps = Math.round(((latest - c.firstPrice) / c.firstPrice) * 10000);
        if (runupBps > MAX_RUNUP_BPS) continue;
      }
      let steady = true;
      const startJ = c.prices.length > 11 ? c.prices.length - 11 : 1;
      for (let j = startJ; j < c.prices.length; j++) {
        const prev = c.prices[j - 1];
        if (prev > 0 && (c.prices[j] - prev) / prev > MAX_JUMP_BPS / 10000) {
          steady = false;
          break;
        }
      }
      if (!steady) continue;
      let buySol = 0n;
      let sellSol = 0n;
      for (const f of c.flow) {
        if (f.slot < slot - FLOW_WINDOW_SLOTS) continue;
        if (f.buy) buySol += f.sol;
        else sellSol += f.sol;
      }
      if (buySol === 0n) continue;
      if (buySol * BigInt(FLOW_BUY_SELL_DEN) < sellSol * BigInt(FLOW_BUY_SELL_NUM)) continue;

      const cap = state.maxBuyLamports(mint);
      if (cap < MIN_BUY_LAMPORTS) continue;
      const amount = cap < STAKE_LAMPORTS ? cap : STAKE_LAMPORTS;
      if (free < amount + txFee) continue;

      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
      traded.add(mint);
      free -= amount + txFee;
      slotsOpen -= 1;
    }

    prune(slot);
    return orders;
  },
});
