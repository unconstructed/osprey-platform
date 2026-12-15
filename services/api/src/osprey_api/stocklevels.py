"""The stocks risk quiz, the five levels for stocks and the three access tiers (docs/stocks-plan.md section 4;
decisions 7, 8 and 18). Stocks only: crypto has no customer level (owner, 2026-12-05) and nothing here touches it.

The quiz suggests a level and sets it; the customer may then pick any of the five. The level gives the access:
Cash-first and Steady are Training wheels, Balanced and up are Standard. God mode overrides both, 24 hours after it
is asked for (worked out on each read: no job). stocks.place runs check_kind and check_size on every hand order.

PLACEHOLDERS for the owner's OK, marked in the data (`placeholder`, `placeholderFields`), never in the app: the
questions and their scoring, the why and for-who lines, the holding cap, one trade a day, and the fund lists.
"""

import re
from collections.abc import Mapping
from datetime import datetime, time, timedelta
from decimal import Decimal
from typing import TYPE_CHECKING, Any, Literal

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .broker import FINAL, Asset
from .errors import bad_request
from .models import StockMixOrder, StockOrder, StockProfile, StockSubscription, iso
from .money import to_cents
from .risklevels import get_level, level_ids

if TYPE_CHECKING:
    from .stocks import Holdings

Kind = Literal["fund", "stock", "leveraged"]
Access = Literal["training", "standard", "god"]
GOD_WAIT = timedelta(hours=24)


# --- the quiz (placeholder) ---

QUIZ: tuple[tuple[str, str, tuple[tuple[str, str], ...]], ...] = (
    # (question id, question, answers (id, text)): the answers are worth 0, 1 and 2 points, in order.
    ("drop", "If your stocks fell 20% in a month, what would you do?",
     (("sell", "Sell, so it can’t fall further"), ("wait", "Wait for it to come back"),
      ("buy_more", "Buy more while it’s cheaper"))),
    ("when", "When might you need this money?",
     (("year", "Within a year"), ("few_years", "In 1 to 5 years"), ("later", "Not for 5 years or more"))),
    ("experience", "Have you put money in stocks or funds before?",
     (("none", "No, this is my first time"), ("funds", "Yes, in funds or a retirement plan"),
      ("stocks", "Yes, and I’ve picked single stocks myself"))),
    ("income", "How steady is your income?",
     (("unsteady", "Not steady right now"), ("mostly", "Mostly steady"),
      ("steady", "Steady, with some left over each month"))),
    ("savings", "How much of your savings would this be?",
     (("most", "More than half"), ("some", "A quarter to a half"), ("little", "Less than a quarter"))),
    ("goal", "What matters most to you with this money?",
     (("keep", "Not losing what I put in"), ("grow", "Growing it, with some ups and downs"),
      ("most", "The most growth, even with big falls"))),
)
# The highest total that gives each level (0-12).
BANDS = ((3, "cash-first"), (6, "steady"), (8, "balanced"), (10, "bold"), (12, "explorer"))
# Safety caps, strictest first: (question, answer, the most it allows, why).
CAPS = (
    ("when", "year", "cash-first",
     "You may need this money within a year, so we suggest keeping stocks to a small part of it."),
    ("drop", "sell", "steady",
     "You’d rather sell than ride out a big fall, so we suggest a calm level that falls less."),
    ("experience", "none", "steady", "Since this is your first time with stocks, we suggest starting with funds."),
    ("savings", "most", "steady", "This is most of your savings, so we suggest a calm level."),
)
WHY = {
    "cash-first": "Your answers point to keeping most of this money safe.",
    "steady": "Your answers point to steady growth with moderate falls.",
    "balanced": "You have time and some experience, so we suggest more stocks, with bigger swings.",
    "bold": "You have years to wait and can ride out large falls.",
    "explorer": "You have years to wait, experience, and want the most growth, even with big falls.",
}


def valid_answers(answers: Mapping[str, str]) -> bool:
    """Every question answered with one of its answers, and nothing else."""
    return (set(answers) == {q for q, _, _ in QUIZ}
            and all(answers[q] in {a for a, _ in options} for q, _, options in QUIZ))


def score(answers: Mapping[str, str]) -> tuple[str, str]:
    """The level the quiz suggests for valid answers, and why in one sentence."""
    total = sum([a for a, _ in options].index(answers[q]) for q, _, options in QUIZ)
    level = next(lv for top, lv in BANDS if total <= top)
    why = WHY[level]
    rank = level_ids().index
    for q, a, most, reason in CAPS:
        if answers[q] == a and rank(most) < rank(level):
            level, why = most, reason
    return level, why


# --- the levels and the access tiers ---

# A stocks "for who" line per level (placeholder copy); the names are risk-levels.json's, so there is one scale.
LEVEL_TEXT = {
    "cash-first": "For people who may need this money soon and want to keep most of it safe.",
    "steady": "For people starting out who want steady growth and can accept moderate falls.",
    "balanced": "For people with some experience who accept bigger swings for more growth.",
    "bold": "For people who can wait years and ride out large falls.",
    "explorer": "For experienced people who want the most growth, even with big falls.",
}
LEVEL_ACCESS: dict[str, Access] = {"cash-first": "training", "steady": "training", "balanced": "standard",
                                   "bold": "standard", "explorer": "standard"}
HOLDING_CAP_PCT = 50  # placeholder
TIERS: dict[Access, dict[str, Any]] = {
    "training": {"name": "Training wheels",
                 "summary": "Only the index funds on Osprey’s list (like SPY, VOO and BND). By hand, at most "
                            f"{HOLDING_CAP_PCT}% of your stock money in any one and one trade a day in each. Stock "
                            "mixes trade with Approve each trade.",
                 "kinds": ["fund"], "holdingCapPct": HOLDING_CAP_PCT, "tradesPerDayPerHolding": 1,
                 "placeholderFields": ["holdingCapPct", "tradesPerDayPerHolding", "kinds"]},
    "standard": {"name": "Standard",
                 "summary": "Single stocks and other funds too, with no cap on a holding and no daily count. Not "
                            "leveraged or inverse funds.",
                 "kinds": ["fund", "stock"], "holdingCapPct": None, "tradesPerDayPerHolding": None,
                 "placeholderFields": ["kinds"]},
    "god": {"name": "God mode",
            "summary": "Any stock or fund the broker offers, leveraged and inverse funds too, with no caps. Never "
                       "margin, options or shorting.",
            "kinds": ["fund", "stock", "leveraged"], "holdingCapPct": None, "tradesPerDayPerHolding": None,
            "placeholderFields": []},
}

# What counts as a fund (placeholder: index funds and ETFs, broad stock, international, bond and T-bill). Any other
# symbol, other funds included, counts as a single stock: the safe side.
FUNDS = frozenset((
    "SPY VOO IVV VTI ITOT SCHB SCHX QQQ QQQM DIA IWM VXUS VEA VWO IEFA IEMG VT ACWI SCHD VIG VYM VNQ BND AGG BNDX "
    "SCHZ TLT IEF SHY BIL SGOV TIP VTIP VGIT VGSH").split())
# Leveraged and inverse funds (placeholder), plus any whose name has one of these words, a multiple from 1X to 5X
# ("1.5X", "-1X"; not "10x Genomics"), or starts "ProShares Ultra" or "ProShares Short" (whole words, so not
# "Short-Term").
LEVERAGED = frozenset((
    "TQQQ SQQQ QLD QID UPRO SPXU SSO SDS SPXL SPXS SH PSQ DOG DXD UDOW SDOW TNA TZA SOXL SOXS LABU LABD FAS FAZ "
    "TMF TMV UVXY SVXY NUGT DUST TECL TECS YINN YANG BOIL KOLD UCO SCO").split())
LEVERAGED_WORDS = frozenset({"INVERSE", "LEVERAGED", "ULTRAPRO", "ULTRASHORT", "BEAR"})
MULTIPLE = re.compile(r"-?[1-5](\.\d+)?X")
LEVERAGED_FAMILIES = (["PROSHARES", "ULTRA"], ["PROSHARES", "SHORT"])


def kind_of(symbol: str, name: str) -> Kind:
    """A fund on the list, a leveraged or inverse fund, or (anything else) a single stock."""
    words = [w for w in re.split(r"[\s,()/]+", name.upper()) if w]
    if (symbol in LEVERAGED or LEVERAGED_WORDS & set(words) or any(MULTIPLE.fullmatch(w) for w in words)
            or words[:2] in LEVERAGED_FAMILIES):
        return "leveraged"
    return "fund" if symbol in FUNDS else "stock"


def guide_json() -> dict[str, Any]:
    """GET /stocks/levels: the quiz (without its points), the five levels for stocks and the three tiers."""
    return {
        "placeholder": True,
        "quiz": [{"id": q, "text": text, "answers": [{"id": a, "text": t} for a, t in options]}
                 for q, text, options in QUIZ],
        "levels": [{"id": lv, "name": get_level(lv)["name"], "forWho": LEVEL_TEXT[lv], "access": LEVEL_ACCESS[lv]}
                   for lv in level_ids()],
        "tiers": [{"id": tier} | t for tier, t in TIERS.items()],
    }


# --- a customer's profile ---

def get_profile(session: Session, user_key: str) -> StockProfile | None:
    """None: quiz not taken and God mode never asked (Training wheels)."""
    return session.get(StockProfile, user_key)


def god_status(p: StockProfile | None, now: datetime) -> Literal["off", "waiting", "on"]:
    if p is None or p.god_asked_at is None:
        return "off"
    return "waiting" if now < p.god_asked_at + GOD_WAIT else "on"


def access_of(p: StockProfile | None, now: datetime) -> Access:
    """God mode once it is on; else from the level; else (no quiz yet) Training wheels."""
    if god_status(p, now) == "on":
        return "god"
    return LEVEL_ACCESS.get(p.level, "training") if p is not None and p.level else "training"


def profile_json(p: StockProfile | None, now: datetime) -> dict[str, Any]:
    asked = p.god_asked_at if p is not None else None
    return {"level": p.level if p else None, "suggested": p.suggested if p else None, "why": p.why if p else None,
            "quizAt": iso(p.quiz_at) if p else None, "levelAt": iso(p.level_at) if p else None,
            "access": access_of(p, now),
            "godMode": {"status": god_status(p, now), "askedAt": iso(asked),
                        "onAt": iso(asked + GOD_WAIT) if asked else None}}


CURLY = str.maketrans({"‘": "'", "’": "'", "“": '"', "”": '"'})
TRIM = " \t\r\n'\""


def normalize_typed(s: str) -> str:
    """What was typed to unlock God mode, ignoring case, curly quotes, outer spaces and quotes, and one final period.
    The app's typedIt mirrors this."""
    return s.translate(CURLY).lower().strip(TRIM).removesuffix(".").strip(TRIM)


# --- the checks on a stock order (stocks.place) ---

# An order that is done: final at the broker (or no longer followed: stocks.untrack), or failed (it never got there).
# Any other is still open: waiting for the broker (for the market to open, say) or, UNSURE, sent with its answer
# lost, so it may or may not be there.
NOT_OPEN = (*FINAL, "failed")
UNSURE = ("sending", "unknown")


def _first_standard_name() -> str:
    return str(get_level(next(lv for lv in level_ids() if LEVEL_ACCESS[lv] == "standard"))["name"])


def counts_orders(profile: StockProfile | None, now: datetime) -> bool:
    """True when your access counts your orders (Training wheels): stocks.place first brings them up to date."""
    tier = TIERS[access_of(profile, now)]
    return tier["tradesPerDayPerHolding"] is not None or tier["holdingCapPct"] is not None


def check_locked(profile: StockProfile | None, asset: Asset, side: str, now: datetime) -> None:
    """Raises 400 `locked` for a buy your access doesn't allow. Sells are never locked, so nobody is trapped in a
    holding. Stock mixes' legs are checked with this alone: the holding cap and one trade a day are for hand orders
    (owner, 2026-12-14)."""
    tier = TIERS[access_of(profile, now)]
    kind = kind_of(asset.symbol, asset.name)
    if side == "buy" and kind not in tier["kinds"]:
        if kind == "leveraged":
            raise bad_request("locked", f"{asset.symbol} is a leveraged or inverse fund: those need God mode "
                                        "(Account).")
        if profile is None or profile.level is None:
            raise bad_request("locked", f"Training wheels allows only the funds on Osprey’s list until you take the "
                                        f"quiz (Strategies, Stocks). Single stocks and other funds unlock at "
                                        f"{_first_standard_name()}, or in God mode (Account).")
        raise bad_request("locked", f"{get_level(profile.level)['name']} holds funds on Osprey’s list only. Single "
                                    f"stocks and other funds unlock at {_first_standard_name()}: change your stock "
                                    "level or unlock God mode in Account.")


def hand_orders() -> Any:
    """A filter for stock orders that are yours: sent by hand, or by a Take profit or Trailing stop rule (it sells
    your own shares). An order a run with a book sent (a stock mix's or a rule's that buys: stock_mix_orders)
    doesn't count toward the hand-order checks below."""
    from .stockmix import SELLS_YOURS

    yours = select(StockSubscription.id).where(StockSubscription.mix.in_(SELLS_YOURS))
    return StockOrder.id.not_in(select(StockMixOrder.order_id).where(StockMixOrder.subscription_id.not_in(yours)))


def check_kind(session: Session, profile: StockProfile | None, user_key: str, asset: Asset, side: str,
               now: datetime) -> None:
    """Raises 400 `locked` for a buy your access doesn't allow (check_locked), and `one_a_day` for a second hand
    trade in one holding under Training wheels (buys and sells): one sent today (New York), or one still waiting for
    the broker, whatever its day, so orders queued for one open can't stack up."""
    from .stocks import NEW_YORK

    check_locked(profile, asset, side, now)
    tier = TIERS[access_of(profile, now)]
    most = tier["tradesPerDayPerHolding"]
    if most is None:
        return
    day = datetime.combine(now.astimezone(NEW_YORK).date(), time(0), NEW_YORK)
    counted = session.execute(select(StockOrder.at, StockOrder.status).where(
        StockOrder.user_key == user_key, StockOrder.symbol == asset.symbol,
        StockOrder.status.not_in(("rejected", "failed")), hand_orders(),
        or_(StockOrder.at >= day, StockOrder.status.not_in(NOT_OPEN)))).all()
    if len(counted) < most:
        return
    head = f"{tier['name']} allows one trade a day in each holding"
    if any(at >= day and status not in UNSURE for at, status in counted):
        raise bad_request("one_a_day", f"{head}, and you’ve traded {asset.symbol} today. Try again tomorrow, New "
                                       "York time.")
    if any(status not in UNSURE for _, status in counted):
        raise bad_request("one_a_day", f"{head}, and your last {asset.symbol} order is still waiting to fill. Try "
                                       "again once it has.")
    raise bad_request("one_a_day", f"We’re still checking your last {asset.symbol} order with the broker. Look at "
                                   "your orders in a few minutes.")


def check_size(session: Session, profile: StockProfile | None, user_key: str, owner: str, asset: Asset,
               usd_cents: int, h: "Holdings", now: datetime) -> None:
    """Raises 400 `holding_cap` for a buy that takes one holding past the tier's share of the stock account's
    equity (Training wheels only). Your holding counts your hand buys still waiting for the broker, and never the
    shares your stock mixes hold. On Osprey's shared Demo account (owner "osprey"), which holds every Demo
    customer's shares, it is your own hand orders' shares only."""
    from .stockmix import in_mixes
    from .stocks import cache_key

    tier = TIERS[access_of(profile, now)]
    pct = tier["holdingCapPct"]
    if pct is None:
        return
    pos = next((p for p in h.positions if p.symbol == asset.symbol), None)
    mine = list(session.scalars(select(StockOrder).where(
        StockOrder.user_key == user_key, StockOrder.owner == owner, StockOrder.symbol == asset.symbol,
        hand_orders())))
    if pos is None:
        held = 0
    elif owner == "osprey":
        shares = sum(((o.filled_qty or 0) * (1 if o.side == "buy" else -1) for o in mine), Decimal(0))
        held = to_cents(min(max(shares, Decimal(0)), pos.qty) * pos.price)
    else:
        mixed = in_mixes(session, cache_key(owner, user_key)).get(asset.symbol, Decimal(0))
        held = to_cents(max(pos.qty - mixed, Decimal(0)) * pos.price)
    held += sum(max(0, o.usd_cents - to_cents((o.filled_qty or 0) * (o.filled_price or 0)))
                for o in mine if o.side == "buy" and o.status not in NOT_OPEN)
    cap = to_cents(h.account.equity) * pct // 100
    if held + usd_cents <= cap:
        return
    head = f"{tier['name']} keeps each holding to {pct}% of your stock money"
    room = cap - held
    if room < 100:
        raise bad_request("holding_cap", f"{head}, and your {asset.symbol} is already there.")
    raise bad_request("holding_cap", f"{head}, so you can buy up to ${room / 100:,.2f} more of {asset.symbol}.")
