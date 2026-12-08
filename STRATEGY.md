# Strategy notes — Breakout-Pop Scalper

## What the dev data showed

The dev window (24h, Nov 2026: 1,222 mints, ~127k trades) was analysed before any
strategy was written:

- Buying a fresh pop works only briefly. After a +20% move over 5 trades, the median
  price 30 trades later is +6.7% — but after a −20% dump the median is below 1.0, so
  mean reversion is a losing lane and pops must be exited fast.
- Chasing momentum with big stakes loses badly (the kit's pilot momentum bot: −9.6 SOL,
  5.8% win rate). Size is the enemy: a 0.01 SOL round trip pays ~4.6% in curve + tx
  fees, so small trades need a real move to clear costs.
- "Established runner" entries (buying curves crossing 25–40 SOL real reserve) looked
  good in raw price stats (median max +61% from first rq≥30) but lost in the replay
  (−0.22 to −0.55 SOL across exit variants): the spike is brief, fills land 2 slots
  late, and the stop cuts the position before the spike.
- Buying every new coin ("sniper", ~700 coins) loses −0.65 SOL. Selectivity is essential.

## The bot

- **Main entry:** price up ≥30% over the last 3 trades, ≤60% over the last 10 trades
  (not overextended), ≥4 buys / ≥4 distinct buyers / net ≥0.3 SOL over the last
  10 trades, no single wallet over 60% of buy SOL, last trade a buy, real SOL 1–40,
  age 100–3,000 slots, ≤2 entries per curve, 300-slot cooldown. Trade-count windows
  (not slot windows) adapt to how fast a curve actually trades.
- **Size:** 0.01 SOL first buy, one-shot (no pyramid — adds bought the top in testing).
  Max 4 main positions; total exposure capped at 3 SOL (drawdown guard).
- **Exits:** sell half at +12%; trailing stop 10% armed at +8%; hard stop −8%;
  exit when net flow over 30 slots < −0.5 SOL, on any single sell ≥2 SOL, or after
  600 slots held while up <10%.
- **Filler tier:** while the run's fills/coins lag the pace for 22 coins / 44 fills
  over 6h of block time, it opens 0.01 SOL positions on looser pops (≥10% over
  3 trades, ≥3 buyers, net flow > 0, real SOL 1–20), max 2 open, same exits.
  Fillers exist only to clear the 20-coin guardrail with real trades; instant
  probe round trips were tried and cost ~0.0009 SOL each in fees alone.
- **Slippage:** buys at 200 bps — fills more than 2% worse than the decision price
  are rejected instead of chased. On fast pops this avoids buying the top.

## Results (dev window, grade-local, process driver)

| Metric | Value |
|---|---|
| Net PnL | −0.0145 SOL |
| Fills / coins / round trips | 53 / 24 / 24 |
| Win rate | 20.8% |
| Max drawdown | 0.18% |
| Fees (curve + tx) | 0.0059 + 0.0056 SOL |
| Guardrails | met (24 coins ≥ 0.01 SOL round trips, drawdown ≤ 50%) |
| Determinism | L1 regrade reproduced byte for byte |

Market PnL is ≈ −0.003 SOL; the −0.0145 total is mostly the ~0.0115 SOL fee bill
on 24 tiny round trips. Gains are concentrated: 3 coins made 86% of the gains.
Stress (20 resampled windows): median −0.02 SOL, p10 −0.03, p90 −0.01 — all 20
copies lost money; the dev score sits above 16 of 20. The same picture on four
contiguous 6-hour slices of the dev window (the final window's length): −0.0107,
−0.0248, −0.0308, −0.0163 SOL, all passing guardrails with exactly 22 coins each.
So the bot is robustly slightly negative, not a one-window fluke: about −0.001 SOL
per tiny round trip after latency and fees. On the final window it needs one of its
~22 small positions to catch a runner to land above zero.

## What was tried and dropped

- Slot-window breakout (pilot-style): −1.0 SOL.
- Sniper on every new coin: −0.65 SOL.
- Runner tier (rq 25–40 entries): −0.22…−0.55 SOL in all exit variants.
- Fixed-hold exits (no stop/trail): −0.33…−0.49 SOL — stops save money here.
- Pyramiding into strength: worse than one-shot at every size.
- Instant probe round trips for the guardrail: ~−0.0009 SOL each.
