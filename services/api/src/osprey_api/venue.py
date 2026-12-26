"""Where a real book (accounts.is_real) trades: a person's own wallet on Base (realcrypto/) or their own Coinbase
(coinbase/). What the trade checks ask is asked here, by user key."""

from sqlalchemy.orm import Session

from . import accounts
from .coinbase import gate as coinbase
from .models import RealWallet
from .realcrypto import coins as base_coins
from .realcrypto import gate as base


def crypto_on(session: Session, user_key: str) -> bool:
    return (coinbase if accounts.is_coinbase(user_key) else base).crypto_on(session, user_key)


def tradable(user_key: str) -> tuple[str, ...]:
    """The coins a real book buys."""
    return coinbase.tradable() if accounts.is_coinbase(user_key) else base_coins.tradable()


def can_sell(user_key: str, coin: str) -> bool:
    """A coin no longer bought can still be sold by whoever holds it."""
    return accounts.is_coinbase(user_key) or coin in base_coins.sellable()


def only_these(user_key: str) -> str:
    """Why a coin can't be traded."""
    if accounts.is_coinbase(user_key):
        return "Coinbase doesn't trade it against dollars right now."
    return f"Real money trades only {', '.join(base_coins.tradable())} for now."


def not_ready(session: Session, user_key: str) -> tuple[str, str] | None:
    """(code, reason) when the wallet or account behind the book can't trade now."""
    if accounts.is_coinbase(user_key):
        row = coinbase.row_of(session, user_key)
        if row is not None and row.reconcile_status == "short":
            return "wallet_short", "Your Coinbase holds less than Osprey's books, so nothing was traded."
        return None
    wallet = session.get(RealWallet, user_key, populate_existing=True)
    if wallet is None or not wallet.wallet_id or not wallet.address:
        return "no_wallet", "Your wallet on Base wasn't found, so nothing was swapped."
    if wallet.reconcile_status == "short":
        return "wallet_short", "Your wallet on Base holds less than Osprey's books, so nothing was swapped."
    return None


def where(user_key: str) -> str:
    return "in your Coinbase" if accounts.is_coinbase(user_key) else "on Base"
