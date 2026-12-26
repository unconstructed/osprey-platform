"""Real money for crypto: reconciliation (realcrypto/reconcile.py) and the hourly health check (realcrypto/health.py),
both run by the swap worker's tick, on fakes with no network. Money that came into or left the wallet outside Osprey
is booked as a transfer; a shortfall pauses everything; a swap the node shows late is booked once; a failed health check
turns crypto off and says why.
"""

import dataclasses
import uuid
from collections.abc import Iterator

import pytest
from conftest import Env, save_fixture
from fakes_real import WALLET, WALLET_ID
from real_world import REAL_KEY, World, make, teardown
from sqlalchemy import select

from osprey_api import accounts, scheduler
from osprey_api.config import get_settings, set_settings
from osprey_api.main import create_app
from osprey_api.models import InboxMessage, LedgerEntry, RealSwap, RealWallet, Transfer, User, iso
from osprey_api.realcrypto import reconcile, worker
from osprey_api.realcrypto.chain import Snapshot
from osprey_api.realcrypto.coins import by_coin
from osprey_api.trading import controls

USDC = 10**6
WETH = 10**18
BTC_UNITS = 10**8


@pytest.fixture
def w(env: Env) -> Iterator[World]:
    world = make(env)
    world.deposit(500)
    yield world
    teardown()


def ok(r: object) -> dict:  # type: ignore[type-arg]
    assert r.status_code == 200, r.text  # type: ignore[attr-defined]
    out: dict = r.json()  # type: ignore[attr-defined,type-arg]
    return out


def entries(w: World, kind: str) -> list[LedgerEntry]:
    with w.env.session() as s:
        return list(s.scalars(select(LedgerEntry).where(LedgerEntry.user_key == REAL_KEY, LedgerEntry.kind == kind)
                              .order_by(LedgerEntry.seq)))


def inbox(w: World, kind: str) -> list[InboxMessage]:
    with w.env.session() as s:
        return list(s.scalars(select(InboxMessage).where(InboxMessage.user_key == REAL_KEY, InboxMessage.kind == kind)))


def transfers(w: World) -> list[Transfer]:
    with w.env.session() as s:
        return list(s.scalars(select(Transfer).where(Transfer.user_key == REAL_KEY).order_by(Transfer.created_at)))


def wallet(w: World) -> RealWallet:
    with w.env.session() as s:
        row = s.get(RealWallet, REAL_KEY)
        assert row is not None
        return row


def user(w: World) -> User:
    with w.env.session() as s:
        u = s.get(User, REAL_KEY)
        assert u is not None
        return u


def status(w: World) -> dict:  # type: ignore[type-arg]
    crypto: dict = ok(w.owner.get("/api/real-money"))["crypto"]  # type: ignore[type-arg]
    return crypto


def reconcile_now(w: World) -> str | None:
    with w.env.session() as s:
        return reconcile.run(s, w.svc.chain, REAL_KEY, w.env.clock.now())


def later(w: World, minutes: float = 5) -> None:
    """The next reconciliation (every 5 minutes)."""
    w.env.advance(minutes=minutes)
    w.tick()


# --- reconciliation ---

def test_the_books_match_the_wallet(w: World) -> None:
    w.tick()
    row = wallet(w)
    assert (row.reconcile_status, row.diff) == ("ok", {})
    assert row.balances is not None and row.balances["USDC"] == str(500 * USDC)
    crypto = status(w)
    assert crypto["wallet"]["matchesBooks"] is True and crypto["wallet"]["balances"]["USDC"] == 500.0
    assert transfers(w) == [] and entries(w, "chain_in") == []


def test_money_from_outside_is_received_into_free_cash_and_coins(w: World) -> None:
    w.chain.fund(WALLET, "USDC", 40 * USDC)
    w.chain.fund(WALLET, "ETH", WETH // 100)  # 0.01 WETH, $20
    w.tick()
    assert w.cash() == 54_000 and w.held("ETH") == 10**10
    got = entries(w, "chain_in")
    assert [e.title for e in got] == ["Received on Base", "Received on Base"]
    assert "40 USDC came into your wallet from outside Osprey" in (got[0].detail or "")
    assert "no purchase price" in (got[1].detail or "")
    assert [(t.kind, t.status, t.usd_cents) for t in transfers(w)] == [("deposit", "completed", 4000),
                                                                      ("deposit", "completed", 2000)]
    with w.env.session() as s:
        assert accounts.net_cash_in_cents(s, w.account_id) == 6000
    assert wallet(w).reconcile_status == "ok"
    later(w)
    assert len(entries(w, "chain_in")) == 2  # booked once


def test_a_payment_is_credited_exactly_once_net_of_its_fee_through_repeats_and_restarts(
        w: World, monkeypatch: pytest.MonkeyPatch) -> None:
    w.tick()
    w.env.advance(minutes=5)
    w.chain.fund(WALLET, "USDC", 23_720_000)  # $25 paid by card, less a $1.28 fee

    def crash(*a: object) -> None:
        raise RuntimeError("the worker stopped")

    with monkeypatch.context() as m:  # it stops after counting the money, before it is saved
        m.setattr(accounts, "snapshot", crash)
        with pytest.raises(RuntimeError):
            reconcile_now(w)
    assert w.cash() == 50_000 and entries(w, "chain_in") == [] and transfers(w) == []

    for _ in range(3):
        assert reconcile_now(w) == "ok"
        w.env.advance(minutes=5)
    # The server starts again on the same database, with new clients.
    create_app(get_settings(), w.env.clock, w.env.feed, w.env.privy.jwks, stock_market=w.env.alpaca,
               stock_broker=w.env.alpaca, oauth=w.env.oauth)
    w.env.prices.refresh_quotes(w.env.clock.now())
    worker.set_services(worker.Services(w.chain.client(), w.cow.client(), w.privy.privy()))
    for _ in range(3):
        w.tick()
        w.env.advance(minutes=5)

    assert w.cash() == 52_372
    assert [(e.amount_cents, e.title) for e in entries(w, "chain_in")] == [(2372, "Received on Base")]
    assert entries(w, "chain_out") == []
    assert [(t.kind, t.status, t.usd_cents) for t in transfers(w)] == [("deposit", "completed", 2372)]


def test_a_node_that_is_behind_never_books_the_same_money_twice(w: World) -> None:
    w.tick()
    before = w.svc.chain.snapshot(WALLET, [by_coin("USDC").address])  # type: ignore[union-attr]
    w.env.advance(minutes=5)
    w.chain.fund(WALLET, "USDC", 40 * USDC)
    assert reconcile_now(w) == "ok" and w.cash() == 54_000
    row = wallet(w)

    class Behind:
        def snapshot(self, wallet: str, tokens: list[str]) -> Snapshot:
            return before

    w.env.advance(minutes=5)
    with w.env.session() as s:
        assert reconcile.run(s, Behind(), REAL_KEY, w.env.clock.now()) is None  # type: ignore[arg-type]
    assert wallet(w).reconciled_at == row.reconciled_at  # read again at the next tick
    assert reconcile_now(w) == "ok"
    assert w.cash() == 54_000 and len(entries(w, "chain_in")) == 1 and entries(w, "chain_out") == []


def test_the_app_is_told_which_usdc_came_in_and_when_a_deposit_is_a_test(w: World) -> None:
    w.tick()
    assert status(w)["wallet"]["received"] == [] and status(w)["wallet"]["depositTest"] is False
    w.env.advance(minutes=5)
    w.chain.fund(WALLET, "ETH", WETH // 100)  # a coin isn't a payment by bank or card
    w.chain.fund(WALLET, "USDC", 40 * USDC)
    w.tick()
    at = [iso(e.at) for e in entries(w, "chain_in")][0]
    assert status(w)["wallet"]["received"] == [{"at": at, "usd": 40.0}]
    later(w)
    w.chain.fund(WALLET, "USDC", 5 * USDC)
    later(w)
    assert [r["usd"] for r in status(w)["wallet"]["received"]] == [5.0, 40.0]  # newest first
    set_settings(dataclasses.replace(get_settings(), real_money_crypto_deposit_test=True))
    assert status(w)["wallet"]["depositTest"] is True


def test_a_withdrawal_comes_from_free_cash_and_never_trips_the_loss_limit(env: Env) -> None:
    w = make(env)
    try:
        w.chain.fund(WALLET, "USDC", 400 * USDC)
        w.tick()  # the first deposit, booked from the chain
        assert w.cash() == 40_000
        assert user(w).daily_loss_limit_pct == 10  # set when crypto was first turned on
        env.advance(minutes=5)
        w.chain.fund(WALLET, "USDC", -300 * USDC)  # you sent $300 out yourself
        w.tick()
        assert w.cash() == 10_000
        [out] = entries(w, "chain_out")
        assert out.title == "Sent from Base" and "taken from your free cash" in (out.detail or "")
        assert [t.kind for t in transfers(w)] == ["deposit", "withdrawal"]
        scheduler.run_job("loss_limits", env.clock.now())
        assert user(w).paused is False  # money you took out is not a loss

        env.advance(minutes=5)
        w.chain.fund(WALLET, "BTC", BTC_UNITS // 500)  # 0.002 cbBTC, $100
        w.tick()
        env.set_price("BTC", 40000)  # $20 lost of $200 in: 10%
        scheduler.run_job("loss_limits", env.clock.now())
        u = user(w)
        assert u.paused is True and u.pause_reason == "daily_loss_limit"
        assert w.held("BTC") == 2 * 10**9  # nothing was sold
    finally:
        teardown()


def test_a_shortfall_pauses_everything_and_refuses_real_trades(w: World) -> None:
    with w.env.session() as s:
        accounts.open_sleeve(s, w.account_id, "sleeve-1", 40_000, w.env.clock.now())  # $400 a strategy holds
        s.commit()
    w.chain.fund(WALLET, "USDC", -300 * USDC)
    w.tick()
    assert w.cash() == 0 and w.cash("sleeve-1") == 40_000
    row = wallet(w)
    assert row.reconcile_status == "short" and (row.diff or {})["USDC"]["usd"] == -200.0
    u = user(w)
    assert u.paused is True and u.pause_reason == "wallet_short"
    assert len(inbox(w, "real_wallet_short")) == 1
    crypto = status(w)
    assert crypto["wallet"]["matchesBooks"] is False and crypto["wallet"]["diff"] == {"USDC": -200.0}
    r = w.owner.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 10, "idempotencyKey": str(uuid.uuid4())})
    assert r.status_code == 400 and r.json()["error"]["code"] == "wallet_short"
    later(w)
    assert len(inbox(w, "real_wallet_short")) == 1  # told once

    w.chain.fund(WALLET, "USDC", 200 * USDC)  # the coins are back
    later(w)
    assert wallet(w).reconcile_status == "ok" and w.cash("sleeve-1") == 40_000
    assert len(entries(w, "paused")) == 1  # no new pause; you resume when you're ready
    with w.env.session() as s:
        u2 = s.get(User, REAL_KEY)
        assert u2 is not None
        controls.resume(s, u2, w.env.clock.now())
    assert user(w).paused is False


def test_a_coin_in_the_books_is_read_after_it_leaves_the_coins_traded(w: World) -> None:
    """ETH bought, then taken out of REAL_MONEY_CRYPTO_COINS before the next read: the books still hold it, so it is
    still read, and WETH that left the wallet is booked."""
    w.tick()
    assert wallet(w).balances is not None and "ETH" in (wallet(w).balances or {})
    w.hold("ETH", 10**11)  # 0.1 ETH bought (books and wallet) after that read
    before = get_settings()
    set_settings(dataclasses.replace(before, real_money_crypto_coins="BTC"))
    try:
        with w.env.session() as s:
            row = s.get(RealWallet, REAL_KEY)
            assert row is not None
            row.balances = {c: v for c, v in (row.balances or {}).items() if c != "ETH"}  # the last read: no ETH
            s.commit()
        w.chain.fund(WALLET, "ETH", -WETH // 10)  # and the WETH left the wallet outside Osprey
        later(w)
        row = wallet(w)
        assert (row.balances or {}).get("ETH") == "0" and row.reconcile_status == "ok"
        assert w.held("ETH") == 0 and len(entries(w, "chain_out")) == 1  # booked as sent, as any coin that leaves
    finally:
        set_settings(before)


def test_dust_is_left_alone(w: World) -> None:
    w.chain.fund(WALLET, "USDC", 40_000)  # 4 cents
    w.tick()
    assert w.cash() == 50_000 and entries(w, "chain_in") == [] and wallet(w).reconcile_status == "ok"


def test_what_rounding_leaves_goes_back_to_free_cash_and_is_no_deposit(w: World) -> None:
    w.chain.fund(WALLET, "USDC", 60_000)  # 6 cents more than the books, as after a dozen swaps
    w.tick()
    assert w.cash() == 50_006 and transfers(w) == [] and entries(w, "chain_in") == []
    [entry] = [e for e in entries(w, "real_money") if e.title == "Small change"]
    assert entry.amount_cents == 6 and (entry.detail or "").startswith("$0.06 of USDC in your wallet")
    w.chain.fund(WALLET, "USDC", USDC // 2)  # 50 cents: money that came in
    later(w)
    assert w.cash() == 50_056 and [t.usd_cents for t in transfers(w)] == [50]


def test_nothing_is_reconciled_while_a_swap_is_on_its_way_or_just_ended(w: World) -> None:
    w.tick()
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    assert reconcile_now(w) is None  # on its way
    w.drive()
    assert w.swap(r.swap.id).status == "confirmed"
    assert reconcile_now(w) is None  # just ended
    w.env.advance(seconds=31)
    assert reconcile_now(w) == "ok"
    assert entries(w, "chain_in") == [] and entries(w, "chain_out") == []


def test_a_node_that_has_not_seen_the_last_swap_books_nothing(w: World) -> None:
    w.tick()
    before = w.svc.chain.snapshot(WALLET, [by_coin(c).address for c in ("USDC", "BTC")])  # type: ignore[union-attr]
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.drive()
    assert w.swap(r.swap.id).status == "confirmed"
    w.env.advance(seconds=31)
    with w.env.session() as s:
        row, ended = s.get(RealWallet, REAL_KEY), s.get(RealSwap, r.swap.id)
        assert row is not None and ended is not None and ended.done_at is not None
        row.reconciled_at = None  # only the swap says that this node is behind
        s.commit()
        at = int(ended.done_at.timestamp())
    for late in (-60, 0, 9):  # its block is from before the swap ended, or too close to call

        class Behind:
            def snapshot(self, wallet: str, tokens: list[str], late: int = late) -> Snapshot:
                return dataclasses.replace(before, time=at + late)

        with w.env.session() as s:
            assert reconcile.run(s, Behind(), REAL_KEY, w.env.clock.now()) is None  # type: ignore[arg-type]
    assert reconcile_now(w) == "ok"
    assert entries(w, "chain_in") == [] and entries(w, "chain_out") == []


def test_money_shows_within_a_minute_while_the_app_is_open(w: World) -> None:
    w.tick()
    ok(w.owner.get("/api/inbox"))  # any page on this book will do: they all ask for the inbox every 20 seconds
    w.chain.fund(WALLET, "USDC", 40 * USDC)
    w.env.advance(seconds=30)
    w.tick()
    assert w.cash() == 54_000 and [e["usd"] for e in status(w)["wallet"]["received"]] == [40.0]

    w.chain.fund(WALLET, "USDC", 5 * USDC)
    w.env.advance(seconds=27)  # a tick moves the clock 2 seconds
    w.tick()
    assert w.cash() == 54_000  # 29 seconds: not more often than that
    w.tick()
    assert w.cash() == 54_500

    w.chain.fund(WALLET, "USDC", 5 * USDC)  # the app is closed: back to every 5 minutes
    w.env.advance(seconds=80)
    w.tick()
    assert w.cash() == 54_500
    w.env.advance(minutes=4)
    w.tick()
    assert w.cash() == 55_000 and len(entries(w, "chain_in")) == 3


def test_what_a_foreign_swap_took_is_booked_as_sent(w: World) -> None:
    w.chain.fund(WALLET, "ETH", WETH // 10)  # 0.1 WETH
    w.tick()
    assert w.held("ETH") == 10**11
    w.ready("BTC")
    w.cow.steal_next = (by_coin("ETH").address, WETH // 100)  # type: ignore[union-attr]
    w.submit("BTC", "buy", 50)
    w.drive()
    assert status(w)["on"] is False  # the worker turned it off
    w.env.advance(minutes=11)
    w.tick()
    [out] = entries(w, "chain_out")
    assert out.title == "Sent from Base" and out.detail is not None and out.detail.startswith("0.01 ETH left")
    assert w.held("ETH") == 9 * 10**10 and wallet(w).reconcile_status == "ok"


def test_a_swap_the_node_shows_late_is_booked_once(w: World) -> None:
    w.ready("BTC")
    w.chain.hide_logs = True  # the node knows the order was filled, but not yet in which transaction
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    for _ in range(4):
        w.tick()
        w.chain.mine()
    w.env.advance(minutes=15)
    w.tick()
    assert w.swap(r.swap.id).status == "working" and w.fills() == [] and w.cash() == 50_000
    assert reconcile_now(w) is None  # on its way: nothing is booked as sent or received meanwhile

    w.chain.hide_logs = False
    w.env.advance(seconds=10)
    w.tick(n=8)
    assert w.swap(r.swap.id).status == "confirmed" and len(w.fills()) == 1 and w.cash() == 45_000
    later(w, 11)
    assert wallet(w).reconcile_status == "ok", wallet(w).diff
    assert len(w.fills()) == 1 and entries(w, "chain_in") == [] and entries(w, "chain_out") == []


def test_get_real_money_shows_the_wallet_and_the_swaps_on_their_way(w: World) -> None:
    w.tick()
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    crypto = status(w)
    [active] = crypto["activeSwaps"]
    assert (active["id"], active["status"], active["coin"], active["side"], active["usd"]) == (
        r.swap.id, "queued", "BTC", "buy", 50.0)
    assert crypto["usedTotalUsd"] == 50.0 and crypto["usedTodayUsd"] == 50.0
    w.drive()
    w.env.advance(minutes=11)
    w.tick()
    crypto = status(w)
    assert crypto["activeSwaps"] == [] and crypto["recentSwaps"][0]["status"] == "confirmed"
    assert crypto["recentSwaps"][0]["txHash"].startswith("0x") and crypto["wallet"]["matchesBooks"] is True
    assert crypto["signer"] == {"id": "auth-key-id-1", "policyId": w.policy_id, "ok": True,
                                "checkedAt": crypto["signer"]["checkedAt"]}
    save_fixture("real-crypto-reconciled", ok(w.owner.get("/api/real-money")))


# --- the hourly health check ---

def test_osprey_s_key_removed_turns_crypto_off_within_the_hour(w: World) -> None:
    w.tick()
    w.privy.wallets[WALLET_ID]["additional_signers"] = []  # you removed Osprey's key in Privy
    later(w, 30)
    assert status(w)["on"] is True  # checked hourly
    later(w, 31)
    assert status(w)["on"] is False
    [note] = inbox(w, "real_money_off")
    assert "Osprey's key" in note.body or "signer" in note.body.lower()


def test_a_changed_policy_turns_crypto_off(w: World) -> None:
    w.tick()
    rules = w.privy.policies[w.policy_id]["rules"]
    w.privy.policies[w.policy_id]["rules"] = rules[:-1]
    later(w, 61)
    assert status(w)["on"] is False and len(inbox(w, "real_money_off")) == 1


def test_base_not_answering_is_tried_again_not_turned_off(w: World) -> None:
    w.tick()
    first = wallet(w).signer_ok_at
    w.chain.offline = True
    later(w, 61)
    assert status(w)["on"] is True and wallet(w).signer_ok_at == first
    w.chain.offline = False
    later(w, 2)
    assert wallet(w).signer_ok_at == first  # tried again after 5 minutes, not every tick
    later(w, 4)
    assert status(w)["on"] is True and wallet(w).signer_ok_at != first
    assert inbox(w, "real_money_off") == []


def test_reconciliation_runs_while_crypto_is_off(w: World) -> None:
    ok(w.owner.post("/api/real-money/crypto", json={"on": False}))
    w.chain.fund(WALLET, "USDC", 25 * USDC)
    later(w)
    assert w.cash() == 52_500 and wallet(w).reconcile_status == "ok"
