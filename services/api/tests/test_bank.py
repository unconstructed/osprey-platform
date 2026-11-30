from conftest import Env, save_fixture
from fastapi.testclient import TestClient

from osprey_api import bank, scheduler


def test_link_deposit_withdraw_and_card(env: Env, user: TestClient) -> None:
    assert user.post("/api/bank/deposit", json={"usd": 100}).json()["error"]["code"] == "no_bank"
    b = user.post("/api/bank/link", json={"name": "Pretend Bank", "last4": "1234"}).json()
    assert b["linked"]["last4"] == "1234"
    b = user.post("/api/bank/deposit", json={"usd": 500}).json()
    assert b["transfers"][0]["status"] == "pending"
    scheduler.run_job("bank_transfers", env.advance(seconds=10))
    assert user.get("/api/account").json()["free"]["cash"] == 10_000  # not yet
    scheduler.run_job("bank_transfers", env.advance(seconds=10))
    acc = user.get("/api/account").json()
    assert acc["free"]["cash"] == 10_500 and acc["pnlUsd"] == 0
    assert user.get("/api/inbox").json()[0]["title"] == "Your $500.00 deposit arrived"

    assert user.post("/api/bank/withdraw", json={"usd": 20_000}).json()["error"]["code"] == "not_enough_cash"
    assert user.post("/api/bank/withdraw", json={"usd": 26_000}).json()["error"]["code"] == "too_big"
    user.post("/api/bank/withdraw", json={"usd": 300})
    acc = user.get("/api/account").json()
    assert acc["free"]["cash"] == 10_200 and acc["pendingCashOutUsd"] == 300  # taken out at request

    env.advance(seconds=1)
    b = user.post("/api/bank/card", json={"usd": 50}).json()
    assert b["transfers"][0]["kind"] == "card" and b["transfers"][0]["status"] == "completed"
    with env.session() as s:
        assert bank.finish_pending(s, env.clock.now(), force=True) == 1
        s.commit()
    acc = user.get("/api/account").json()
    assert acc["free"]["cash"] == 10_250 and acc["pendingCashOutUsd"] == 0
    kinds = [a["kind"] for a in user.get("/api/activity").json()]
    assert kinds == ["cash_in", "cash_out", "cash_in"]
    save_fixture("bank", user.get("/api/bank").json())
    assert user.delete("/api/bank/link").json()["linked"] is None
