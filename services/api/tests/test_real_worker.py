"""Real money for crypto, the swap worker (realcrypto/worker.py) on fakes, driven by tick() with no thread and no
network: a swap is checked again, quoted and checked against 0x's rules, written ahead with its nonce, signed by
Osprey's key through Privy, followed to its receipt and booked from it. Every way a swap could run twice is tried
here: lost answers, unknown outcomes, the same nonce signed again, a restart in every state, a second worker.
"""

import dataclasses
import logging
from collections.abc import Iterator
from datetime import timedelta
from decimal import Decimal
from typing import Any

import pytest
from conftest import Env
from fakes_real import ALLOWANCE_HOLDER, PRICES, RPC_URL, WALLET, WALLET_ID, ZEROX_KEY, convert
from real_world import REAL_KEY, REF, World, make, teardown
from sqlalchemy import select

from osprey_api import db
from osprey_api.config import get_settings, set_settings
from osprey_api.models import (
    CatchUp,
    InboxMessage,
    LedgerEntry,
    RealSignLog,
    Subscription,
    TradeIntentRecord,
    User,
    set_setting,
)
from osprey_api.realcrypto import book, calldata, policy, worker
from osprey_api.realcrypto.coins import RealCoin, by_coin
from osprey_api.trading import catchup, subscriptions

USDC_UNITS = 10**6
BTC = 10**12  # 1 BTC in the books' 1e-12 units
FAKE_GAS = 10_000_000  # FakeChain's gas price (wei)


class Crash(BaseException):
    """The process dies here (not an Exception, so nothing in the worker catches it)."""


@pytest.fixture
def w(env: Env) -> Iterator[World]:
    world = make(env)
    world.deposit(500)
    yield world
    teardown()


# --- helpers ---

def coin_of(name: str) -> RealCoin:
    c = by_coin(name)
    assert c is not None
    return c


def token(name: str) -> str:
    return coin_of(name).address


def allow(w: World, coin: str, amount: int) -> None:
    """An allowance the wallet already gave 0x's AllowanceHolder."""
    w.chain.state.allowances[(token(coin).lower(), WALLET.lower(), ALLOWANCE_HOLDER)] = amount


def bought_btc(usdc_units: int) -> int:
    """What FakeChain pays out in cbBTC units for `usdc_units` (0.1% worse than its prices)."""
    return convert(coin_of("USDC"), coin_of("BTC"), usdc_units, {k: Decimal(v) for k, v in PRICES.items()},
                   Decimal("0.1"))


def rows(w: World, swap_id: str | None = None) -> list[RealSignLog]:
    with w.env.session() as s:
        q = select(RealSignLog).order_by(RealSignLog.seq)
        return list(s.scalars(q if swap_id is None else q.where(RealSignLog.swap_id == swap_id)))


def entries(w: World, kind: str) -> list[LedgerEntry]:
    with w.env.session() as s:
        return list(s.scalars(select(LedgerEntry).where(LedgerEntry.user_key == REAL_KEY, LedgerEntry.kind == kind)
                              .order_by(LedgerEntry.seq)))


def inbox(w: World) -> list[InboxMessage]:
    with w.env.session() as s:
        return list(s.scalars(select(InboxMessage).where(InboxMessage.user_key == REAL_KEY)
                              .order_by(InboxMessage.seq)))


def owed(w: World) -> list[CatchUp]:
    with w.env.session() as s:
        return list(s.scalars(select(CatchUp).where(CatchUp.user_key == REAL_KEY)))


def strategy(w: World, target: float = 0.5, usd: int = 300) -> str:
    """An Osprey mix in Auto on the real book (BTC only), whose decision queues a strategy swap. Returns its id."""
    w.permit()
    now = w.env.clock.now()
    with w.env.session() as s:
        user = s.get(User, REAL_KEY)
        assert user is not None
        sub = subscriptions.create(s, user, now, strategy="dip-buy-btc", allocation_cents=usd * 100, mode="auto")
        subscriptions.emit(s, sub, {"BTC": target}, "A dip.", now, "test")
        return sub.id


def sends(w: World) -> list[dict[str, Any]]:
    """The transactions Privy's fake signed and handed to the chain (a replayed answer is not a new one)."""
    return w.privy.sent


def mine_and_tick(w: World, n: int = 1) -> None:
    for _ in range(n):
        w.chain.mine()
        w.tick()


# --- the happy path ---

def test_a_buy_approves_exactly_then_swaps_and_books_the_receipt(w: World) -> None:
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    (approve,) = w.rpc()
    tx = approve["params"]["transaction"]
    assert calldata.same(tx["to"], token("USDC")) and tx["nonce"] == 0 and tx["chain_id"] == 8453
    spender, amount = calldata.decode_call(calldata.APPROVE, bytes.fromhex(tx["data"][2:]))
    assert calldata.same(spender, ALLOWANCE_HOLDER) and amount == 50 * USDC_UNITS  # exact, never unlimited
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.step, swap.nonce) == ("working", "approve", 0) and w.fills() == []
    w.drive()
    swap = w.swap(r.swap.id)
    assert swap.status == "confirmed" and len(w.rpc()) == 2
    exec_tx = w.rpc()[1]["params"]["transaction"]
    assert calldata.same(exec_tx["to"], ALLOWANCE_HOLDER) and exec_tx["nonce"] == 1
    assert w.chain.allowance(WALLET, "USDC") == 0  # the swap used exactly what was approved
    gas = (46_000 + 180_000) * FAKE_GAS + 2 * 1_500_000_000_000  # gasUsed x price + l1Fee, both transactions
    assert int(swap.gas_wei) == gas
    (fill,) = w.fills()
    assert fill.qty_e12 == bought_btc(50 * USDC_UNITS) * 10**4 and fill.usd_cents == 5_000
    assert fill.fee_cents == book.fee_cents(gas, Decimal("2000")) and fill.price > Decimal(50_000)
    assert w.cash() == 45_000 and w.held("BTC") == fill.qty_e12
    assert w.chain.balance(WALLET, "USDC") == 450 * USDC_UNITS
    (trade,) = entries(w, "trade")
    assert book.BASESCAN + str(swap.tx_hash) in f"{trade.title} {trade.detail}"
    with w.env.session() as s:
        rec = s.scalar(select(TradeIntentRecord).where(TradeIntentRecord.key.like("decision:manual:%")))
        assert rec is not None and rec.status == "filled" and rec.fill_id == fill.id
    log = rows(w)
    assert [(x.step, x.outcome) for x in log] == [("approve", "requested"), ("approve", "sent"),
                                                ("approve", "resolved"), ("swap", "requested"), ("swap", "sent"),
                                                ("swap", "resolved")]
    assert [x.nonce for x in log] == [0, 0, 0, 1, 1, 1] and log[-1].tx_hash == swap.tx_hash
    # the sign log keeps a hash of the calldata, never the calldata
    stored = " ".join(str(getattr(x, c.key)) for x in log for c in RealSignLog.__table__.columns)
    assert all(len(x.data_sha256) == 64 and len(x.selector) == 10 for x in log)
    assert tx["data"][10:] not in stored and exec_tx["data"][10:] not in stored


def test_no_approve_when_the_allowance_is_enough(w: World) -> None:
    allow(w, "USDC", 100 * USDC_UNITS)
    w.submit("BTC", "buy", 50)
    w.drive()
    (only,) = w.rpc()
    assert calldata.same(only["params"]["transaction"]["to"], ALLOWANCE_HOLDER)
    assert w.chain.allowance(WALLET, "USDC") == 50 * USDC_UNITS and len(w.fills()) == 1


def test_a_sell_runs_in_legs_of_at_most_the_trade_cap(w: World) -> None:
    w.hold("BTC", 7 * BTC // 1000)  # $350
    r = w.submit("BTC", "sell", 350)
    assert r.swap is not None and r.swap.qty_e12 == 7 * BTC // 1000
    w.drive(rounds=80)
    swap = w.swap(r.swap.id)
    fills = w.fills()
    assert swap.status == "confirmed" and swap.leg == 3 and len(fills) == 4
    assert all(f.usd_cents <= 10_000 for f in fills) and [f.at for f in fills] == sorted(f.at for f in fills)
    assert sum(f.qty_e12 for f in fills) == 7 * BTC // 1000 and w.held("BTC") == 0
    assert w.chain.balance(WALLET, "BTC") == 0 and len(sends(w)) == 8  # an exact approve per leg, then its swap
    assert swap.fill_ids == [f.id for f in fills]


def test_a_failed_middle_leg_keeps_the_legs_before_it(w: World) -> None:
    w.hold("BTC", 5 * BTC // 1000)  # $250: three legs
    allow(w, "BTC", 10**8)
    r = w.submit("BTC", "sell", 250)
    assert r.swap is not None
    w.tick()
    mine_and_tick(w)  # leg 0 booked
    w.tick()  # leg 1 signed
    assert w.swap(r.swap.id).leg == 1 and len(sends(w)) == 2
    w.chain.revert_next = True
    mine_and_tick(w)
    swap = w.swap(r.swap.id)
    (fill,) = w.fills()
    assert (swap.status, swap.code) == ("failed", "swap_failed") and swap.fill_ids == [fill.id]
    assert w.held("BTC") == 5 * BTC // 1000 - fill.qty_e12
    with w.env.session() as s:
        rec = s.scalar(select(TradeIntentRecord).where(TradeIntentRecord.key.like("decision:manual:%")))
        assert rec is not None and rec.status == "filled"  # what was sold stays sold


# --- failures ---

def test_a_revert_books_only_the_gas_and_a_strategy_trade_is_owed(w: World) -> None:
    allow(w, "USDC", 10**9)
    sub = strategy(w)
    (swap,) = w.swaps()
    w.tick()
    w.chain.revert_next = True
    mine_and_tick(w)
    swap = w.swap(swap.id)
    assert (swap.status, swap.code) == ("failed", "swap_failed")
    assert int(swap.gas_wei) == 60_000 * FAKE_GAS + 1_500_000_000_000
    assert w.fills() == [] and w.cash(sub) == 30_000 and w.chain.balance(WALLET, "USDC") == 500 * USDC_UNITS
    (blocked,) = entries(w, "blocked")
    assert blocked.title == "Not traded: buy $100.00 of BTC" and "Network fee paid: $" in blocked.detail
    (row,) = owed(w)
    assert (row.subscription_id, row.coin, row.cause) == (sub, "BTC", "swap_failed")
    assert [m.title for m in inbox(w) if m.kind == "blocked"] == ["A trade was not made"]


def test_a_lost_answer_is_replayed_with_the_same_key(w: World) -> None:
    allow(w, "USDC", 10**9)
    w.privy.fail_sends = ["lost"]  # Privy sent it; the answer never arrived
    w.submit("BTC", "buy", 50)
    w.drive()
    first, again = w.rpc()
    assert first == again and len(sends(w)) == 1 and len(w.fills()) == 1  # exactly one transaction
    assert [x.outcome for x in rows(w)] == ["requested", "sent", "resolved"]


def test_an_unknown_outcome_with_the_nonce_used_is_found_and_never_sent_again(w: World) -> None:
    allow(w, "USDC", 10**9)
    w.privy.fail_sends = ["lost", "timeout", "timeout"]  # it went, then no answer at all
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.nonce, swap.tx_hash) == ("working", 0, None)
    assert [x.outcome for x in rows(w)] == ["requested", "timeout"]
    w.env.advance(minutes=11)
    w.tick()  # the transaction waits at the nonce: nothing new is signed
    assert len(w.rpc()) == 3 and len(sends(w)) == 1
    w.drive()
    swap = w.swap(r.swap.id)
    assert swap.status == "confirmed" and len(sends(w)) == 1 and len(w.rpc()) == 3
    assert len(w.fills()) == 1 and w.chain.balance(WALLET, "USDC") == 450 * USDC_UNITS
    last = rows(w)[-1]
    assert (last.outcome, last.tx_hash, last.idempotency_key) == ("resolved", swap.tx_hash, f"{swap.id}:0:swap:0")


def auto(w: World, coin: str, side: str, usd: float, **kw: Any) -> Any:
    """An automatic trade (a rule's, in Auto) on the real book: its time is its deadline plus 10 minutes."""
    return w.submit(coin, side, usd, source="rule", mode="auto", **kw)


def test_an_unknown_outcome_with_the_nonce_unmoved_ends_unknown_and_is_never_signed_again(w: World) -> None:
    allow(w, "USDC", 10**9)
    w.permit()
    w.privy.fail_sends = ["timeout", "timeout", "timeout"]  # it never reached Privy, but Osprey can't know that
    r = auto(w, "BTC", "buy", 50)
    assert r.swap is not None
    w.tick(n=5)
    assert len(sends(w)) == 0 and w.swap(r.swap.id).step == "swap"  # under 10 minutes: it waits
    w.env.advance(minutes=10)
    w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "swap_unknown") and len(sends(w)) == 0
    keys = [x.idempotency_key for x in rows(w) if x.outcome == "requested"]
    assert keys == [f"{r.swap.id}:0:swap:0"]  # signed once, never again
    assert w.fills() == [] and w.cash() == 50_000


def test_a_nonce_used_by_another_transaction_ends_the_swap_without_signing_again(w: World) -> None:
    allow(w, "USDC", 10**9)
    w.privy.fail_sends = ["timeout", "timeout", "timeout"]  # it never reached Privy
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    w.chain.send(WALLET, "0x" + "12" * 20, b"", 0, 0)  # you sent something yourself at that nonce
    w.chain.mine()
    w.tick(n=3)
    assert w.swap(r.swap.id).status == "working"  # time for a slow provider to show it
    w.env.advance(minutes=5)
    w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "swap_unknown") and sends(w) == [] and w.fills() == []
    assert rows(w)[-1].outcome == "resolved" and w.cash() == 50_000
    assert swap.code not in catchup.PASSING  # nothing retries it while it may still have run


@pytest.mark.parametrize("state", ["before_send", "after_send", "after_hash", "between_steps", "while_booking"])
def test_a_restart_in_every_state_swaps_at_most_once(w: World, state: str, monkeypatch: pytest.MonkeyPatch) -> None:
    if state != "between_steps":
        allow(w, "USDC", 10**9)
    w.permit()
    r = auto(w, "BTC", "buy", 50)  # an automatic swap: 10 minutes after a restart it is still in its time
    assert r.swap is not None
    real_send = w.svc.privy.send_transaction

    def die_before(*a: Any, **k: Any) -> Any:
        raise Crash

    def die_after(*a: Any, **k: Any) -> Any:
        real_send(*a, **k)
        raise Crash

    def die_booking(*a: Any, **k: Any) -> Any:
        raise Crash

    if state == "before_send":
        monkeypatch.setattr(w.svc.privy, "send_transaction", die_before)
    elif state == "after_send":
        monkeypatch.setattr(w.svc.privy, "send_transaction", die_after)
    if state in ("before_send", "after_send"):
        with pytest.raises(Crash):
            w.tick()
        monkeypatch.undo()
    elif state == "after_hash":
        w.tick()
        assert w.swap(r.swap.id).tx_hash is not None
    elif state == "between_steps":
        w.tick()
        mine_and_tick(w)
        swap = w.swap(r.swap.id)
        assert (swap.status, swap.step, swap.nonce) == ("working", None, None)
    else:
        w.tick()
        monkeypatch.setattr(book, "book_leg", die_booking)
        w.chain.mine()
        with pytest.raises(Crash):
            w.tick()
        monkeypatch.undo()
        assert w.fills() == [] and w.swap(r.swap.id).status == "working"
    worker.reset()  # the restart: nothing kept in memory
    w.env.advance(minutes=10)
    w.drive()
    swap = w.swap(r.swap.id)
    swaps_sent = [s for s in sends(w) if calldata.same(s["to"], ALLOWANCE_HOLDER)]
    if state == "before_send":  # signed in the log, maybe sent: never signed again, it ends unknown
        assert (swap.status, swap.code) == ("failed", "swap_unknown") and swaps_sent == [] and w.fills() == []
        assert w.cash() == 50_000
        return
    assert swap.status == "confirmed" and len(w.fills()) == 1
    assert len(swaps_sent) == 1 and w.chain.balance(WALLET, "USDC") == 450 * USDC_UNITS and w.cash() == 45_000


# --- deadlines and the queue ---

def test_a_strategy_swap_past_its_deadline_expires_and_is_owed(w: World) -> None:
    sub = strategy(w)
    (swap,) = w.swaps()
    w.chain.offline = True
    w.tick()
    assert (w.swap(swap.id).status, w.swap(swap.id).code) == ("queued", "chain_offline")
    w.env.advance(minutes=11)
    w.tick()
    swap = w.swap(swap.id)
    assert (swap.status, swap.code) == ("expired", "chain_offline") and w.rpc() == []
    (row,) = owed(w)
    assert (row.subscription_id, row.cause) == (sub, "chain_offline")


def test_a_stuck_swap_holds_the_queue_and_sends_one_note(w: World) -> None:
    allow(w, "USDC", 10**9)
    first = w.submit("BTC", "buy", 50).swap
    w.tick()  # signed; it never mines
    second = w.submit("BTC", "buy", 20).swap
    assert first is not None and second is not None
    for _ in range(20):
        w.env.advance(minutes=2)
        w.tick()
    one = w.swap(first.id)
    assert (one.status, one.code) == ("working", "stuck") and len(sends(w)) == 1
    assert w.swap(second.id).status == "expired"  # it waited behind the stuck one, then its deadline passed
    notes = [m for m in inbox(w) if m.kind == "real_swap_stuck"]
    assert len(notes) == 1
    w.drive()
    assert w.swap(first.id).status == "confirmed" and len(w.fills()) == 1 and len(sends(w)) == 1


def test_fifo_across_hand_and_automatic_swaps(w: World) -> None:
    allow(w, "USDC", 10**9)
    sub = strategy(w, target=0.2)  # $60 of BTC
    w.submit("ETH", "buy", 40)
    w.submit("BTC", "buy", 30, source="recurring", source_id="rec-1")
    order = [s.id for s in w.swaps()]
    assert len(order) == 3 and w.swaps()[0].pool_key == sub
    for _ in range(30):
        assert sum(s.status == "working" for s in w.swaps()) <= 1  # one swap per wallet at a time
        w.tick()
        w.chain.mine()
    first_signed = list(dict.fromkeys(x.swap_id for x in rows(w)))
    assert first_signed == order and all(s.status == "confirmed" for s in w.swaps())


# --- the switch and the controls ---

def test_switching_off_cancels_queued_swaps_books_the_one_in_flight_and_catches_up_when_on(w: World) -> None:
    allow(w, "USDC", 10**9)
    hand = w.submit("BTC", "buy", 50).swap
    w.tick()
    sub = strategy(w)
    assert hand is not None and len(w.swaps()) == 2
    r = w.owner.post("/api/real-money/crypto", json={"on": False})
    assert r.status_code == 200, r.text
    queued = w.swaps()[1]
    assert (queued.status, queued.code) == ("cancelled", "real_money_off")
    (row,) = owed(w)
    assert (row.subscription_id, row.cause) == (sub, "real_money_off")
    mine_and_tick(w)
    assert w.swap(hand.id).status == "confirmed" and len(w.fills()) == 1  # what was sent is booked
    r = w.owner.post("/api/real-money/crypto", json={"on": True, "confirm": "REAL MONEY"})
    assert r.status_code == 200, r.text
    again = w.swaps()[-1]
    assert again.status == "queued" and again.pool_key == sub and catchup.TAGS["real_on"] in str(again.signal_id)


@pytest.mark.parametrize("control", ["kill_switch", "paused", "subscription_stopped"])
def test_controls_set_after_acceptance_stop_the_swap_before_signing(w: World, control: str) -> None:
    sub = strategy(w)
    (swap,) = w.swaps()
    now = w.env.clock.now()
    with w.env.session() as s:
        if control == "kill_switch":
            set_setting(s, "kill_switch", True, now)
        elif control == "paused":
            user = s.get(User, REAL_KEY)
            assert user is not None
            user.paused, user.pause_reason = True, "user"
        else:
            found = s.get(Subscription, sub)
            assert found is not None
            found.status = "stopped"
        s.commit()
    w.tick()
    swap = w.swap(swap.id)
    assert (swap.status, swap.code) == ("failed", control) and w.rpc() == []


def test_policy_denied_turns_crypto_off(w: World) -> None:
    allow(w, "USDC", 10**9)
    w.privy.policies["deny-all"] = {**w.privy.policies[w.policy_id], "id": "deny-all", "rules": []}
    w.privy.wallets[WALLET_ID]["additional_signers"][0]["override_policy_ids"] = ["deny-all"]
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "policy_denied") and len(w.rpc()) == 1 and sends(w) == []
    assert [x.outcome for x in rows(w)] == ["requested", "denied"]
    assert w.owner.get("/api/real-money").json()["crypto"]["on"] is False
    assert any(m.kind == "real_money_off" for m in inbox(w))


def test_a_swap_that_takes_another_token_turns_crypto_off(w: World) -> None:
    allow(w, "USDC", 10**9)
    w.chain.fund(WALLET, "ETH", 10**17)  # 0.1 WETH the books don't count
    w.chain.steal_next = (token("ETH"), 10**16)
    w.submit("BTC", "buy", 50)
    w.drive()
    assert len(w.fills()) == 1  # what came in is booked
    assert w.owner.get("/api/real-money").json()["crypto"]["on"] is False


# --- before anything is signed ---

def test_the_sign_log_row_is_committed_before_privy_is_called(w: World) -> None:
    seen: list[tuple[int, list[str]]] = []
    real_rpc = w.privy._rpc

    def spy(request: Any, body: dict[str, Any], wallet_id: str) -> Any:
        with db.new_session() as s:
            outcomes = [x.outcome for x in s.scalars(select(RealSignLog).where(
                RealSignLog.idempotency_key == request.headers["privy-idempotency-key"],
                RealSignLog.nonce == body["params"]["transaction"]["nonce"]))]
        seen.append((body["params"]["transaction"]["nonce"], outcomes))
        return real_rpc(request, body, wallet_id)

    w.privy._rpc = spy  # type: ignore[method-assign]
    w.submit("BTC", "buy", 50)
    w.drive()
    assert seen == [(0, ["requested"]), (1, ["requested"])]


@pytest.mark.parametrize(("variant", "code"), [("wrong_recipient", "quote_failed"), ("transfer_from", "quote_failed"),
                                               ("foreign_spender", "quote_failed"), ("trailing", "quote_failed"),
                                               ("not_settler", "quote_failed"), ("gap", "price_gap"),
                                               ("no_liquidity", "quote_failed")])
def test_a_bad_quote_signs_nothing_not_even_the_approve(w: World, variant: str, code: str) -> None:
    w.zx.variant = variant
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", code) and w.rpc() == [] and rows(w) == []
    assert w.cash() == 50_000 and w.chain.allowance(WALLET, "USDC") == 0


def test_a_price_rise_over_the_total_cap_is_refused_before_signing(w: World) -> None:
    w.hold("BTC", 9 * BTC // 1000)  # $450 of BTC
    r = w.submit("BTC", "buy", 40)  # $490 in all: under the $500 cap
    assert r.status == "sending" and r.swap is not None
    for feed in (w.chain.prices, w.zx.prices):
        feed["BTC"] = Decimal(55_000)
    w.env.set_price("BTC", 55_000)  # now $495 of BTC, so $535 with this buy
    w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "real_total_cap") and w.rpc() == []


def test_lowered_caps_stop_queued_swaps_before_signing(w: World) -> None:
    w.submit("BTC", "buy", 10)
    w.drive()  # the worker has read Osprey's policy
    signed = len(w.rpc())
    first = w.submit("BTC", "buy", 80).swap
    second = w.submit("BTC", "buy", 80).swap
    assert first is not None and second is not None
    set_settings(dataclasses.replace(get_settings(), real_money_crypto_max_trade_usd=50))
    w.tick()
    assert (w.swap(first.id).status, w.swap(first.id).code) == ("failed", "real_trade_cap")
    worker.reset()  # the policy is read again: it was made for the old caps
    w.tick()
    assert (w.swap(second.id).status, w.swap(second.id).code) == ("failed", "policy_changed")
    assert len(w.rpc()) == signed


# --- dry run and the one worker ---

def test_a_dry_run_quotes_but_signs_nothing_and_owes_nothing(env: Env) -> None:
    w = make(env, real_money_crypto_dry_run=True)
    try:
        w.deposit(500)
        r = w.submit("BTC", "buy", 50)
        strategy(w)
        assert r.swap is not None
        w.drive()
        assert [s.status for s in w.swaps()] == ["dry_run", "dry_run"]
        assert w.rpc() == [] and rows(w) == [] and w.fills() == []
        assert any(path.endswith("/quote") for path, _, _ in w.zx.requests)
        assert w.cash() == 20_000 and w.chain.balance(WALLET, "USDC") == 500 * USDC_UNITS and owed(w) == []
        assert any("Dry run" in e.title + e.detail for e in entries(w, "real_money"))
    finally:
        teardown()


class _Conn:
    def __init__(self, got: bool, calls: list[str]) -> None:
        self.got, self.calls = got, calls

    def execute(self, statement: Any, params: Any = None) -> Any:
        self.calls.append(str(statement))
        got = self.got
        return type("R", (), {"scalar": lambda _self: got})()

    def close(self) -> None:
        self.calls.append("close")


class _Engine:
    def __init__(self, got: bool, calls: list[str]) -> None:
        self.dialect = type("D", (), {"name": "postgresql"})()
        self.got, self.calls = got, calls

    def connect(self) -> _Conn:
        return _Conn(self.got, self.calls)


def test_a_second_worker_cannot_start(w: World, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(db, "get_engine", lambda: _Engine(False, calls))  # another process holds the lock
    assert worker.start(w.env.clock) is False
    assert any("pg_try_advisory_lock" in c for c in calls) and calls[-1] == "close"
    calls.clear()
    monkeypatch.setattr(db, "get_engine", lambda: _Engine(True, calls))
    try:
        assert worker.start(w.env.clock) is True
        assert worker.start(w.env.clock) is False  # and not twice in one process
    finally:
        worker.stop()
    assert any("pg_advisory_unlock" in c for c in calls) and calls[-1] == "close"


def test_nothing_runs_without_the_services(w: World) -> None:
    worker.set_services(None)
    w.submit("BTC", "buy", 50)
    w.tick(n=3)
    assert w.swaps()[0].status == "queued" and w.rpc() == [] and worker.start(w.env.clock) is False


def test_failures_log_no_secret(w: World, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    allow(w, "USDC", 10**9)
    w.submit("BTC", "buy", 50)
    w.privy.fail_sends = ["500", "500", "500"]
    w.tick()
    w.zx.status = 401
    w.submit("ETH", "buy", 20)
    w.drive()
    w.chain.offline = True
    w.submit("BTC", "buy", 20)
    w.tick(n=3)
    assert any(r.name.startswith("osprey_api") for r in caplog.records)
    text = caplog.text + " ".join(f"{r.title} {r.detail}" for r in entries(w, "blocked"))
    for secret in (RPC_URL, "RPCKEY", ZEROX_KEY, w.privy.secret, w.privy.auth_key.split(":")[-1][:40]):
        assert secret not in text


def test_osprey_stops_a_coins_approvals_at_the_day_limit_even_if_privy_doesnt(w: World) -> None:
    """Osprey counts each token's approvals over 24 hours itself (the sign log), coins as well as USDC, against the
    policy's per-token day limit. So the day cap holds even if Privy's grouped 24-hour sum didn't (here: every request
    in a bucket of its own, as if Privy spelled the token differently each time)."""
    buckets = iter(range(10**6))
    w.privy._group = lambda agg, tx: f"bucket-{next(buckets)}"  # type: ignore[method-assign]
    w.hold("BTC", 4 * BTC // 1000)  # $200
    lim = next(x for x in policy.limits(REF) if x.coin == "BTC")
    now = w.env.clock.now()
    with w.env.session() as s:  # approvals of cbBTC earlier today: 95% of the day limit, less half a leg
        s.add(RealSignLog(at=now - timedelta(hours=23), user_key=REAL_KEY, swap_id="earlier", step="approve",
                          nonce=0, chain_id=8453, to=calldata.address(token("BTC")), selector="0x095ea7b3",
                          data_sha256="0" * 64, amount=str(lim.per_day * 19 // 20 - 100_000),
                          idempotency_key="earlier", outcome="requested"))
        s.commit()
    r = w.submit("BTC", "sell", 100)
    assert r.swap is not None
    w.tick(5)
    assert w.rpc() == []  # waits: nothing signed
    w.env.advance(minutes=10)
    w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("expired", "swap_expired") and w.rpc() == [] and w.fills() == []
    w.env.advance(hours=1)  # the earlier approvals have left the 24 hours
    again = w.submit("BTC", "sell", 100)
    assert again.swap is not None
    w.drive()
    assert w.swap(again.swap.id).status == "confirmed" and len(w.rpc()) == 2  # its approve, then its swap
