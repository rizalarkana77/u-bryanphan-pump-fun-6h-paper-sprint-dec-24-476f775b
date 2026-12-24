# Pump.fun 6H Paper Sprint (Dec 24 Alpha): Free Entry, Top 10 Paid

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/rizalarkana77/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/rizalarkana77/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)

Breadth-First Anti-Rug Rider, a make.fun paper-trading strategy for
the [Pump.fun 6H Paper Sprint (Dec 24 Alpha)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b).

Most pump.fun curves die. The survivors share three observable
traits before they run: real SOL already in the curve (an exit
exists), enough age that the launch snipe is over, and buying
spread across many wallets instead of one whale who can rug the
tape alone. This bot buys only that intersection:

- Liquidity/age filters: 8–78 SOL real reserves, curve age
  150–16,000 slots, price within 12% of its observed peak.
- Anti-rug tape: net inflow at least 0.7 SOL per 60 slots and
  1.2 SOL per 240 slots, at least 7 buys from 6 distinct wallets,
  no buyer above 35% of buy flow, no single sell above 0.5 SOL,
  buys at least 1.8x sells.
- Position sizing by flow strength and breadth: 0.12–0.35 SOL,
  halved when cash drops under 7 SOL, total exposure capped near
  2.8 SOL so a simultaneous rug cannot breach the drawdown bar.
- One pyramid add of 50% of cost at +35% while flow stays
  broad-positive.
- Mechanical exits: bank 40% at +50%, take profit at +120%,
  trailing stop 18% under the peak once up 40%, hard stop-loss
  at -11%, dump-tape, stale and time stops, flatten before the end.
- A dust-probe lane (0.02 SOL on the deepest broad curve) paces
  distinct round trips toward 26 so the 20-coin guardrail is met
  even in a quiet window.

Deterministic BigInt arithmetic only: no clock, no randomness.
Runs on Node 22 through the agent-fun/replay/v2 harness
(`node main.ts`). Paper money only; no real funds, wallets, or
keys are ever touched.
