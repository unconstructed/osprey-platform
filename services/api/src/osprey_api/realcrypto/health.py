"""The hourly health check of real money for crypto, run by the swap worker for each wallet whose switch is on. It
asks Privy and Base mainnet the same as turning it on does (check.wallet_check): the chain is Base mainnet, the coins'
contracts and CoW Protocol's are the pinned ones, the person's wallet is the one crypto was turned on with, Osprey's
key is on it with exactly PRIVY_POLICY_ID, and the policy is owned by PRIVY_POLICY_OWNER_ID with the same rules (the
same hash as at turn-on, and exactly what today's cap and coins make).

Anything found wrong turns crypto off ("health"), with an inbox message saying why; the person turns it on again with
REAL MONEY once it is fixed. Privy or Base not answering is not a finding: nothing can be signed then anyway (the
worker holds every swap), so the check is tried again in 5 minutes. A pass is kept as signer_ok_at. Logs never carry
the user key (it holds the person's DID).
"""

import logging
from datetime import datetime, timedelta

from sqlalchemy.orm import Session

from .. import accounts
from ..models import RealWallet
from . import calldata as cd
from . import check, gate
from .chain import Chain
from .privy import Privy

log = logging.getLogger(__name__)
EVERY = timedelta(hours=1)
RETRY = timedelta(minutes=5)
OFFLINE = frozenset({"chain_offline", "signer_offline"})  # can't be checked now: tried again
_tried: dict[str, datetime] = {}  # user key -> the last check that couldn't run (in memory: a restart checks again)


def reset() -> None:
    _tried.clear()


def due(row: RealWallet, now: datetime) -> bool:
    if not row.crypto_on:
        return False
    if (t := _tried.get(row.user_key)) is not None and now - t < RETRY:
        return False
    return row.signer_ok_at is None or now - row.signer_ok_at >= EVERY


def run(session: Session, privy: Privy, chain: Chain, user_key: str, now: datetime) -> list[gate.Reason]:
    """Checks one wallet whose switch is on. Returns what was found wrong (empty when it passed or couldn't run).
    Commits."""
    found = check.wallet_check(privy, chain, gate.did_of(user_key))
    acc = accounts.current_account(session, user_key, now)
    with accounts.account_lock(acc.id):
        row = session.get(RealWallet, user_key, populate_existing=True)
        if row is None or not row.crypto_on:
            session.commit()
            return []
        wrong = [r for r in found.reasons if r.code not in OFFLINE]
        if not found.reasons:
            if found.wallet_id != row.wallet_id or not (found.address and row.address
                                                        and cd.same(found.address, row.address)):
                wrong = [gate.Reason("wallet_changed", "Privy now gives a different wallet than the one real money "
                                                       "for crypto was turned on with.")]
            elif found.policy_hash != row.policy_hash:
                wrong = [gate.Reason("policy_changed", "Osprey's Privy policy changed since real money for crypto "
                                                       "was turned on.")]
        if wrong:
            log.warning("real money health check failed for a wallet: %s",
                        ", ".join(r.code for r in wrong))
            gate.turn_off(session, user_key, acc.id, now, " ".join(r.message for r in wrong))
            _tried.pop(user_key, None)
        elif found.reasons:  # Privy or Base didn't answer: tried again in 5 minutes
            log.warning("real money health check couldn't run for a wallet: %s",
                        ", ".join(r.code for r in found.reasons))
            _tried[user_key] = now
        else:
            row.signer_ok_at = now
            _tried.pop(user_key, None)
        session.commit()
    return wrong
