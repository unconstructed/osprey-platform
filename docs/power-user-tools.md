# Power-user tools on Test it first

Built 2026-12-20, steps 1 to 3 of the owner's power-user plan (the "Power-user tools: build plan" doc). Step 4,
bring your own strategy, is not built.

Every Test it first (a stock mix's or a stock rule's) now also gives, under **Deeper look** on its result:

1. **Range of outcomes.** The test's daily returns are resampled into 2,000 other paths of the same length, in
   blocks of 20 sessions (about a month, so calm and rough stretches stay together), with a fixed seed so the same
   test gives the same range. Shown: typical (50th percentile), a bad run (10th) and the worst 1 in 20 (5th) yearly
   return, and the worst fall of a 1-in-20 bad path (95th percentile of the worst falls). Plus return per bump (the
   Sharpe ratio, daily, times the square root of 252) for the test and the S&P 500.
2. **What if trading costs twice as much?** The same test with every trading cost doubled (`Plan.cost_mult` = 2),
   shown beside the normal one, with a warning when the doubled one loses money and the normal one doesn't.
3. **Nearby settings.** Each number the customer set is nudged 20% down and up (whole settings to a whole number,
   a step of one when 20% rounds back), and the test rerun. One or two settings: every combination (up to 3 x 3,
   the pick in the middle); three or more: each setting alone. A mix nudges its drift band (or points band) and its
   drop guard; a rule every setting but a dollar amount. A neighbour outside the allowed range, or one the settings
   refuse, is skipped, not run. **Solid** when every neighbour keeps at least 70% of the pick's yearly return (the
   lab's plateau rule), **fragile** when one doesn't.

Where: `services/engine/src/osprey_engine/testextras.py` (pure) and `stocktest.add_extras`; the API checks and
stores them with the result (`routes/internal.py`); the app shows them (`apps/mobile/src/screens/strategies/
powerTools.ts`, `stockParts.tsx`). Types: `StockTestRange`, `StockTestDoubleCosts`, `StockTestNearby` in
`packages/shared/src/api.ts`. A test run before this has none of them, and the card leaves Deeper look out.

**Cost and load.** On 10 years of daily bars one backtest takes about 0.4 s for a mix and about 1 s for a rule; the
extras add about 1 to 15 s to a test (the most for a rule with six settings: 12 nudged runs). The nearby runs stop
after 60 s (`EXTRAS_BUDGET_S`, placeholder) and the rest show as "out of time", so a test stays inside its 3-minute
lease. The plan's per-user cap of 5 grids a day is not built: each test runs its grid once and is reused for 24
hours, and one test is in flight per customer, so the cap isn't needed at this speed.

Placeholders: 2,000 paths, 20-session blocks, the 20% nudge, the 70% line, the 60 s budget.
