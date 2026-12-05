"""Who is calling. Privy access token (ES256, Privy's JWKS) -> privy:<did>; else X-Device-Id (a UUID) ->
device:<uuid>; else 401. Plus token checks for internal (engine), admin and dev routes."""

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

from .accounts import get_or_create_user
from .clock import get_clock
from .config import get_settings
from .db import get_db
from .errors import ApiError
from .models import User

JWKS_URL = "https://auth.privy.io/api/v1/apps/{app_id}/jwks.json"
SIGNED_OUT = ApiError(401, "signed_out", "Please sign in again.")


class PrivyVerifier:
    """Checks Privy access tokens against Privy's JWKS, cached for an hour (refetched for an unknown key id)."""

    def __init__(self, app_id: str, fetch_jwks: Callable[[], dict[str, Any]] | None = None,
                 cache_seconds: float = 3600) -> None:
        self.app_id = app_id
        self.fetch_jwks = fetch_jwks or (lambda: httpx.get(JWKS_URL.format(app_id=app_id), timeout=10).json())
        self.cache_seconds = cache_seconds
        self._keys: dict[str, Any] = {}
        self._fetched = 0.0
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


def set_verifier(v: PrivyVerifier) -> None:
    global _verifier
    _verifier = v


def current_user(request: Request, session: Annotated[Session, Depends(get_db)]) -> User:
    now = get_clock().now()
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer "):
        if _verifier is None:
            raise SIGNED_OUT
        try:
            claims = _verifier.verify(header[7:].strip())
        except (jwt.PyJWTError, httpx.HTTPError, ValueError):
            raise SIGNED_OUT from None
        return get_or_create_user(session, f"privy:{claims['sub']}", "privy", now)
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


def require_dev(request: Request) -> None:
    if not get_settings().dev_tools:
        raise ApiError(403, "turned_off", "Dev tools are turned off.")
