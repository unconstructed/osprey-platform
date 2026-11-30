"""Hold this mix (spec section 8): the user's own mix for the free pool, not our strategy.

The free pool is held as cryptoSharePct crypto, split btcSplitPct BTC / the rest ETH, the remainder cash (USDC).
Only mixes within Steady's limits are accepted. Checked every 5 minutes:
- a band or reset rebalance (all trades back to the target) when a coin leaves its band (bandPct % of its target)
  or the reset is due, and the wait of ceil(30 / cap) days since the last one has passed;
- otherwise, when Steady's limits are broken (a coin over 60%, cash under 20%), the sells that fix them, which
  ignore the wait and the cap and don't count as a rebalance.
Shares are of the whole free pool (other coins in it are left alone). Trades run in the mix's mode through
submit(); none while one of its trades waits for the user's OK. The label is a placeholder from the crypto share.
"""

import logging
import math
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import accounts, ledger, risklevels, scheduler
from ..errors import bad_request
from ..models import Account, HoldMix, User, iso
from ..money import MIN_ORDER_CENTS, fee_cents, usd, value_cents, value_cents_of
from ..prices import get_prices
from ..trading.intent import Side, SubmitResult, TradeIntent
from ..trading.router import submit
from . import MODES, cancel_pending, has_pending

log = logging.getLogger(__name__)
SOURCE_ID = "hold_mix"
COINS = ("BTC", "ETH")
BANDS = (30, 50)
RESETS = (90, 180, 365, None)
SMALL_POOL_CENTS = 500_000  # up to 5,000 USD: band 30, cap 2; above: band 50, cap 1 (owner-approved)


def steady() -> dict[str, Any]:
    return risklevels.get_level("steady")


def caps() -> list[int | None]:
    choices: list[int | None] = steady().get("holdMixCapChoices", [1, 2, 4, 8, None])
    return choices


def defaults_for(value_cents_: int) -> tuple[int, int]:
    """(bandPct, capPer30d) for a free pool of this size."""
    return (30, 2) if value_cents_ <= SMALL_POOL_CENTS else (50, 1)


def label_for(crypto_pct: float) -> str:
    """Placeholder until the lab's backtest decides it: up to 50% crypto Steady, up to 80% Balanced, above Bold."""
    return "steady" if crypto_pct <= 50 else "balanced" if crypto_pct <= 80 else "bold"


def wait_days(cap: int | None) -> int | None:
    return None if cap is None else math.ceil(30 / cap)


def next_allowed(hm: HoldMix) -> datetime | None:
    days = wait_days(hm.cap_per_30d)
    return None if days is None or hm.last_rebalance_at is None else hm.last_rebalance_at + timedelta(days=days)


def pct(share: Decimal | float) -> str:
    return f"{float(share) * 100:.1f}".rstrip("0").rstrip(".") + "%"


# --- validation ---

def check_mix(crypto: float, split: float) -> None:
    lv = steady()
    top = 100 - lv["minCashPct"]
    if not 0 <= crypto <= top or crypto % 5:
        raise bad_request("bad_mix", f"Pick a crypto share from 0% to {top}%, in steps of 5%.")
    if not 0 <= split <= 100 or split % 10:
        raise bad_request("bad_mix", "Pick how your crypto splits between Bitcoin and Ethereum in steps of 10%.")
    for name, share in (("Bitcoin", crypto * split / 100), ("Ethereum", crypto * (100 - split) / 100)):
        if share > lv["maxCoinPct"]:
            raise bad_request("bad_mix", f"That mix puts {share:g}% in {name}, and the most one coin can have is "
                                         f"{lv['maxCoinPct']}%. Pick a smaller crypto share or a more even split.")


def _check_fields(f: dict[str, Any]) -> None:
    if "enabled" in f and not isinstance(f["enabled"], bool):
        raise bad_request("bad_setting", "Please turn your mix on or off.")
    if "bandPct" in f and f["bandPct"] not in BANDS:
        raise bad_request("bad_band", "Pick a band of 30% or 50%.")
    if "capPer30d" in f and f["capPer30d"] not in caps():
        raise bad_request("bad_cap", "Pick at most 1, 2, 4 or 8 rebalances in 30 days, or no limit.")
    if "resetDays" in f and f["resetDays"] not in RESETS:
        raise bad_request("bad_reset", "Pick a reset every 90, 180 or 365 days, or none.")
    if "mode" in f and f["mode"] not in MODES:
        raise bad_request("bad_mode", "Pick Auto-trade or Approve each trade.")


# --- the plan: current vs target, and the trades back to the target ---

@dataclass(frozen=True)
class Trade:
    coin: str
    side: Side
    cents: int
    fee_cents: int


@dataclass(frozen=True)
class Plan:
    value_cents: int
    current: dict[str, Decimal]  # BTC, ETH, USDC: share of the free pool, 0 to 1
    target: dict[str, Decimal]
    band_pct: int
    outside: bool
    trades: list[Trade]  # sells first, then buys; each at least 1 USD

    def limit_broken(self) -> tuple[str, str] | None:
        """(what, why) when Steady's limits are broken, else None."""
        lv = steady()
        for c in COINS:
            if self.current[c] * 100 > lv["maxCoinPct"]:
                return c, f"{c} is {pct(self.current[c])} of your free money, over Steady's limit of " \
                          f"{lv['maxCoinPct']}% in one coin"
        if self.value_cents and self.current["USDC"] * 100 < lv["minCashPct"]:
            return "USDC", f"cash is {pct(self.current['USDC'])} of your free money, under Steady's minimum of " \
                           f"{lv['minCashPct']}%"
        return None

    def band(self, coin: str) -> tuple[Decimal, Decimal]:
        t, b = self.target[coin], Decimal(self.band_pct) / 100
        return t * (1 - b), t * (1 + b)

    def target_text(self) -> str:
        return f"{pct(self.target['BTC'])} BTC, {pct(self.target['ETH'])} ETH and {pct(self.target['USDC'])} cash"


def make_plan(session: Session, account_id: str, crypto: float, split: float, band_pct: int,
              prices: dict[str, Decimal]) -> Plan | None:
    """None while a coin in the free pool has no price."""
    pool = accounts.free_pool(session, account_id)
    held = accounts.holdings(session, pool.id)
    value = value_cents(pool.cash_cents, held, prices)
    if value is None or any(c not in prices for c in COINS):
        return None
    coin_cents = {c: value_cents_of(held.get(c, 0), prices[c]) for c in COINS}
    v = Decimal(value)
    target = {"BTC": Decimal(str(crypto * split)) / 10_000, "ETH": Decimal(str(crypto * (100 - split))) / 10_000,
              "USDC": 1 - Decimal(str(crypto)) / 100}
    current = ({"BTC": coin_cents["BTC"] / v, "ETH": coin_cents["ETH"] / v, "USDC": pool.cash_cents / v} if value > 0
               else {c: Decimal(0) for c in ("BTC", "ETH", "USDC")})
    b = Decimal(band_pct) / 100
    outside = value > 0 and any(not target[c] * (1 - b) <= current[c] <= target[c] * (1 + b) for c in COINS)
    trades, cash = [], pool.cash_cents
    diff = {c: target[c] * v - coin_cents[c] for c in COINS}
    for c in COINS:  # sells first: they free the cash for the buys
        cents = int(-diff[c])
        if cents >= MIN_ORDER_CENTS:
            fee = fee_cents(cents)
            trades.append(Trade(c, "sell", cents, fee))
            cash += cents - fee
    for c in COINS:
        cents = int(min(diff[c], Decimal(cash)))
        if cents >= MIN_ORDER_CENTS:
            trades.append(Trade(c, "buy", cents, fee_cents(cents)))
            cash -= cents
    return Plan(value, current, target, band_pct, outside, trades)


def _free_value(session: Session, account_id: str) -> int:
    pool = accounts.free_pool(session, account_id)
    return accounts.pool_value_cents(session, pool) or pool.cash_cents


def _fresh_prices(now: datetime) -> dict[str, Decimal] | None:
    prices = get_prices().latest_prices()
    for c in COINS:
        p = get_prices().price(c, now)
        if p is None:
            return None
        prices[c] = p
    return prices


# --- reading and saving ---

def to_json(hm: HoldMix) -> dict[str, Any]:
    return {"enabled": hm.enabled, "cryptoSharePct": hm.crypto_share_pct, "btcSplitPct": hm.btc_split_pct,
            "bandPct": hm.band_pct, "capPer30d": hm.cap_per_30d, "resetDays": hm.reset_days, "mode": hm.mode,
            "lastRebalanceAt": iso(hm.last_rebalance_at), "nextAllowedAt": iso(next_allowed(hm)),
            "label": label_for(hm.crypto_share_pct), "labelPlaceholder": True}


def get_or_default(session: Session, user: User, now: datetime) -> HoldMix:
    """The saved mix, or (not saved) the defaults for the free pool's size."""
    hm = session.get(HoldMix, user.key)
    if hm is not None:
        return hm
    band, cap = defaults_for(_free_value(session, accounts.current_account(session, user.key, now).id))
    return HoldMix(user_key=user.key, enabled=False, crypto_share_pct=40, btc_split_pct=60, band_pct=band,
                   cap_per_30d=cap, reset_days=None, mode="approve")


def save(session: Session, user: User, now: datetime, fields: dict[str, Any]) -> HoldMix:
    """PUT: any of the HoldMix fields (camelCase). Validated, ledgered. Commits."""
    hm = session.get(HoldMix, user.key)
    _check_fields(fields)
    if hm is None:
        hm = get_or_default(session, user, now)
        session.add(hm)
        session.flush()  # inserted with its defaults first, so a null cap or reset below is stored as null
    crypto = fields.get("cryptoSharePct", hm.crypto_share_pct)
    split = fields.get("btcSplitPct", hm.btc_split_pct)
    if not isinstance(crypto, int | float) or not isinstance(split, int | float):
        raise bad_request("bad_mix", "Please pick a crypto share and a Bitcoin and Ethereum split.")
    check_mix(crypto, split)
    was_on = hm.enabled
    hm.crypto_share_pct, hm.btc_split_pct = int(crypto), int(split)
    hm.enabled = fields.get("enabled", hm.enabled)
    hm.band_pct = fields.get("bandPct", hm.band_pct)
    hm.cap_per_30d = fields.get("capPer30d", hm.cap_per_30d)
    hm.reset_days = fields.get("resetDays", hm.reset_days)
    hm.mode = fields.get("mode", hm.mode)
    hm.updated_at = now
    if hm.enabled and not was_on:
        hm.last_reset_at = now  # the reset clock starts when the mix is turned on
    if was_on and not hm.enabled:
        cancel_pending(session, user.key, "hold_mix", SOURCE_ID, now, "Cancelled when you turned off your mix.")
    title = ("Hold this mix turned on" if hm.enabled and not was_on else
             "Hold this mix turned off" if was_on and not hm.enabled else "Hold this mix changed")
    cap = "no limit on rebalances" if hm.cap_per_30d is None else f"at most {hm.cap_per_30d} rebalances in 30 days"
    reset = "" if hm.reset_days is None else f", reset every {hm.reset_days} days"
    mode = "Auto-trade" if hm.mode == "auto" else "Approve each trade"
    ledger.add_entry(session, user_key=user.key, account_id=accounts.current_account(session, user.key, now).id,
                     kind="hold_mix_changed", now=now, title=title, ref_id=SOURCE_ID,
                     detail=f"{hm.crypto_share_pct}% crypto ({hm.btc_split_pct}% BTC, {100 - hm.btc_split_pct}% "
                            f"ETH), the rest cash; band {hm.band_pct}%, {cap}{reset}; {mode}. "
                            "Your own mix, not our strategy.")
    session.commit()
    return hm


def preview(session: Session, user: User, now: datetime, crypto: float, split: float,
            band_pct: int | None) -> dict[str, Any]:
    """HoldMixPreview: current vs target (percent of the free pool) and the trades and fees a rebalance makes."""
    check_mix(crypto, split)
    if band_pct is not None:
        _check_fields({"bandPct": band_pct})
    acc = accounts.current_account(session, user.key, now)
    band, cap = defaults_for(_free_value(session, acc.id))
    saved = session.get(HoldMix, user.key)
    use_band = band_pct or (saved.band_pct if saved else band)
    plan = make_plan(session, acc.id, crypto, split, use_band, get_prices().latest_prices())
    if plan is None:
        raise bad_request("prices_offline", "Live prices aren't available right now. Please try again in a minute.")
    return {
        "current": {c: round(float(s) * 100, 1) for c, s in plan.current.items()},
        "target": {c: round(float(s) * 100, 1) for c, s in plan.target.items()},
        "outsideBand": plan.outside,
        "trades": [{"coin": t.coin, "side": t.side, "usd": usd(t.cents), "feeUsd": usd(t.fee_cents)}
                   for t in plan.trades],
        "totalFeeUsd": usd(sum(t.fee_cents for t in plan.trades)),
        "defaults": {"bandPct": band, "capPer30d": cap}, "label": label_for(crypto), "labelPlaceholder": True,
        "worstFallPct": None,
    }


# --- trading ---

def _run(session: Session, hm: HoldMix, acc: Account, trades: list[Trade], why: str, kind: str,
         now: datetime) -> list[SubmitResult]:
    results = []
    for t in trades:
        when = iso(now) if kind == "now" else now.date().isoformat()  # automatic tries: once a day at most
        results.append(submit(session, TradeIntent(
            account_id=acc.id, pool="free", coin=t.coin, side=t.side, usd_cents=t.cents, source="hold_mix", why=why,
            mode=hm.mode, source_id=SOURCE_ID, source_name="Hold this mix",  # type: ignore[arg-type]
            decision_key=f"{acc.id}:{kind}:{when}:{t.coin}:{t.side}"), now))
    return results


def _progressed(results: list[SubmitResult]) -> bool:
    return any(r.status in ("filled", "pending") and not r.duplicate for r in results)


def check_one(session: Session, hm: HoldMix, acc: Account, now: datetime) -> list[SubmitResult]:
    """One check of a turned-on mix (call inside the account lock)."""
    if has_pending(session, hm.user_key, "hold_mix", SOURCE_ID):
        return []
    prices = _fresh_prices(now)
    plan = None if prices is None else make_plan(session, acc.id, hm.crypto_share_pct, hm.btc_split_pct,
                                                 hm.band_pct, prices)
    if plan is None:
        return []
    allowed = next_allowed(hm)
    reset_due = (hm.reset_days is not None and hm.last_reset_at is not None
                 and now >= hm.last_reset_at + timedelta(days=hm.reset_days))
    if (plan.outside or reset_due) and (allowed is None or now >= allowed):
        if reset_due:
            why = f"Your mix: the {hm.reset_days}-day reset, back to {plan.target_text()}."
        else:
            c = next(c for c in COINS if not plan.band(c)[0] <= plan.current[c] <= plan.band(c)[1])
            lo, hi = plan.band(c)
            why = (f"Your mix: {c} drifted to {pct(plan.current[c])} of your free money, outside its band of "
                   f"{pct(lo)} to {pct(hi)}, so it goes back to {plan.target_text()}.")
        results = _run(session, hm, acc, plan.trades, why, "reset" if reset_due else "band", now)
        if _progressed(results):
            hm.last_rebalance_at = now
        if reset_due and (not plan.trades or _progressed(results)):
            hm.last_reset_at = now
        return results
    broken = plan.limit_broken()
    if broken is None:
        return []
    fixes = [t for t in plan.trades if t.side == "sell" and (broken[0] == "USDC" or t.coin == broken[0])]
    return _run(session, hm, acc, fixes, f"Your mix: {broken[1]}.", "limit", now) if fixes else []


def run_checks(session: Session, now: datetime) -> None:
    """Job (every 5 minutes): checks every turned-on mix of a user who isn't paused."""
    for hm in session.scalars(select(HoldMix).where(HoldMix.enabled.is_(True))).all():
        user = session.get(User, hm.user_key, populate_existing=True)
        if user is None or user.paused:
            continue
        try:
            acc = accounts.current_account(session, hm.user_key, now)
            with accounts.account_lock(acc.id):
                session.refresh(hm)  # the user may have changed it since the job started
                if hm.enabled:
                    check_one(session, hm, acc, now)
                session.commit()
        except Exception:
            log.exception("hold-mix check for %s failed", hm.user_key)
            session.rollback()


def rebalance_now(session: Session, user: User, now: datetime) -> list[SubmitResult]:
    """POST /hold-mix/rebalance: one rebalance back to the saved target now, in its mode (no wait). A mix never
    saved is the default one GET /hold-mix shows: it is saved (still off) first. Commits."""
    hm = session.get(HoldMix, user.key)
    if hm is None:
        hm = get_or_default(session, user, now)
        hm.updated_at = now
        session.add(hm)
        session.flush()
    acc = accounts.current_account(session, user.key, now)
    with accounts.account_lock(acc.id):
        if has_pending(session, user.key, "hold_mix", SOURCE_ID):
            raise bad_request("waiting", "Your mix already has trades waiting for your OK.")
        prices = _fresh_prices(now)
        plan = None if prices is None else make_plan(session, acc.id, hm.crypto_share_pct, hm.btc_split_pct,
                                                     hm.band_pct, prices)
        if plan is None:
            raise bad_request("prices_offline", "Live prices are offline right now. Please try again in a minute.")
        results = _run(session, hm, acc, plan.trades,
                       f"Your mix: the rebalance you asked for, back to {plan.target_text()}.", "now", now)
        if _progressed(results):
            hm.last_rebalance_at = now
        session.commit()
    return results


scheduler.register("hold_mix", 300, run_checks)
