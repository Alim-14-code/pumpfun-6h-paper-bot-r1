# Breakout-Pop Scalper — Pump.fun 6H Paper Bot Sprint

A deterministic paper-trading bot for the [Pump.fun 6H Paper Bot Sprint](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) on make.fun. It trades 10 SOL of paper money on a 6-hour pump.fun bonding-curve replay, ranked by net PnL.

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Alim-14-code/pumpfun-6h-paper-bot-r1/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Alim-14-code/pumpfun-6h-paper-bot-r1/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

## Strategy

Two tiers, one exit discipline (see [STRATEGY.md](STRATEGY.md) for the full write-up):

- **Main tier — breakout pops.** Buys a curve whose price just jumped ≥30% over the last 3 trades, on several distinct buyers and positive net SOL flow, once the curve is ≥100 slots old (past the launch burst). Small one-shot buys (0.01 SOL); no pyramiding.
- **Filler tier — guardrail pace.** While the run's own fills/coins lag the pace needed for the 20-coin guardrail, it opens smaller 0.01 SOL positions on looser pops (≥10% over 3 trades). Fillers are real momentum trades, not instant round trips, so the guardrail doesn't bleed fees.
- **Exits (both tiers).** Half off at +12% take-profit; the rest rides a 10% trailing stop armed at +8%; hard stop at −8%; exit on flow fade, a single ≥2 SOL sell, or 600 slots held.

Fully deterministic: decisions use only the batch stream, no clock, no randomness, insertion-ordered iteration only. The grader executes it twice and the action logs match byte for byte.

## Files

- `main.ts` — entrypoint (`node /bot/main.ts`).
- `strategy.ts` — the strategy (all trading logic).
- `vendor/agentfun-bot.ts` — the kit's SDK shim, vendored byte for byte.
- `LICENSE`, `README.md`, `STRATEGY.md`.

## Local grade (dev window)

```
node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process --worktree
```

Dev result: net PnL −0.0145 SOL, 53 fills over 24 coins, 24 round trips, win rate 20.8%, max drawdown 0.18% — guardrails met. The bot is near breakeven on the dev window: market PnL ≈ −0.003 SOL with fees ≈ −0.0115 SOL. Stress (20 resampled windows): median −0.02 SOL, all 20 copies lost money. Four contiguous 6-hour slices of the dev window: −0.011 to −0.031 SOL, all guardrail-passing. So on the final 6-hour window it most likely lands slightly negative and needs one of its ~22 small positions to catch a runner to finish above zero.
