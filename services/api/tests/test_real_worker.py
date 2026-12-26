"""Real money for crypto, the swap worker (realcrypto/worker.py) on fakes, driven by tick() with no thread and no
network: a coin is set up once, a swap is checked again, written ahead, signed by Osprey's key through Privy as an
order at CoW, followed on the chain and booked from the settlement's receipt. Every way a swap could run twice, or be
lost, is tried here: lost answers from Privy and CoW, orders nobody fills, a restart in every state, a second worker.
"""

import dataclasses
import logging
from collections.abc import Iterator
from decimal import Decimal
from typing import Any

import pytest
from conftest import Env
from fakes_real import ATTACKER, PRICES, RELAYER, RPC_URL, WALLET, WALLET_ID, convert
from real_world import REAL_KEY, World, make, teardown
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
from osprey_api.realcrypto import book, calldata, cow, worker
from osprey_api.realcrypto.coins import RealCoin, by_coin
from osprey_api.trading import catchup, subscriptions

USDC_UNITS = 10**6
BTC = 10**12  # 1 BTC in the books' 1e-12 units
SETUP = 2_000  # what one approval's network fee takes on the fake chain, in USDC units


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


def bought_btc(usdc_units: int) -> int:
    """What reaches the wallet, in cbBTC units, for `usdc_units`: 0.1% worse than the prices, less CoW's 0.2%."""
    whole = convert(coin_of("USDC"), coin_of("BTC"), usdc_units, {k: Decimal(v) for k, v in PRICES.items()},
                    Decimal("0.1"))
    return whole - whole * 2 // 1000


def rows(w: World, swap_id: str | None = None) -> list[RealSignLog]:
    with w.env.session() as s:
        q = select(RealSignLog).order_by(RealSignLog.seq)
        return list(s.scalars(q if swap_id is None else q.where(RealSignLog.swap_id == swap_id)))


def said(w: World) -> list[tuple[str, str]]:
    return [(x.step, x.outcome) for x in rows(w)]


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


def auto(w: World, coin: str, side: str, usd: float, **kw: Any) -> Any:
    """An automatic trade (a rule's, in Auto) on the real book: its time is its deadline plus 10 minutes."""
    return w.submit(coin, side, usd, source="rule", mode="auto", **kw)


def mine_and_tick(w: World, n: int = 1) -> None:
    for _ in range(n):
        w.chain.mine()
        w.tick()


def run_out(w: World) -> None:
    """The order in flight runs out: two minutes pass on the chain, and the worker looks."""
    w.env.advance(minutes=2)
    mine_and_tick(w)


def usdc(w: World) -> int:
    return w.chain.balance(WALLET, "USDC")


# --- the happy path ---

def test_a_buy_sets_up_both_coins_once_then_swaps_and_books_the_receipt(w: World) -> None:
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    (tx,) = w.approvals()
    assert calldata.same(tx["to"], token("USDC")) and tx["value"] == 0 and tx["chain_id"] == 8453
    assert bytes.fromhex(tx["data"][2:]) == calldata.encode_call(calldata.APPROVE, RELAYER, calldata.UNLIMITED)
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.step) == ("working", "approve") and w.fills() == []
    w.drive()
    swap = w.swap(r.swap.id)
    assert swap.status == "confirmed" and swap.step is None
    assert [calldata.address(t["to"]) for t in w.approvals()] == [token("USDC").lower(), token("BTC").lower()]
    (order,) = w.orders()  # one order, for exactly this, paid to the wallet itself
    assert calldata.same(order["receiver"], WALLET) and order["sellAmount"] == str(50 * USDC_UNITS)
    assert (calldata.same(order["sellToken"], token("USDC")) and calldata.same(order["buyToken"], token("BTC")))
    least = cow.floor(coin_of("USDC"), coin_of("BTC"), 50 * USDC_UNITS, Decimal(50_000))
    assert order["buyAmount"] == str(least) and least == 98_400  # $50 less 1.5% and $0.05, at $50,000
    assert (order["kind"], order["partiallyFillable"], order["feeAmount"]) == ("sell", False, "0")
    (fill,) = w.fills()
    got = bought_btc(50 * USDC_UNITS)
    assert fill.qty_e12 == got * 10**4 and fill.usd_cents == 5_000 and w.chain.balance(WALLET, "BTC") == got == 99_701
    assert fill.fee_cents == 10 and fill.price > Decimal(50_000)  # CoW's fee: 0.2% of $49.95
    assert w.cash() == 50_000 - 5_000 - 2 and w.held("BTC") == fill.qty_e12  # each setup: $0.002, booked as a cent
    assert usdc(w) == 450 * USDC_UNITS - 2 * SETUP
    (trade,) = entries(w, "trade")
    assert book.BASESCAN + str(swap.tx_hash) in trade.detail and "fee $0.10" in trade.detail
    setups = [e for e in entries(w, "real_money") if e.title.startswith("Set up ")]
    assert [e.title for e in setups] == ["Set up USDC on Base", "Set up BTC on Base"]
    assert all("Network fee $0.01, paid once for each coin." in e.detail and book.BASESCAN in e.detail for e in setups)
    with w.env.session() as s:
        rec = s.scalar(select(TradeIntentRecord).where(TradeIntentRecord.key.like("decision:manual:%")))
        assert rec is not None and rec.status == "filled" and rec.fill_id == fill.id
    log = rows(w)
    assert [(x.step, x.outcome) for x in log] == [
        (step, outcome) for step in ("approve", "approve", "swap") for outcome in ("requested", "sent", "resolved")]
    assert log[-1].tx_hash == swap.tx_hash and all(x.tx_hash for x in log if x.outcome == "resolved")
    # the sign log keeps hashes: never the calldata, never a signature (an order's works for whoever holds it)
    stored = " ".join(str(getattr(x, c.key)) for x in log for c in RealSignLog.__table__.columns)
    kept = stored + str([s.quote for s in w.swaps()])
    assert all(len(x.data_sha256) == 64 for x in log) and tx["data"][10:] not in kept
    assert len(w.privy.signed) == 1 and not any(sig[2:] in kept for sig in w.privy.signed)


def test_a_coin_is_set_up_once(w: World) -> None:
    w.submit("BTC", "buy", 50)
    w.drive()
    assert len(w.approvals()) == 2 and len(w.orders()) == 1
    w.submit("BTC", "buy", 20)
    w.drive()
    w.submit("BTC", "sell", 30)  # never waits for a setup: the first buy did it
    w.drive()
    assert len(w.approvals()) == 2 and len(w.orders()) == 3
    w.submit("ETH", "buy", 20)
    w.drive()
    assert [calldata.address(t["to"]) for t in w.approvals()[2:]] == [token("ETH").lower()]
    assert all(s.status == "confirmed" for s in w.swaps()) and len(w.fills()) == 4


def test_a_sell_runs_in_legs_of_at_most_the_trade_cap(w: World) -> None:
    w.hold("BTC", 7 * BTC // 1000)  # $350, sent in from elsewhere: BTC isn't set up yet
    r = w.submit("BTC", "sell", 350)
    assert r.swap is not None and r.swap.qty_e12 == 7 * BTC // 1000
    w.drive(rounds=80)
    swap = w.swap(r.swap.id)
    fills = w.fills()
    assert swap.status == "confirmed" and swap.leg == 3 and len(fills) == 4
    assert all(f.usd_cents <= 10_000 for f in fills) and [f.at for f in fills] == sorted(f.at for f in fills)
    assert sum(f.qty_e12 for f in fills) == 7 * BTC // 1000 and w.held("BTC") == 0
    assert w.chain.balance(WALLET, "BTC") == 0 and swap.fill_ids == [f.id for f in fills]
    assert len(w.approvals()) == 1 and len(w.orders()) == 4  # set up once, then an order a leg
    assert all(calldata.same(o["buyToken"], token("USDC")) and calldata.same(o["receiver"], WALLET)
               for o in w.orders())
    assert w.cash() * 10_000 <= usdc(w) < w.cash() * 10_000 + 6 * 10_000  # never more in the books than on the chain


def test_a_middle_leg_nobody_fills_keeps_the_legs_before_it(w: World) -> None:
    w.ready("BTC")
    w.hold("BTC", 5 * BTC // 1000)  # $250: three legs
    r = w.submit("BTC", "sell", 250)
    assert r.swap is not None
    w.tick()
    mine_and_tick(w)  # leg 0 booked
    w.tick()  # leg 1 ordered
    assert w.swap(r.swap.id).leg == 1 and len(w.orders()) == 2
    w.cow.fills = False
    run_out(w)
    swap = w.swap(r.swap.id)
    (fill,) = w.fills()
    assert (swap.status, swap.code) == ("failed", "price_gap") and swap.fill_ids == [fill.id]
    assert w.held("BTC") == 5 * BTC // 1000 - fill.qty_e12
    with w.env.session() as s:
        rec = s.scalar(select(TradeIntentRecord).where(TradeIntentRecord.key.like("decision:manual:%")))
        assert rec is not None and rec.status == "filled"  # what was sold stays sold


# --- orders nobody fills ---

def test_a_hand_order_nobody_fills_ends_and_moves_nothing(w: World) -> None:
    w.ready("BTC")
    w.cow.worse_pct = Decimal(3)  # nobody pays enough
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    for _ in range(9):  # 90 seconds and some: it stays open to the end
        w.env.advance(seconds=8)
        mine_and_tick(w)
    assert (w.swap(r.swap.id).status, len(w.orders())) == ("working", 1)
    run_out(w)
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "price_gap")
    assert "close enough to Coinbase's price" in str(swap.reason)
    assert w.fills() == [] and w.cash() == 50_000 and usdc(w) == 500 * USDC_UNITS and len(w.orders()) == 1
    assert said(w) == [("swap", "requested"), ("swap", "sent"), ("swap", "resolved")]
    w.cow.worse_pct = Decimal(0)
    w.env.advance(minutes=10)
    mine_and_tick(w, 3)
    assert w.fills() == [] and usdc(w) == 500 * USDC_UNITS  # the old order can't come back


def test_an_automatic_order_nobody_fills_is_ordered_again_at_the_price_then_and_then_owed(w: World) -> None:
    w.ready("BTC")
    w.cow.fills = False
    sub = strategy(w)
    (swap,) = w.swaps()
    prices = (50_000, 50_400, 50_800)
    for price in prices:
        w.env.set_price("BTC", price)
        w.tick()
        run_out(w)
    swap = w.swap(swap.id)
    assert (swap.status, swap.code) == ("failed", "price_gap") and w.fills() == [] and w.cash(sub) == 30_000
    orders = w.orders()
    assert [int(o["buyAmount"]) for o in orders] == [
        cow.floor(coin_of("USDC"), coin_of("BTC"), 100 * USDC_UNITS, Decimal(p)) for p in prices]
    ends = [o["validTo"] for o in orders]
    assert ends == sorted(set(ends)) and all(b - worker.ORDER_FOR > a for a, b in zip(ends, ends[1:], strict=False))
    (row,) = owed(w)
    assert (row.subscription_id, row.coin, row.cause) == (sub, "BTC", "price_gap")
    keys = [x.idempotency_key for x in rows(w) if x.outcome == "requested"]
    assert keys == [f"{swap.id}:0:swap:{n}" for n in range(3)]  # each order signed under its own key


def test_a_second_order_can_fill_what_the_first_did_not(w: World) -> None:
    w.ready("BTC")
    w.permit()
    w.cow.fills = False
    r = auto(w, "BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    run_out(w)
    w.cow.fills = True
    w.drive()
    assert w.swap(r.swap.id).status == "confirmed" and len(w.orders()) == 2 and len(w.fills()) == 1
    assert usdc(w) == 450 * USDC_UNITS


# --- a coin's setup ---

@pytest.mark.parametrize("why", ["no_fee_money", "fee_not_set"])
def test_a_setup_whose_fee_privy_wont_take_ends_the_swap(w: World, why: str) -> None:
    w.permit()
    r = auto(w, "BTC", "buy", 50)
    assert r.swap is not None
    if why == "fee_not_set":
        w.privy.fee_token = False
    else:  # the money left the wallet between Osprey's look and Privy's
        w.privy._fee_refused = lambda address: (  # type: ignore[method-assign]
            "ERC-20 gas sponsorship unavailable: sender has no balance of the token for ERC20 sponsorship")
    w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "gas_low" if why == "no_fee_money" else "approve_failed")
    assert w.orders() == [] and w.fills() == [] and w.cash() == 50_000 and w.privy.sent == []


def test_a_setup_that_never_goes_through_ends_the_swap(w: World) -> None:
    w.permit()
    r = auto(w, "BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    w.chain.revert_next = True
    mine_and_tick(w, 3)
    assert w.swap(r.swap.id).step == "approve"  # it could still be coming
    w.env.advance(minutes=5)
    mine_and_tick(w)
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "approve_failed") and w.orders() == [] and w.fills() == []
    assert said(w) == [("approve", "requested"), ("approve", "sent"), ("approve", "resolved")]
    assert w.cash() == 50_000


def test_a_setup_with_no_answer_from_privy_is_found_on_the_chain(w: World) -> None:
    w.privy.fail_sends = ["lost", "timeout", "timeout"]  # it went, then no answer at all
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    assert said(w) == [("approve", "requested"), ("approve", "timeout")]
    w.drive()
    assert w.swap(r.swap.id).status == "confirmed" and len(w.privy.sent) == 2  # each coin's setup went once
    assert w.chain.allowance(WALLET, "USDC") > 10**60 and len(w.fills()) == 1


def test_a_wallet_with_no_dollars_cant_set_up_a_coin(w: World) -> None:
    w.hold("BTC", BTC // 1000)
    w.chain.state.tokens[token("USDC").lower()][WALLET] = 50_000  # 5 cents left
    r = w.submit("BTC", "sell", 50)
    assert r.swap is not None
    w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "gas_low") and "about $0.10 of USDC" in str(swap.reason)
    assert w.rpc() == [] and w.held("BTC") == BTC // 1000


# --- lost answers ---

def test_a_lost_answer_from_privy_is_replayed_with_the_same_key(w: World) -> None:
    w.ready("BTC")
    w.privy.fail_sends = ["lost"]  # Privy signed it; the answer never arrived
    w.submit("BTC", "buy", 50)
    w.drive()
    first, again = w.rpc()
    assert first == again and len(w.privy.signed) == 1 and len(w.cow.orders) == 1 and len(w.fills()) == 1
    assert said(w) == [("swap", "requested"), ("swap", "sent"), ("swap", "resolved")]


def test_a_signature_that_never_arrives_is_no_order(w: World) -> None:
    w.ready("BTC")
    w.privy.fail_sends = ["lost", "timeout", "timeout"]  # signed at Privy, but nobody else ever has the signature
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "signer_offline") and w.cow.requests == []
    assert said(w) == [("swap", "requested"), ("swap", "error")]
    mine_and_tick(w, 3)
    assert w.fills() == [] and usdc(w) == 500 * USDC_UNITS and w.cash() == 50_000


def test_a_lost_answer_from_cow_posts_the_same_order_again(w: World) -> None:
    w.ready("BTC")
    w.cow.lose = 1  # CoW has the order; its answer never arrived
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick(2)
    first, again = w.cow.posts()
    assert first == again and len(w.cow.orders) == 1 and len(w.orders()) == 1  # signed once
    assert said(w) == [("swap", "requested"), ("swap", "sent")]
    w.drive()
    assert w.swap(r.swap.id).status == "confirmed" and len(w.fills()) == 1 and usdc(w) == 450 * USDC_UNITS


def test_an_order_filled_before_cow_ever_answered_is_booked(w: World) -> None:
    w.ready("BTC")
    w.cow.lose = 1
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    w.chain.mine()  # filled already
    w.cow.offline = True  # and CoW says nothing any more: the chain does
    w.drive()
    swap = w.swap(r.swap.id)
    (fill,) = w.fills()
    assert swap.status == "confirmed" and fill.fee_cents == 0 and usdc(w) == 450 * USDC_UNITS
    assert "fees included" in entries(w, "trade")[0].detail


def test_an_order_cow_never_takes_runs_out(w: World) -> None:
    w.ready("BTC")
    w.cow.offline = True
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    for _ in range(5):
        w.env.advance(seconds=8)
        mine_and_tick(w)
    assert len(w.cow.posts()) == 6 and len(w.orders()) == 1  # the same order, tried again and again
    run_out(w)
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "exchange_offline") and w.fills() == [] and w.cash() == 50_000


@pytest.mark.parametrize("why", ["UnsupportedToken", "WrongOwner", "InvalidSignature"])
def test_an_order_cow_refuses_ends_the_swap_at_once(w: World, why: str) -> None:
    w.ready("BTC")
    w.cow.refuse = why
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "order_refused") and why not in str(swap.reason)
    assert said(w) == [("swap", "requested"), ("swap", "error")] and len(w.cow.posts()) == 1


def test_cow_not_seeing_a_new_approval_yet_is_only_a_wait(w: World) -> None:
    w.ready("BTC")
    w.cow.refuse = "InsufficientAllowance"
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick(3)
    assert w.swap(r.swap.id).status == "working"
    w.cow.refuse = None
    w.drive()
    assert w.swap(r.swap.id).status == "confirmed" and len(w.orders()) == 1


# --- what the chain says ---

def test_a_fill_is_found_in_the_log_when_the_count_is_wiped(w: World) -> None:
    """The settlement contract may forget how much of an order it took, once the order's time is over."""
    w.ready("BTC")
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    w.chain.mine()  # filled, and Osprey doesn't look until the order's time is over
    w.env.advance(minutes=2)
    w.chain.mine()
    w.chain.state.filled.clear()
    w.tick()
    swap = w.swap(r.swap.id)
    assert swap.status == "confirmed" and len(w.fills()) == 1 and w.cash() == 45_000 and len(w.orders()) == 1


def test_a_filled_order_waits_ten_seconds_for_cows_fee(w: World) -> None:
    w.ready("BTC")
    w.cow.fees_said = False
    first = w.submit("BTC", "buy", 50).swap
    assert first is not None
    w.tick()
    mine_and_tick(w, 2)
    assert w.swap(first.id).status == "working" and w.fills() == []
    w.cow.fees_said = True
    w.tick()
    (fill,) = w.fills()
    assert w.swap(first.id).status == "confirmed" and fill.fee_cents == 10
    w.cow.fees_said = False
    second = w.submit("BTC", "buy", 50).swap
    assert second is not None
    w.tick()
    mine_and_tick(w, 7)  # 14 seconds
    fills = w.fills()
    assert w.swap(second.id).status == "confirmed" and [f.fee_cents for f in fills] == [10, 0]
    assert "fees included" in entries(w, "trade")[-1].detail


def test_cows_fee_in_the_coin_sold_is_shown_in_dollars(w: World) -> None:
    w.ready("BTC")
    w.hold("BTC", BTC // 1000)
    w.cow.fee_in_sell = True
    w.submit("BTC", "sell", 50)
    w.drive()
    (fill,) = w.fills()
    assert fill.fee_cents == 10  # 0.2% of 0.001 BTC at $50,000
    assert fill.usd_cents == 4_985 + 10  # what came in ($49.95 less 0.2%, rounded down), and the fee


# --- a restart ---

@pytest.mark.parametrize(("state", "orders"), [
    ("before_privy", 2), ("signed_not_posted", 2),  # nobody has the first order's signature: it runs out
    ("posted_unsaved", 1), ("in_flight", 2), ("filled", 1), ("while_booking", 1)])
def test_a_restart_while_an_order_is_out_swaps_at_most_once(w: World, state: str, orders: int,
                                                            monkeypatch: pytest.MonkeyPatch) -> None:
    w.ready("BTC")
    w.permit()
    r = auto(w, "BTC", "buy", 50)  # an automatic swap: it is ordered again when an order ran out
    assert r.swap is not None
    sign, post = w.svc.privy.sign_order, w.svc.cow.post

    def die(*a: Any, **k: Any) -> Any:
        raise Crash

    def sign_then_die(*a: Any, **k: Any) -> Any:
        sign(*a, **k)
        raise Crash

    def post_then_die(*a: Any, **k: Any) -> Any:
        post(*a, **k)
        raise Crash

    if state == "before_privy":
        monkeypatch.setattr(w.svc.privy, "sign_order", die)
    elif state == "signed_not_posted":
        monkeypatch.setattr(w.svc.privy, "sign_order", sign_then_die)
    elif state == "posted_unsaved":
        monkeypatch.setattr(w.svc.cow, "post", post_then_die)
    if state in ("before_privy", "signed_not_posted", "posted_unsaved"):
        with pytest.raises(Crash):
            w.tick()
        monkeypatch.undo()
        w.chain.mine()  # what CoW has is filled while nobody looks
    else:
        w.tick()
        if state != "in_flight":
            w.chain.mine()
        if state == "while_booking":
            monkeypatch.setattr(book, "book_leg", die)
            with pytest.raises(Crash):
                w.tick()
            monkeypatch.undo()
    assert w.fills() == [] and w.swap(r.swap.id).status == "working"
    worker.reset()  # the restart: nothing kept in memory
    w.env.advance(minutes=3)
    w.drive()
    swap = w.swap(r.swap.id)
    assert swap.status == "confirmed" and len(w.fills()) == 1  # once, whatever was lost
    assert usdc(w) == 450 * USDC_UNITS and w.cash() == 45_000
    assert len([k for k in rows(w) if k.outcome == "requested"]) == orders
    assert sum(p.status == "fulfilled" for p in w.cow.orders.values()) == 1


@pytest.mark.parametrize("state", ["before_privy", "sent_unsaved", "between_steps"])
def test_a_restart_during_a_setup_goes_on(w: World, state: str, monkeypatch: pytest.MonkeyPatch) -> None:
    w.permit()
    r = auto(w, "BTC", "buy", 50)
    assert r.swap is not None
    send = w.svc.privy.send_transaction

    def die(*a: Any, **k: Any) -> Any:
        if state == "sent_unsaved":
            send(*a, **k)
        raise Crash

    if state == "between_steps":
        w.tick()
        mine_and_tick(w)
        swap = w.swap(r.swap.id)
        assert (swap.status, swap.step) == ("working", None)
    else:
        monkeypatch.setattr(w.svc.privy, "send_transaction", die)
        with pytest.raises(Crash):
            w.tick()
        monkeypatch.undo()
    worker.reset()
    w.env.advance(minutes=1)
    if state == "before_privy":  # nothing went: the setup's 5 minutes pass, and the swap ends
        for _ in range(6):
            w.env.advance(minutes=1)
            mine_and_tick(w)
        assert (w.swap(r.swap.id).status, w.swap(r.swap.id).code) == ("failed", "approve_failed")
        assert w.fills() == [] and w.cash() == 50_000 and w.orders() == []
        return
    w.drive()
    assert w.swap(r.swap.id).status == "confirmed" and len(w.fills()) == 1 and len(w.privy.sent) == 2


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


def test_a_swap_the_chain_says_nothing_of_holds_the_queue_and_sends_one_note(w: World) -> None:
    w.ready("BTC")
    first = w.submit("BTC", "buy", 50).swap
    w.tick()
    w.chain.hide_logs = True
    w.chain.mine()  # filled, but the node doesn't show the transaction
    second = w.submit("BTC", "buy", 20).swap
    assert first is not None and second is not None
    for _ in range(20):
        w.env.advance(minutes=2)
        w.tick()
    one = w.swap(first.id)
    assert (one.status, one.code) == ("working", "stuck") and len(w.orders()) == 1
    assert w.swap(second.id).status == "expired"  # it waited behind the stuck one, then its deadline passed
    notes = [m for m in inbox(w) if m.kind == "real_swap_stuck"]
    assert len(notes) == 1
    w.chain.hide_logs = False
    w.env.advance(seconds=10)
    w.drive()
    assert w.swap(first.id).status == "confirmed" and len(w.fills()) == 1 and len(w.orders()) == 1


def test_fifo_across_hand_and_automatic_swaps(w: World) -> None:
    w.ready("BTC", "ETH")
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
    w.ready("BTC")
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
    assert w.swap(hand.id).status == "confirmed" and len(w.fills()) == 1  # what was ordered is booked
    r = w.owner.post("/api/real-money/crypto", json={"on": True, "confirm": "REAL MONEY"})
    assert r.status_code == 200, r.text
    again = w.swaps()[-1]
    assert again.status == "queued" and again.pool_key == sub and catchup.TAGS["real_on"] in str(again.signal_id)


def test_switching_off_between_a_setup_and_its_order_signs_no_order(w: World) -> None:
    hand = w.submit("BTC", "buy", 50).swap
    assert hand is not None
    w.tick()
    r = w.owner.post("/api/real-money/crypto", json={"on": False})
    assert r.status_code == 200, r.text
    mine_and_tick(w, 3)
    swap = w.swap(hand.id)
    assert (swap.status, swap.code) == ("cancelled", "real_money_off") and w.orders() == [] and len(w.approvals()) == 1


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


@pytest.mark.parametrize("ready", [True, False], ids=["order", "setup"])
def test_policy_denied_turns_crypto_off(w: World, ready: bool) -> None:
    if ready:
        w.ready("BTC")
    w.privy.policies["deny-all"] = {**w.privy.policies[w.policy_id], "id": "deny-all", "rules": []}
    w.privy.wallets[WALLET_ID]["additional_signers"][0]["override_policy_ids"] = ["deny-all"]
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "policy_denied") and len(w.rpc()) == 1
    assert w.privy.sent == [] and w.privy.signed == {} and w.cow.requests == []
    assert [x.outcome for x in rows(w)] == ["requested", "denied"]
    assert w.owner.get("/api/real-money").json()["crypto"]["on"] is False
    assert any(m.kind == "real_money_off" for m in inbox(w))


def test_a_swap_that_takes_another_token_turns_crypto_off(w: World) -> None:
    w.ready("BTC")
    w.chain.fund(WALLET, "ETH", 10**17)  # 0.1 WETH the books don't count
    w.cow.steal_next = (token("ETH"), 10**16)
    w.submit("BTC", "buy", 50)
    w.drive()
    assert w.chain.balance(ATTACKER, "ETH") == 10**16
    assert len(w.fills()) == 1  # what came in is booked
    assert w.owner.get("/api/real-money").json()["crypto"]["on"] is False


# --- before anything is signed ---

def test_the_sign_log_row_is_committed_before_privy_is_called(w: World) -> None:
    seen: list[tuple[str, list[str]]] = []
    real_rpc = w.privy._rpc

    def spy(request: Any, body: dict[str, Any], wallet_id: str) -> Any:
        with db.new_session() as s:
            outcomes = [x.outcome for x in s.scalars(select(RealSignLog).where(
                RealSignLog.idempotency_key == request.headers["privy-idempotency-key"]))]
        seen.append((body["method"], outcomes))
        return real_rpc(request, body, wallet_id)

    w.privy._rpc = spy  # type: ignore[method-assign]
    w.submit("BTC", "buy", 50)
    w.drive()
    assert seen == [("eth_sendTransaction", ["requested"])] * 2 + [("eth_signTypedData_v4", ["requested"])]


def test_the_sign_log_names_the_order_before_it_exists(w: World) -> None:
    """The order's digest and UID are worked out here and stored before Privy is asked, so whatever happens next, the
    chain can be asked about it."""
    w.ready("BTC")
    w.submit("BTC", "buy", 50)
    w.tick()
    (placed,) = w.cow.orders.values()
    (swap,) = w.swaps()
    first = rows(w)[0]
    assert swap.quote is not None and swap.quote["uid"] == placed.uid
    assert "0x" + first.data_sha256 == placed.uid[:66] and first.to == calldata.address(calldata.SETTLEMENT)
    assert first.selector == "eip712" and first.amount is None and first.value == "0"


def test_a_buy_is_cut_to_the_dollars_in_the_wallet_and_a_sell_to_its_coins(w: World) -> None:
    w.ready("BTC")
    w.hold("BTC", BTC // 1000)
    w.chain.state.tokens[token("USDC").lower()][WALLET] = 30 * USDC_UNITS  # the books say $500
    w.chain.state.tokens[token("BTC").lower()][WALLET] = 60_000  # the books say 100,000 units
    w.submit("BTC", "sell", 50)
    w.tick()
    assert w.orders()[0]["sellAmount"] == "60000"
    w.drive()
    w.submit("BTC", "buy", 90)
    w.tick()
    assert int(w.orders()[1]["sellAmount"]) < 60 * USDC_UNITS + 1


def test_a_price_rise_over_the_total_cap_is_refused_before_signing(w: World) -> None:
    w.hold("BTC", 9 * BTC // 1000)  # $450 of BTC
    r = w.submit("BTC", "buy", 40)  # $490 in all: under the $500 cap
    assert r.status == "sending" and r.swap is not None
    w.chain.prices["BTC"] = Decimal(55_000)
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
    w.tick()
    assert (w.swap(second.id).status, w.swap(second.id).code) == ("failed", "real_trade_cap")
    assert len(w.rpc()) == signed


def test_an_amount_too_small_for_its_network_fee_is_never_signed(w: World) -> None:
    w.ready("BTC")
    w.hold("BTC", BTC // 1000)
    w.chain.state.tokens[token("BTC").lower()][WALLET] = 80  # 4 cents: the rest is gone from the wallet
    r = w.submit("BTC", "sell", 50)
    assert r.swap is not None
    w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "too_small") and w.rpc() == []


# --- dry run and the one worker ---

def test_a_dry_run_signs_nothing_and_owes_nothing(env: Env) -> None:
    w = make(env, real_money_crypto_dry_run=True)
    try:
        w.deposit(500)
        r = w.submit("BTC", "buy", 50)
        strategy(w)
        assert r.swap is not None
        w.drive()
        assert [s.status for s in w.swaps()] == ["dry_run", "dry_run"]
        assert w.rpc() == [] and rows(w) == [] and w.fills() == [] and w.cow.requests == []
        assert w.cash() == 20_000 and usdc(w) == 500 * USDC_UNITS and owed(w) == []
        told = [e.detail for e in entries(w, "real_money") if e.title.startswith("Dry run: would buy $50.00 of BTC")]
        assert told == ["Osprey would sell 50 USDC for at least 0.000984 BTC, once USDC and BTC are set up on Base "
                        "(one time). Dry run: nothing was signed."]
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
    w.ready("BTC", "ETH")
    w.submit("BTC", "buy", 50)
    w.privy.fail_sends = ["500", "500", "500"]
    w.tick()
    w.cow.status = 500
    w.submit("ETH", "buy", 20)
    w.tick(3)
    w.cow.status = 200
    w.drive()
    w.cow.refuse = "WrongOwner"
    w.submit("ETH", "buy", 20)
    w.drive()
    w.chain.offline = True
    w.submit("BTC", "buy", 20)
    w.tick(n=3)
    assert any(r.name.startswith("osprey_api") for r in caplog.records)
    told = caplog.text + " ".join(f"{r.title} {r.detail}" for r in entries(w, "blocked"))
    signatures = [sig[2:] for sig in w.privy.signed]
    assert len(signatures) == 3
    for secret in (RPC_URL, "RPCKEY", w.privy.secret, w.privy.auth_key.split(":")[-1][:40], *signatures):
        assert secret not in told
