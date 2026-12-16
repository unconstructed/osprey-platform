"""Real money for crypto: the fixes from the review, each end to end on fakes (no network). Sells over the
Auto-trade permission's caps go out in legs; only the port forward reaches real money; a strategy, rule or recurring
buy changed in time cancels its swaps not sent yet; no DID in logs; an unclear answer from Privy is never read as
'nothing was sent'; a swap is never signed long after it was asked for and never blocks the queue for good; Privy's
use of the pinned nonce is read back; Osprey's 24-hour buys stay inside Privy's; money moved into a strategy counts
buys on their way; a sell under way finishes through a loss limit's pause; a dry run ending turns crypto off; alerts
reach the owner's own inbox.
"""

import dataclasses
import logging
import uuid
from collections.abc import Iterator
from datetime import timedelta
from decimal import Decimal
from typing import Any

import httpx
import pytest
from conftest import Env
from fakes_real import OWNER_DID, WALLET
from real_world import REAL_KEY, World, make, teardown
from sqlalchemy import select
from test_real_paths import AH, model_account, ok, price, subscribe, swaps_of, trades

from osprey_api import scheduler
from osprey_api.config import get_settings, set_settings
from osprey_api.freepool import rules
from osprey_api.models import CatchUp, InboxMessage, LedgerEntry, RealSignLog, RealSwap, RealWallet, User
from osprey_api.realcrypto import gate, health, reconcile, worker
from osprey_api.realcrypto.coins import by_coin
from osprey_api.realcrypto.privy import Privy
from osprey_api.trading import catchup, controls


@pytest.fixture
def w(env: Env) -> Iterator[World]:
    world = make(env)
    world.deposit(500)
    for coin in ("USDC", "BTC", "ETH"):  # allowances already given: one swap per trade
        token = by_coin(coin)
        assert token is not None
        world.chain.state.allowances[(token.address.lower(), WALLET.lower(), AH)] = 10**30
    yield world
    teardown()


def hand(w: World, coin: str, side: str, usd: float, **body: Any) -> dict[str, Any]:
    out: dict[str, Any] = ok(w.owner.post("/api/trades", json={"coin": coin, "side": side, "usd": usd,
                                                               "idempotencyKey": str(uuid.uuid4())} | body))
    return out


def rule(w: World, template: str, coin: str, **params: Any) -> dict[str, Any]:
    out: dict[str, Any] = ok(w.owner.post("/api/rules", json={"template": template, "mode": "auto", "coins": [coin],
                                                              "params": params}))
    return out


def run_rules(w: World) -> None:
    w.env.advance(minutes=1)
    scheduler.run_job("rules", w.env.clock.now())


def privy_with(w: World, handle: Any) -> None:
    """The worker's Privy client answering through `handle` (the fake's own handler, changed)."""
    client = httpx.Client(base_url="https://api.privy.io", transport=httpx.MockTransport(handle))
    worker.set_services(worker.Services(w.svc.chain, w.svc.zx, Privy(w.privy.app_id, w.privy.secret,
                                                                     w.privy.auth_key, client, sleep=lambda _s: None)))


# --- the Auto-trade permission's caps never stop a sell ---

def test_an_auto_trailing_stop_sells_more_than_the_permission_cap_in_legs(w: World) -> None:
    perm = w.permit()
    assert (perm["maxPerTradeUsd"], perm["maxPerDayUsd"]) == (100.0, 1000.0)  # the real book's grant is capped
    for _ in range(3):
        hand(w, "ETH", "buy", 100)
        w.drive()
    held = w.held("ETH")
    rule(w, "trailing_stop", "ETH", trailPct=10)
    run_rules(w)
    price(w, "ETH", 2400)
    run_rules(w)
    price(w, "ETH", 2000)  # 16% below the high
    run_rules(w)
    [sell] = swaps_of(w, side="sell")
    assert sell.mode == "auto" and sell.usd_cents > 25_000  # about $300, over the $100 cap
    w.drive()
    sell = w.swap(sell.id)
    assert sell.status == "confirmed" and len(sell.fill_ids) >= 3 and w.held("ETH") == 0 < held


@pytest.mark.parametrize("caps", [{"maxPerTradeUsd": 50}, {}])
def test_an_auto_sell_passes_a_lower_cap_and_a_used_day(w: World, caps: dict[str, float]) -> None:
    w.permit(**caps)
    w.hold("ETH", 150 * 10**9)  # 0.15 ETH, $300 at $2,000
    if not caps:  # about $1,000 of Auto trades today first: the permission's day cap is used up
        for _ in range(5):
            w.submit("BTC", "buy", 100, source="rule", mode="auto")
            w.drive()
            w.submit("BTC", "sell", 100, source="rule", mode="auto", sell_all=True)
            w.drive()
        assert len(trades(w)) == 10
    r = w.submit("ETH", "sell", 300, source="rule", mode="auto", sell_all=True)
    assert r.status == "sending", r
    w.drive()
    assert w.held("ETH") == 0 and [s for s in trades(w) if s == ("sell", "ETH")]


# --- only the port forward reaches real money ---

@pytest.mark.parametrize("base,headers", [
    ("https://abc-def.trycloudflare.com", {"Cf-Connecting-Ip": "203.0.113.9", "Cf-Ray": "8a1b2c3d4e5f-LHR"}),
    ("http://localhost:8000", {"Cf-Ray": "8a1b2c3d4e5f-LHR"}),
    ("http://203.0.113.9:8000", {})])
def test_the_real_book_is_refused_from_outside_the_port_forward(w: World, base: str, headers: dict[str, str]) -> None:
    from fastapi.testclient import TestClient

    outside = TestClient(w.env.app, base_url=base, headers={
        "Authorization": f"Bearer {w.env.privy.token(OWNER_DID)}", "X-Osprey-Book": "real", **headers})
    for r in (outside.get("/api/me"), outside.post("/api/permission/grant", json={}),
              outside.post("/api/real-money/crypto", json={"on": True, "confirm": "REAL MONEY"}),
              outside.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 10,
                                                "idempotencyKey": str(uuid.uuid4())})):
        assert (r.status_code, r.json()["error"]["code"]) == (403, "real_money_local_only")
    assert ok(w.owner.get("/api/me"))["userKey"] == REAL_KEY  # the port forward still works
    assert w.swaps() == []


# --- a change cancels the swaps not sent yet ---

def test_switching_a_strategy_to_approve_cancels_its_queued_auto_swaps(w: World) -> None:
    model_account(w.env, 0.6, 0.4)
    w.permit()
    sub = subscribe(w)
    assert [(s.status, s.mode) for s in w.swaps()] == [("queued", "auto"), ("queued", "auto")]
    ok(w.owner.patch(f"/api/subscriptions/{sub['id']}", json={"mode": "approve"}))
    assert [(s.status, s.code) for s in w.swaps()] == [("cancelled", "source_changed")] * 2
    approvals = ok(w.owner.get("/api/approvals"))
    assert sorted(a["coin"] for a in approvals) == ["BTC", "ETH"]  # asked again, in the new mode
    w.drive()
    assert w.fills() == [] and len(w.privy.sent) == 0


def test_changing_a_rule_cancels_its_queued_swap(w: World) -> None:
    w.permit()
    r = rule(w, "buy_at_price", "BTC", usd=50, price=51000, stopLossPct=10)
    run_rules(w)
    [queued] = w.swaps()
    assert queued.status == "queued"
    ok(w.owner.patch(f"/api/rules/{r['id']}", json={"params": {"usd": 50, "price": 40000, "stopLossPct": 10}}))
    assert (w.swap(queued.id).status, w.swap(queued.id).code) == ("cancelled", "source_changed")
    w.drive()
    assert w.fills() == []


# --- no DID in logs ---

def test_health_and_reconciliation_logs_never_carry_the_did(w: World, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    with w.env.session() as s:
        row = s.get(RealWallet, REAL_KEY)
        assert row is not None
        row.signer_ok_at = None
        s.commit()
    w.chain.offline = True
    w.tick()  # the hourly check couldn't run; reconciliation couldn't read the chain
    w.chain.offline = False
    with w.env.session() as s:  # the wallet is short
        reconcile._short(s, REAL_KEY, {"USDC": {"chain": "0", "books": "1", "usd": -1.0}}, w.env.clock.now())
        s.commit()
    w.privy.wallets[next(iter(w.privy.wallets))]["additional_signers"] = []  # Osprey's key is gone
    health.reset()
    w.env.advance(hours=2)
    w.tick()
    text = " ".join(r.getMessage() for r in caplog.records)
    assert "health check" in text and "reconcile" in text and "short" in text
    assert OWNER_DID not in text


# --- Privy's unclear answers ---

@pytest.mark.parametrize("second", ["409", "policy", "nonce_low"])
def test_a_lost_answer_then_a_refusal_waits_for_the_chain(w: World, second: str) -> None:
    calls = {"n": 0}
    orig = w.privy.handle

    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/rpc"):
            calls["n"] += 1
            if calls["n"] == 1:
                w.privy.fail_next.insert(0, "lost")  # Privy signed and sent it; the answer was lost
                if second == "nonce_low":
                    w.privy.replies.clear()  # and it kept no reply: the same request again is 'nonce too low'
                return orig(request)
            if calls["n"] == 2 and second == "409":
                return httpx.Response(409, json={"error": "in progress", "code": "conflict"})
            if calls["n"] == 2 and second == "policy":
                return httpx.Response(400, json={"error": "denied", "code": "policy_violation"})
            if calls["n"] == 2 and second == "nonce_low":
                w.privy.replies.clear()
                w.chain.mine()
        return orig(request)

    privy_with(w, handle)
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    swap = w.swap(r.swap.id)
    assert swap.status == "working" and len(w.privy.sent) == 1  # it may have gone: the chain decides
    assert gate.crypto_on(w.env.session(), REAL_KEY)  # not taken for a break-in
    w.env.advance(minutes=1)
    w.drive()
    assert w.swap(r.swap.id).status == "confirmed" and len(w.fills()) == 1 and w.cash() == 45_000
    assert len(w.privy.sent) == 1


# --- a swap's time ---

def test_turned_off_for_days_then_on_signs_nothing_old(w: World) -> None:
    w.privy.fail_sends = ["timeout", "timeout", "timeout"]  # never reached Privy
    r = w.submit("BTC", "buy", 80)
    assert r.swap is not None
    w.tick()
    ok(w.owner.post("/api/real-money/crypto", json={"on": False}))
    for _ in range(3):
        w.env.advance(minutes=11)
        w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "swap_unknown")  # ended at its unused nonce, never signed again
    w.env.advance(days=3)
    ok(w.owner.post("/api/real-money/crypto", json={"on": True, "confirm": "REAL MONEY"}))
    for _ in range(3):
        w.tick()
        w.chain.mine()
        w.env.advance(seconds=5)
    assert len(w.privy.sent) == 0 and w.fills() == [] and w.swap(r.swap.id).status == "failed"
    with w.env.session() as s:  # reconciliation keeps looking for it at that nonce for a day
        assert s.scalars(select(RealSignLog).where(RealSignLog.outcome == "resolved")).first() is not None


def test_an_outage_ends_the_swap_and_frees_the_queue(w: World) -> None:
    w.hold("BTC", 2 * 10**9)  # 0.002 BTC, $100
    w.privy.fail_sends = ["timeout"] * 60  # Privy isn't reached for 35 minutes
    first = w.submit("BTC", "buy", 50).swap
    assert first is not None
    for _ in range(4):
        w.tick()
        w.env.advance(minutes=9)
    assert (w.swap(first.id).status, w.swap(first.id).code) == ("failed", "swap_unknown")
    w.privy.fail_sends = []  # Privy is back
    sell = w.submit("BTC", "sell", 50).swap
    assert sell is not None
    w.drive()
    assert w.swap(sell.id).status == "confirmed" and trades(w) == [("sell", "BTC")]


# --- a step is signed once; the nonce Osprey pins is read back ---

def lost_then_hidden(w: World) -> tuple[str, Any]:
    """An automatic buy whose signing went to Privy with no answer back, and that Osprey's node doesn't see: after
    10 minutes it ends unknown, never signed again. Returns the swap's id and the hidden transaction."""
    w.permit()
    before = len(w.privy.sent)
    w.privy.fail_sends = ["lost"]
    r = w.submit("BTC", "buy", 50, source="rule", mode="auto")
    assert r.swap is not None
    w.tick()
    hidden = w.chain.mempool.pop()
    for _ in range(3):
        w.env.advance(minutes=6)
        w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "swap_unknown") and len(w.privy.sent) == before + 1
    return r.swap.id, hidden


def runs_late(w: World, hidden: Any) -> None:
    w.chain.mempool.insert(0, hidden)
    w.chain.mine()
    for _ in range(3):  # reconciliation runs once the wallet is quiet
        w.env.advance(minutes=6)
        w.tick()


@pytest.mark.parametrize("honour", [True, False])
def test_an_unclear_signing_is_never_signed_again_even_after_a_swap_went_through(w: World, honour: bool) -> None:
    w.privy.honour_nonce = honour  # whether Privy keeps the nonce Osprey sets: a swap going through can't tell
    hand(w, "ETH", "buy", 10)
    w.drive()
    with w.env.session() as s:
        assert gate.crypto_on(s, REAL_KEY)
    swap_id, hidden = lost_then_hidden(w)
    assert len(w.privy.sent) == 2  # the hand buy, then attempt 0: nothing signed again
    runs_late(w, hidden)
    assert w.swap(swap_id).status == "confirmed" and len(w.fills()) == 2 and len(w.privy.sent) == 2


def test_a_late_swap_at_the_nonce_osprey_set_is_booked_once(w: World) -> None:
    swap_id, hidden = lost_then_hidden(w)
    runs_late(w, hidden)
    assert w.swap(swap_id).status == "confirmed" and len(w.fills()) == 1
    assert w.chain.balance(WALLET, "USDC") == 450 * 10**6
    with w.env.session() as s:
        assert gate.crypto_on(s, REAL_KEY)


def test_a_transaction_at_another_nonce_turns_crypto_off(w: World, monkeypatch: pytest.MonkeyPatch) -> None:
    real_read = w.svc.chain.transaction

    def elsewhere(tx_hash: str) -> Any:
        info = real_read(tx_hash)
        return None if info is None else dataclasses.replace(info, nonce=info.nonce + 1)

    monkeypatch.setattr(w.svc.chain, "transaction", elsewhere)  # Privy didn't keep the nonce Osprey pinned
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.drive()
    with w.env.session() as s:
        assert not gate.crypto_on(s, REAL_KEY)
        assert s.scalars(select(InboxMessage).where(InboxMessage.kind == "real_money_off")).first() is not None
    assert len(w.fills()) == 1  # it ran, so it is booked


def test_a_late_swap_at_another_nonce_is_booked_and_turns_crypto_off(w: World,
                                                                       monkeypatch: pytest.MonkeyPatch) -> None:
    swap_id, hidden = lost_then_hidden(w)
    real_read = w.svc.chain.transaction

    def elsewhere(tx_hash: str) -> Any:
        info = real_read(tx_hash)
        return None if info is None else dataclasses.replace(info, nonce=info.nonce + 1)

    monkeypatch.setattr(w.svc.chain, "transaction", elsewhere)  # Privy didn't keep the nonce Osprey set
    runs_late(w, hidden)
    assert w.swap(swap_id).status == "confirmed" and len(w.fills()) == 1  # it ran, so it is booked
    with w.env.session() as s:
        assert not gate.crypto_on(s, REAL_KEY)
        off = s.scalars(select(InboxMessage).where(InboxMessage.kind == "real_money_off")).first()
        assert off is not None and "another transaction number" in off.body


# --- Osprey's 24 hours inside Privy's ---

def test_buys_across_midnight_stay_inside_privys_24_hours(w: World) -> None:
    usdc = by_coin("USDC")
    assert usdc is not None
    w.chain.state.allowances[(usdc.address.lower(), WALLET.lower(), AH)] = 0  # each buy approves its amount
    w.deposit(1000)
    now = w.env.clock.now()
    w.env.advance(seconds=(now.replace(hour=22, minute=0) + timedelta(days=1) - now).total_seconds())

    def trade(side: str, usd: float, **body: Any) -> str:
        w.privy.now = w.env.clock.now().timestamp()  # Privy's 24 hours on the same clock
        r = w.owner.post("/api/trades", json={"coin": "BTC", "side": side, "usd": usd,
                                              "idempotencyKey": str(uuid.uuid4())} | body)
        out = r.json()
        w.drive()
        return str(out.get("code") or out.get("status") or out["error"]["code"])

    day1 = [trade("buy", 100) for _ in range(5)] + [trade("sell", 250)] + [trade("buy", u) for u in (100, 100, 50)]
    w.env.advance(hours=2, minutes=30)  # 00:30 the next day: the calendar day's cap starts again
    day2 = [trade("sell", 500, all=True)] + [trade("buy", 100) for _ in range(5)]
    assert "real_day_cap" not in day1 and day2.count("real_day_cap") == 3, (day1, day2)
    with w.env.session() as s:
        assert gate.crypto_on(s, REAL_KEY)  # never a policy refusal, so never turned off
    assert not [x for x in w.swaps() if x.code == "policy_denied"]


def test_a_price_under_half_the_policys_warns_once_a_day(w: World) -> None:
    price(w, "BTC", 20000)  # the policy was made at $50,000
    with w.env.session() as s:
        row = s.get(RealWallet, REAL_KEY)
        assert row is not None
        row.signer_ok_at = None
        s.commit()
    w.tick()
    w.env.advance(hours=1, minutes=1)
    w.tick()
    with w.env.session() as s:
        notes = s.scalars(select(InboxMessage).where(InboxMessage.kind == "real_policy_prices")).all()
    assert sorted(n.user_key for n in notes) == sorted([REAL_KEY, "privy:" + OWNER_DID])


# --- money moved into a strategy counts buys on their way ---

def test_a_strategy_cant_take_cash_a_buy_on_its_way_will_spend(w: World) -> None:
    w.permit()
    hand(w, "BTC", "buy", 100)
    w.tick()  # signed, in the mempool
    r = w.owner.post("/api/subscriptions", json={"strategy": "steady-mix", "allocationUsd": 500, "mode": "auto"})
    assert (r.status_code, r.json()["error"]["code"]) == (400, "not_enough_cash")
    w.drive()
    assert w.cash() == 40_000


# --- a loss limit's pause and a sell under way ---

def test_a_sell_under_way_finishes_through_a_loss_limit_pause(w: World) -> None:
    w.permit()
    w.hold("BTC", 9 * 10**9)  # 0.009 BTC, $450: five legs
    r = w.submit("BTC", "sell", 450, source="rule", mode="auto", sell_all=True)
    assert r.swap is not None
    w.tick()
    w.chain.mine()
    w.tick()
    assert len(w.fills()) == 1
    with w.env.session() as s:
        user = s.get(User, REAL_KEY)
        assert user is not None
        controls.pause_everything(s, user, w.env.clock.now(), "daily_loss_limit")
        s.commit()
    w.drive()
    swap = w.swap(r.swap.id)
    assert swap.status == "confirmed" and w.held("BTC") == 0


# --- going live after a dry run ---

def test_the_end_of_a_dry_run_turns_crypto_off(env: Env) -> None:
    w = make(env, real_money_crypto_dry_run=True)
    try:
        with env.session() as s:
            row = s.get(RealWallet, REAL_KEY)
            assert row is not None and row.on_in_dry_run
            assert gate.turn_off_where_not_set_up(s, env.clock.now()) == 0  # still a dry run: stays on
        set_settings(dataclasses.replace(get_settings(), real_money_crypto_dry_run=False))
        with env.session() as s:
            assert gate.turn_off_where_not_set_up(s, env.clock.now()) == 1
            assert not gate.crypto_on(s, REAL_KEY)
        ok(w.owner.post("/api/real-money/crypto", json={"on": True, "confirm": "REAL MONEY"}))
        with env.session() as s:
            row = s.get(RealWallet, REAL_KEY)
            assert row is not None and not row.on_in_dry_run
            assert gate.turn_off_where_not_set_up(s, env.clock.now()) == 0
    finally:
        teardown()


# --- what the owner must see, whichever book the app is on ---

def test_alerts_reach_the_owners_own_inbox_and_demo_counts_the_real_book(w: World) -> None:
    ok(w.env.client.post("/api/admin/real-money/crypto/off",
                         headers={"Authorization": f"Bearer {get_settings().admin_token}"}))
    demo = w.env.privy_client(OWNER_DID)
    titles = [m["title"] for m in ok(demo.get("/api/inbox"))]
    assert "Real money: Real money for crypto is off" in titles
    status = ok(demo.get("/api/real-money"))
    assert status["realBook"]["unread"] >= 1 and status["realBook"]["approvals"] == 0
    assert status["realBook"]["cryptoOn"] is False
    assert "realBook" not in ok(w.env.privy_client("did:privy:someone").get("/api/real-money"))


# --- catch-up and rules wait while an outcome is unknown ---

def test_an_unknown_outcome_is_not_retried_until_a_day_passes(w: World) -> None:
    model_account(w.env, 0.6, 0.4)
    w.permit()
    w.privy.fail_sends = ["timeout"] * 6  # never reached Privy
    sub = subscribe(w)
    for _ in range(3):
        w.tick()
        w.env.advance(minutes=11)
    w.tick()
    unknown = [s for s in w.swaps() if s.code == "swap_unknown"]
    assert unknown
    w.privy.fail_sends = []
    with w.env.session() as s:
        rows = s.scalars(select(CatchUp).where(CatchUp.subscription_id == sub["id"])).all()
        assert {r.cause for r in rows} >= {"swap_unknown"}
    coin = unknown[0].coin
    before = len(swaps_of(w, coin=coin))
    catchup.retry_due(w.env.session(), w.env.clock.now())
    catchup.catch_up(w.env.session(), REAL_KEY, w.env.clock.now(), "real_on", sub["id"])
    assert len(swaps_of(w, coin=coin)) == before  # nothing made again while it may have run
    w.env.advance(hours=25)
    catchup.retry_due(w.env.session(), w.env.clock.now())
    assert len(swaps_of(w, coin=coin)) > before  # a day without it: tried again


# --- a lasting price gap ---

def test_a_lasting_price_gap_tries_less_often_and_is_said_once_a_day(w: World) -> None:
    w.permit()
    hand(w, "ETH", "buy", 100)
    w.drive()
    rule(w, "trailing_stop", "ETH", trailPct=10)
    run_rules(w)
    price(w, "ETH", 2400)
    run_rules(w)
    w.zx.worse_pct = Decimal("2")  # 0x 2% worse than Coinbase for the whole hour (a fast fall, a USDC wobble)
    price(w, "ETH", 2000)
    for _ in range(60):
        run_rules(w)
        w.drive(rounds=5)
    with w.env.session() as s:
        codes = s.scalars(select(RealSwap.code).where(RealSwap.source == "rule")).all()
        notes = s.scalars(select(InboxMessage).where(InboxMessage.user_key == REAL_KEY,
                                                     InboxMessage.kind == "blocked")).all()
        said = s.scalars(select(LedgerEntry).where(LedgerEntry.user_key == REAL_KEY,
                                                   LedgerEntry.kind == "blocked")).all()
    assert set(codes) == {"price_gap"}
    assert rules.GAP_FAST <= len(codes) <= rules.GAP_FAST + 4  # each minute 5 times, then every 15 minutes
    assert len(notes) == 1 and len(said) == 1
    w.zx.worse_pct = Decimal("0")  # the gap closes: the stop sells at the next try
    for _ in range(16):
        run_rules(w)
        w.drive(rounds=5)
    assert trades(w)[-1] == ("sell", "ETH")

