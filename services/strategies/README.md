# osprey-strategies (placeholders)

`osprey_strategies` holds the three **placeholder** strategies of the testnet alpha as pure decision functions
(standard library only, no I/O, deterministic). They exist so testers see trades within hours. They are not
tested by the lab, their settings ranges are placeholders, and none of this code comes from the lab.

The lab's published Python package replaces them later (strategy code comes from the lab as a package, never
copied in).

| slug | level | idea |
|---|---|---|
| `steady-mix` | Steady | BTC, ETH and cash at a set mix, rebalanced when a coin drifts out of its band |
| `dip-buy-btc` | Balanced | buys BTC after a fall from its recent high, sells on a bounce or a stop-loss |
| `momentum-bold` | Bold | holds the strongest few coins of the lookback, rotates on a schedule |

Each module exports `SPEC` and `decide(history, settings, state, now) -> Decision | None`
(see `docs/alpha-spec.md`, section 7). `catalog.ALL` lists all three; `catalog.by_slug(slug)` finds one.

Guardrails use the level limits in `base.LEVELS` (copied from the spec's table; keep in step with
`packages/shared/risk-levels.json`).

```
uv run ruff check . && uv run mypy . && uv run pytest
```
