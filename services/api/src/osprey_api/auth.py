"""Who is calling. Privy access token (ES256, Privy's JWKS) -> privy:<did>; else X-Device-Id (a UUID) ->
device:<uuid>; else 401. With X-Osprey-Book: real, a verified Privy token of someone who may use real money for crypto
(the owner, or an invited customer), as their real book real:<did> (realcrypto/gate.py); anyone else 403. With
X-Osprey-Book: paper, any verified Privy token, as that person's paper account paper:<did> (pretend.py). Plus token
checks for internal (engine), admin and dev routes. X-Osprey-Book: coinbase is the same for crypto in their own
Coinbase, as coinbase:<did> (coinbase/gate.py).

Invited customers' real money works from the public address. The owner's own is only for the box's port forward
(http://localhost:8000; infra/PROD.md): a request that came through Cloudflare (its cf-* or cdn-loop headers) or for any
host but the box itself is refused the owner's real book (unless the owner is on the invite list too), and, while the
owner's real money for stocks is on, any change on the stock routes (403 real_money_local_only)."""

import hmac
import threading
import time
import uuid
from collections.abc import Callable
from typing import Annotated, Any

import httpx
import jwt
from fastapi import Depends, Request
from sqlalchemy.orm import Session

from . import pretend, realmoney
from .accounts import get_or_create_user
from .clock import get_clock
from .coinbase import gate as coinbase_gate
from .config import get_settings
from .db import get_db
from .errors import ApiError
from .models import User
from .realcrypto import gate as real_gate
from .realcrypto import reconcile

JWKS_URL = "https://auth.privy.io/api/v1/apps/{app_id}/jwks.json"
SIGNED_OUT = ApiError(401, "signed_out", "Please sign in again.")
NOT_REAL = ApiError(403, "real_money_not_allowed", "Real money isn't available for this account.")
LOCAL_ONLY = ApiError(403, "real_money_local_only", "Real money works only through the port forward: "
                                                    "http://localhost:8000.")
CLOUDFLARE_HEADERS = ("cf-connecting-ip", "cf-ray", "cf-visitor", "cdn-loop")
LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "[::1]"})
READS = frozenset({"GET", "HEAD", "OPTIONS"})


def from_outside(request: Request) -> bool:
    """Whether a request came through the public tunnel (Cloudflare adds its headers) or for a host other than the
    box itself (the port forward reaches it as localhost). Fails closed: no Host is outside."""
    headers = request.headers
    if any(name in headers for name in CLOUDFLARE_HEADERS):
        return True
    host = headers.get("host", "").strip().lower()
    name = host.split("]")[0] + "]" if host.startswith("[") else host.split(":")[0]
    return name not in LOCAL_HOSTS


class PrivyVerifier:
    """Checks Privy access tokens against Privy's JWKS, cached for an hour (refetched for an unknown key id)."""

    def __init__(self, app_id: str, fetch_jwks: Callable[[], dict[str, Any]] | None = None,
                 cache_seconds: float = 3600) -> None:
        self.app_id = app_id
        self.fetch_jwks = fetch_jwks or (lambda: httpx.get(JWKS_URL.format(app_id=app_id), timeout=10).json())
        self.cache_seconds = cache_seconds
        self._keys: dict[str, Any] = {}
        self._fetched = float("-inf")  # never: monotonic() starts near 0 when the machine does, so 0.0 is "just now"
        self._lock = threading.Lock()

    def _key(self, kid: str) -> Any:
        with self._lock:
            age = time.monotonic() - self._fetched
            if age > self.cache_seconds or (kid not in self._keys and age > 60):
                jwks = jwt.PyJWKSet.from_dict(self.fetch_jwks())
                self._keys = {k.key_id: k.key for k in jwks.keys if k.key_id}
                self._fetched = time.monotonic()
            return self._keys.get(kid)

    def verify(self, token: str) -> dict[str, Any]:
        """The token's claims; raises jwt.PyJWTError if it is not a valid, unexpired token for this app."""
        if not self.app_id:
            raise jwt.InvalidTokenError("PRIVY_APP_ID is not set")
        kid = jwt.get_unverified_header(token).get("kid")
        key = self._key(kid) if kid else None
        if key is None:
            raise jwt.InvalidTokenError("unknown signing key")
        claims: dict[str, Any] = jwt.decode(token, key, algorithms=["ES256"], audience=self.app_id,
                                            issuer="privy.io", options={"require": ["sub", "exp"]})
        return claims


_verifier: PrivyVerifier | None = None
REAL_BOOKS = (real_gate.REAL_BOOK, coinbase_gate.BOOK)


def set_verifier(v: PrivyVerifier) -> None:
    global _verifier
    _verifier = v


def _verified_sub(header: str) -> str:
    if _verifier is None:
        raise SIGNED_OUT
    try:
        claims = _verifier.verify(header[7:].strip())
    except (jwt.PyJWTError, httpx.HTTPError, ValueError):
        raise SIGNED_OUT from None
    return str(claims["sub"])


def book_of(request: Request) -> str:
    """The book a request asks for: "" (the person's own), "real", "coinbase" or "paper" (else current_user refuses)."""
    return request.headers.get(real_gate.BOOK_HEADER, "").strip()


def current_user(request: Request, session: Annotated[Session, Depends(get_db)]) -> User:
    now = get_clock().now()
    header = request.headers.get("authorization", "")
    book = book_of(request)
    if book == pretend.PAPER_BOOK:  # paper money: from anywhere, but only with a login
        if not header.lower().startswith("bearer "):
            raise SIGNED_OUT
        return pretend.paper_user(session, _verified_sub(header), now)
    if book:
        if book not in REAL_BOOKS:
            raise ApiError(400, "bad_book", "That book isn't known. Please reload the app.")
        if not header.lower().startswith("bearer "):  # a device never reaches real money
            raise NOT_REAL
        sub = _verified_sub(header)
        coinbase = book == coinbase_gate.BOOK
        if not (coinbase_gate if coinbase else real_gate).may_use(sub):
            raise NOT_REAL
        if from_outside(request) and not real_gate.invited(sub):  # the tunnel, or another host: customers only
            raise LOCAL_ONLY
        if coinbase:
            return get_or_create_user(session, coinbase_gate.key_of(sub), coinbase_gate.BOOK, now)
        reconcile.asked(real_gate.real_user_key(sub), now)  # the app is open on this wallet: read it more often
        return get_or_create_user(session, real_gate.real_user_key(sub), "real", now)
    if header.lower().startswith("bearer "):
        return get_or_create_user(session, f"privy:{_verified_sub(header)}", "privy", now)
    device = request.headers.get("x-device-id", "")
    if device:
        try:
            device_id = str(uuid.UUID(device))
        except ValueError:
            raise ApiError(401, "bad_device_id", "This device could not be recognized. Please reload the app.") \
                from None
        return get_or_create_user(session, f"device:{device_id}", "device", now)
    raise ApiError(401, "signed_out", "Please sign in, or open the app on this device again.")


CurrentUser = Annotated[User, Depends(current_user)]
Db = Annotated[Session, Depends(get_db)]


def _bearer_is(request: Request, token: str, area: str) -> None:
    if not token:
        raise ApiError(403, "turned_off", f"The {area} endpoints are turned off.")
    given = request.headers.get("authorization", "").removeprefix("Bearer ").strip()
    if not hmac.compare_digest(given.encode(), token.encode()):
        raise ApiError(401, "bad_token", "That token is not valid.")


def require_engine(request: Request) -> None:
    _bearer_is(request, get_settings().engine_token, "engine")


def require_admin(request: Request) -> None:
    _bearer_is(request, get_settings().admin_token, "admin")


def real_stocks_local_only(request: Request, session: Annotated[Session, Depends(get_db)]) -> None:
    """The stock routes: while the owner's real money for stocks is on (realmoney.is_on), a change (any method but a
    read) that came from outside the port forward is refused, as it would reach the live account. Turning real money
    for stocks off is a safety step and works from anywhere: its own route refuses only turning it on from outside."""
    if request.method in READS or not from_outside(request) or book_of(request) == pretend.PAPER_BOOK:
        return  # the paper account never reaches a live account (stocks.paper_for)
    if request.method == "POST" and request.url.path.rstrip("/").endswith("/stocks/real-money"):
        return  # routes/stocks.switch_real_money: on only through the port forward, off from anywhere
    header = request.headers.get("authorization", "")
    if not header.lower().startswith("bearer "):
        return  # a device user never has real money
    key = f"privy:{_verified_sub(header)}"
    if realmoney.is_owner(key) and realmoney.is_on(session, key):
        raise LOCAL_ONLY


def not_on_real_book(request: Request) -> None:
    """Every route but main.REAL_ROUTES: the real book's header is refused (bank, dev, stocks, ...)."""
    if book_of(request) in REAL_BOOKS:
        raise ApiError(403, "not_on_real_money", "This isn't available with real money.")


def require_dev(request: Request) -> None:
    if not get_settings().dev_tools:
        raise ApiError(403, "turned_off", "Dev tools are turned off.")
