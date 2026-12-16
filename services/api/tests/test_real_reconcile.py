"""Real money for crypto: reconciliation (realcrypto/reconcile.py) and the hourly health check (realcrypto/health.py),
both run by the swap worker's tick, on fakes with no network. Money that came into or left the wallet outside Osprey
is booked as a transfer; a shortfall pauses everything; a swap whose transaction was found only later is booked once;
a failed health check turns crypto off and says why.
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
from osprey_api.models import InboxMessage, LedgerEntry, RealSignLog, RealWallet, Transfer, User
from osprey_api.realcrypto import reconcile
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
    assert crypto["wallet"]["ethForFees"] == 0.01 and crypto["wallet"]["lowOnFees"] is False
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


def test_nothing_is_reconciled_while_a_swap_is_on_its_way_or_just_ended(w: World) -> None:
    w.tick()
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    assert reconcile_now(w) is None  # on its way
    w.drive()
    assert w.swap(r.swap.id).status == "confirmed"
    assert reconcile_now(w) is None  # just ended: a lagging node may not show it yet
    w.env.advance(minutes=11)
    assert reconcile_now(w) == "ok"
    assert entries(w, "chain_in") == [] and entries(w, "chain_out") == []


def test_what_a_foreign_swap_took_is_booked_as_sent(w: World) -> None:
    w.chain.fund(WALLET, "ETH", WETH // 10)  # 0.1 WETH
    w.tick()
    assert w.held("ETH") == 10**11
    w.chain.state.allowances[(by_coin("USDC").address.lower(), WALLET.lower(),  # type: ignore[union-attr]
                              "0x0000000000001ff3684f28c67538d4d072c22734")] = 10**9
    w.chain.steal_next = (by_coin("ETH").address, WETH // 100)  # type: ignore[union-attr]
    w.submit("BTC", "buy", 50)
    w.drive()
    assert status(w)["on"] is False  # the worker turned it off
    w.env.advance(minutes=11)
    w.tick()
    [out] = entries(w, "chain_out")
    assert out.title == "Sent from Base" and out.detail is not None and out.detail.startswith("0.01 ETH left")
    assert w.held("ETH") == 9 * 10**10 and wallet(w).reconcile_status == "ok"


def test_a_swap_found_only_later_is_booked_once(w: World) -> None:
    w.chain.state.allowances[(by_coin("USDC").address.lower(), WALLET.lower(),  # type: ignore[union-attr]
                              "0x0000000000001ff3684f28c67538d4d072c22734")] = 10**9
    w.privy.fail_sends = ["lost", "timeout", "timeout"]  # it went, then no answer at all
    r = w.submit("BTC", "buy", 50)
    assert r.swap is not None
    w.tick()
    w.chain.mine()
    hidden = [lg for lg in w.chain.logs if lg["transactionHash"] in w.chain.receipts]
    w.chain.logs[:] = [lg for lg in w.chain.logs if lg not in hidden]  # the provider lost sight of its logs
    w.tick(n=3)
    w.env.advance(minutes=5)
    w.tick()
    swap = w.swap(r.swap.id)
    assert (swap.status, swap.code) == ("failed", "swap_unknown") and w.fills() == [] and w.cash() == 50_000

    later(w, 11)
    row = wallet(w)
    assert row.reconcile_status == "drift" and w.cash() == 50_000 and w.fills() == []  # shown, nothing booked
    assert entries(w, "chain_out") == [] and entries(w, "chain_in") == []

    w.chain.logs.extend(hidden)
    later(w)
    swap = w.swap(r.swap.id)
    assert swap.status == "confirmed" and len(w.fills()) == 1 and w.cash() == 45_000
    assert wallet(w).reconcile_status == "ok", wallet(w).diff
    with w.env.session() as s:
        last = s.scalars(select(RealSignLog).order_by(RealSignLog.seq.desc())).first()
        assert last is not None and last.outcome == "resolved" and last.tx_hash is not None
        assert (last.detail or "").startswith(reconcile.FOUND_LATE)
    later(w)
    assert len(w.fills()) == 1 and entries(w, "chain_in") == [] and entries(w, "chain_out") == []


def test_low_on_fees_is_said_once_a_day(w: World) -> None:
    w.chain.fund(WALLET, "ETH_GAS", -(10**16 - 10**14))  # 0.0001 ETH left
    w.tick()
    assert len(inbox(w, "real_gas_low")) == 1 and status(w)["wallet"]["lowOnFees"] is True
    later(w)
    assert len(inbox(w, "real_gas_low")) == 1
    later(w, 24 * 60)
    assert len(inbox(w, "real_gas_low")) == 2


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
