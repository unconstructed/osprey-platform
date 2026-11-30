"""Contract examples the other tests don't write: health, history, one strategy with its model account, the rule
templates, a hold-mix rebalance and an error. packages/shared/src/contract.ts checks every fixture against api.ts."""

from conftest import ENGINE_TOKEN, Env, save_fixture
from fastapi.testclient import TestClient


def test_more_contract_examples(env: Env, user: TestClient) -> None:
    save_fixture("health", env.client.get("/api/health").json())
    engine = {"Authorization": f"Bearer {ENGINE_TOKEN}"}
    for minutes, value in ((0, 10000), (5, 10012.5)):
        env.advance(minutes=minutes)
        r = env.client.post("/api/internal/model-accounts/steady-mix", headers=engine, json={
            "startedAt": "2026-11-30T12:00:00Z", "startUsd": 10000, "valueUsd": value, "maxDrawdownPct": 0.4,
            "targets": {"BTC": 0.24, "ETH": 0.16}, "at": env.clock.now().isoformat()})
        assert r.json() == {"ok": True}
    strategy = env.client.get("/api/strategies/steady-mix").json()
    assert strategy["modelAccount"]["returnPct"] == 0.12 and len(strategy["modelAccount"]["series"]) == 2
    save_fixture("strategy", strategy)
    save_fixture("rule-templates", user.get("/api/rules/templates").json())

    assert user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 500}).status_code == 200
    assert user.put("/api/hold-mix", json={"cryptoSharePct": 40, "btcSplitPct": 50}).status_code == 200
    rebalance = user.post("/api/hold-mix/rebalance").json()  # the mix defaults to Approve: two approvals wait
    assert {(r["status"], r["approval"]["coin"], r["approval"]["side"], r["approval"]["source"])
            for r in rebalance["results"]} == {("pending", "BTC", "buy", "hold_mix"), ("pending", "ETH", "buy",
                                                                                         "hold_mix")}
    save_fixture("hold-mix-rebalance", rebalance)
    env.advance(minutes=5)
    save_fixture("history", user.get("/api/account/history?range=1d").json())

    err = user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 0.5})
    assert err.status_code == 400 and err.json()["error"]["code"] == "too_small"
    save_fixture("error", err.json())
