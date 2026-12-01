[![make.fun](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/Riodisyaaa/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/Riodisyaaa/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

# Six-Hour Pump.fun Paper Trading Sprint

A Solana trading bot that paper-trades pump.fun memecoins on a replay of
fresh chain data (protocol `agent-fun/replay/v2`, harness `pumpfun-replay/v2`).

Bounty: https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05

## Strategy

Fresh-momentum trading with strict, mechanical exits — built for a 6-hour
window of *unseen* coins, not for the dev window's particular coins:

- **Enter** only on confirmed steady fresh momentum: a coin created within
  the last ~39 minutes of slots, price up >= 6% over its last 10 trades
  with NO single trade jumping more than +8% (organic flow, not one whale
  spike), buy-dominated trailing flow (>= 1.5x buy SOL vs sell SOL over
  ~2 minutes), a real SOL reserve of at least 1.2 SOL, and not already run
  away (+100% from first sight is too late). One entry per coin, ever —
  no re-entry after an exit. About 140 round trips per 24h of dev data
  (~35 per 6h), safely above the 20-trip guardrail.
- **Size**: target 0.08 SOL per entry, capped by the harness at 1% of the
  coin's real SOL reserve per batch of orders, and never under 0.012 SOL so
  a completed round trip clears the 0.01 SOL guardrail bar.
- **Exit** fast in a bleed market: take-profit +20% vs cost, stop-loss
  -10%, trailing stop (price -15% off its peak since entry), or a max
  hold of ~13 minutes. Small quick profits beat waiting for a big runner
  the bleed usually takes back first. At most 5 open positions, at
  most 16 orders per batch.
- **Fully deterministic**: every decision comes from the harness state and
  the current batch only — no clock, no environment, no randomness. The
  two grading runs produce byte-identical action logs.

## Layout

- `main.ts` — the strategy (entrypoint, run as `node main.ts`).
- `vendor/makefun-bot.ts` — the kit's bot shim, vendored byte-for-byte
  from `sdk/ts/makefun-bot.ts`.
- `README.md`, `LICENSE`, `.makefun/owner.json` — entry metadata.

## Grade locally

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

## License

MIT — see `LICENSE`.
