"""Real money for crypto: Privy's server API (https://api.privy.io), and the only module that reads PRIVY_AUTH_KEY,
Osprey's signing key (the 'osprey-signer' key quorum, PRIVY_AUTH_KEY_ID).

- Every request: Basic auth with the app ID and PRIVY_APP_SECRET, plus the privy-app-id header. 10 s to connect, 20 s
  to read.
- Reads: the owner's user by DID and its Privy embedded wallet (ID and address); a wallet (owner_id, additional_signers
  with their override_policy_ids); a policy (owner_id, rules). Paths and fields are from Privy's own type definitions
  (@privy-io/api-types 0.25.0 in node_modules), except GET /v1/users/{did}, which is from Privy's docs.
- One write that moves money: POST /v1/wallets/{id}/rpc, eth_sendTransaction on caip2 eip155:8453 with a transaction
  Osprey built and checked (calldata.Tx: to, data, value 0, chain_id 8453) and, when given, the nonce Osprey pinned.
  It carries privy-authorization-signature: Osprey's P-256 key signs the RFC 8785 canonical JSON of {version 1,
  method, url, body, headers {privy-app-id, privy-idempotency-key}} with SHA-256 (DER, base64), and the same
  idempotency key goes in reference_id. A timeout or a 5xx is retried with the identical request and key, so Privy
  answers a repeat with its first answer and never sends twice. Once a try may have been sent, any later answer that
  isn't a transaction hash (a refusal, a 409, nonce too low) is reported as timeout: the chain decides.
- The policy's setup writes (POST /v1/aggregations and /v1/policies) use the app secret only, never this key
  (policy.py).

Errors are PrivyError(code) with a plain sentence, raised without the URL, the headers, the key, the DID or Privy's
own words. Codes: policy_denied (Privy's policy refused it; nothing was sent), rejected (Privy refused it; nothing was
sent), unavailable (Privy wasn't reached or asked to wait; nothing was sent), timeout (no clear answer: it may have been
sent; resolve it by its nonce on the chain), not_found, bad_answer, bad_key (Osprey's key can't be read).

Unverified until the owner's check (python -m osprey_api.realcrypto.check) and the first live swaps: the key's
'wallet-auth:' prefix and the signature encoding, the user-by-DID path, whether Privy keeps a caller-set nonce (the
worker reads each mined swap back and turns crypto off on a mismatch; it never signs a step twice),
and whether a repeated idempotency key returns the first transaction hash. Each fails closed.
"""

import base64
import binascii
import logging
import re
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote

import httpx
from cryptography.exceptions import InvalidSignature, UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

from ..config import Settings, get_settings
from . import calldata as cd
from .coins import CHAIN_ID

log = logging.getLogger(__name__)

API = "https://api.privy.io"
TIMEOUT = httpx.Timeout(20.0, connect=10.0)
CAIP2 = f"eip155:{CHAIN_ID}"
KEY_PREFIX = "wallet-auth:"  # how Privy's dashboard shows an authorization key's private key
POLICY_VIOLATION = "policy_violation"  # Privy's error code (@privy-io/api-base PrivyErrorCode.POLICY_VIOLATION)
SEND_TRIES = 3
RETRY_WAIT = 2.0  # seconds before the 2nd try, 4 before the 3rd
MAX_SAFE_INT = 2**53 - 1  # JSON numbers above this aren't exact in JavaScript, so Osprey never sends one
_ID = re.compile(r"^[A-Za-z0-9_-]{1,100}$")
_DID = re.compile(r"^did:privy:[A-Za-z0-9_-]{1,100}$")
_KEY = re.compile(r"^[A-Za-z0-9:_-]{1,64}$")  # an idempotency key: '<swap>:<leg>:<step>:<attempt>'
_HASH = re.compile(r"^0x[0-9a-fA-F]{64}$")
UNREADABLE = "Privy sent an answer Osprey can't read."
UNCLEAR = "Privy didn't answer clearly, so Osprey checks the chain before anything else."


class PrivyError(Exception):
    """A Privy request that didn't work: a code and a plain sentence (never a key, a URL, the DID or Privy's words)."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message

    @property
    def maybe_sent(self) -> bool:
        """Privy may have signed and sent the transaction: find out from the chain by its nonce, never by signing
        another one at a new nonce."""
        return self.code == "timeout"


# --- RFC 8785 canonical JSON and the authorization signature ---

def canonical_json(value: Any) -> bytes:
    """RFC 8785 (JCS) for the JSON Osprey sends: objects with keys sorted by UTF-16 code units, no spaces, strings
    escaped as ECMAScript's JSON.stringify does, integers only (a float or an integer JavaScript can't hold exactly is
    refused). test_real_privy checks it against the `canonicalize` npm package that Privy's own SDK uses."""
    return _jcs(value).encode("utf-8")


def _jcs(v: Any) -> str:
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, int):
        if abs(v) > MAX_SAFE_INT:
            raise ValueError("an integer too big for JSON numbers")
        return str(v)
    if isinstance(v, str):
        return _string(v)
    if isinstance(v, list | tuple):
        return "[" + ",".join(_jcs(x) for x in v) + "]"
    if isinstance(v, Mapping):
        keys = list(v)
        if not all(isinstance(k, str) for k in keys):
            raise ValueError("an object key that isn't a string")
        keys.sort(key=lambda k: k.encode("utf-16-be"))
        return "{" + ",".join(_string(k) + ":" + _jcs(v[k]) for k in keys) + "}"
    raise ValueError(f"no canonical JSON for {type(v).__name__}")


_ESCAPES = {'"': '\\"', "\\": "\\\\", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t"}


def _string(s: str) -> str:
    out = ['"']
    for ch in s:
        if ch in _ESCAPES:
            out.append(_ESCAPES[ch])
        elif ord(ch) < 0x20 or 0xD800 <= ord(ch) <= 0xDFFF:  # control characters and lone surrogates
            out.append(f"\\u{ord(ch):04x}")
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def load_key(text: str) -> ec.EllipticCurvePrivateKey:
    """Osprey's authorization key from PRIVY_AUTH_KEY: 'wallet-auth:' and base64 PKCS#8 DER, as Privy's dashboard
    shows it (the prefix is optional; a PEM block works too). Must be a P-256 key; anything else is bad_key."""
    text = text.strip()
    try:
        if text.startswith("-----BEGIN"):
            key = serialization.load_pem_private_key(text.encode(), password=None)
        else:
            der = base64.b64decode(text.removeprefix(KEY_PREFIX), validate=True)
            key = serialization.load_der_private_key(der, password=None)
    except (ValueError, TypeError, binascii.Error, UnsupportedAlgorithm):
        raise PrivyError("bad_key", "Osprey's Privy key (PRIVY_AUTH_KEY) on the server can't be read.") from None
    if not isinstance(key, ec.EllipticCurvePrivateKey) or not isinstance(key.curve, ec.SECP256R1):
        raise PrivyError("bad_key", "Osprey's Privy key (PRIVY_AUTH_KEY) on the server isn't a P-256 key.")
    return key


def signature_payload(method: str, url: str, body: Mapping[str, Any], app_id: str,
                      idempotency_key: str | None = None) -> dict[str, Any]:
    """What the authorization signature covers: the request's method, full URL, JSON body and Privy headers."""
    headers = {"privy-app-id": app_id}
    if idempotency_key is not None:
        headers["privy-idempotency-key"] = idempotency_key
    return {"version": 1, "method": method, "url": url, "body": dict(body), "headers": headers}


def sign(key: ec.EllipticCurvePrivateKey, payload: Mapping[str, Any]) -> str:
    """ECDSA P-256 with SHA-256 over the canonical JSON: the DER signature in base64."""
    return base64.b64encode(key.sign(canonical_json(payload), ec.ECDSA(hashes.SHA256()))).decode()


def verify(public_key: ec.EllipticCurvePublicKey, payload: Mapping[str, Any], signature: str) -> bool:
    """Whether `signature` is the key's signature of `payload` (for FakePrivyApi and the tests)."""
    try:
        public_key.verify(base64.b64decode(signature, validate=True), canonical_json(payload),
                          ec.ECDSA(hashes.SHA256()))
    except (InvalidSignature, ValueError, binascii.Error):
        return False
    return True


# --- what Privy says ---

@dataclass(frozen=True)
class EmbeddedWallet:
    """The user's own Privy embedded Ethereum wallet. wallet_id is None while Privy gives it no server ID."""

    wallet_id: str | None
    address: str  # lower case


@dataclass(frozen=True)
class Signer:
    signer_id: str  # a key quorum ID
    policy_ids: tuple[str, ...]  # its override policies


@dataclass(frozen=True)
class WalletInfo:
    wallet_id: str
    address: str  # lower case
    owner_id: str | None  # the key quorum that owns it (the user's own, for an embedded wallet)
    signers: tuple[Signer, ...]

    def signer(self, signer_id: str) -> Signer | None:
        return next((s for s in self.signers if s.signer_id == signer_id), None)


@dataclass(frozen=True)
class PolicyInfo:
    policy_id: str
    name: str
    owner_id: str | None
    chain_type: str
    rules: list[dict[str, Any]]  # as Privy sends them (policy.py reads and checks them)


@dataclass(frozen=True)
class Sent:
    """Privy signed and sent the transaction: its hash on Base (the receipt says whether it worked)."""

    tx_hash: str  # lower case
    transaction_id: str | None
    reference_id: str | None


class Privy:
    """Privy's server API for one app. `auth_key` (PRIVY_AUTH_KEY's text) is needed only to send; it is read when
    first used, so a bad one fails that request, never the server's start. `client` is for tests (an
    httpx.MockTransport over a FakePrivyApi)."""

    def __init__(self, app_id: str, app_secret: str, auth_key: str = "", client: httpx.Client | None = None,
                 sleep: Callable[[float], None] = time.sleep) -> None:
        self._client = client or httpx.Client(base_url=API, timeout=TIMEOUT)
        self._app_id = app_id
        basic = base64.b64encode(f"{app_id}:{app_secret}".encode()).decode()
        self._headers = {"Authorization": f"Basic {basic}", "privy-app-id": app_id}
        self._auth_key = auth_key
        self._key: ec.EllipticCurvePrivateKey | None = None
        self._sleep = sleep

    def __repr__(self) -> str:
        return "Privy()"

    # --- Osprey's key ---

    def key_problem(self) -> str | None:
        """Why Osprey's key can't sign (a plain sentence), or None when it can."""
        try:
            self._signing_key()
        except PrivyError as e:
            return e.message
        return None

    def _signing_key(self) -> ec.EllipticCurvePrivateKey:
        if self._key is None:
            if not self._auth_key:
                raise PrivyError("bad_key", "Osprey's Privy key (PRIVY_AUTH_KEY) isn't set on the server.")
            self._key = load_key(self._auth_key)
        return self._key

    # --- reads ---

    def embedded_wallet(self, did: str) -> EmbeddedWallet | None:
        """The user's first Privy embedded Ethereum wallet (wallet_index 0), from Privy's server, or None when the
        user or the wallet isn't there."""
        if not _DID.match(did):
            raise PrivyError("rejected", "The Privy DID on the server isn't one Privy makes.")
        try:
            user = self._json("GET", f"/v1/users/{quote(did, safe=':')}", "user")
        except PrivyError as e:
            if e.code == "not_found":
                return None
            raise
        accounts = user.get("linked_accounts")
        if not isinstance(accounts, list):
            raise PrivyError("bad_answer", UNREADABLE)
        mine = [a for a in accounts if isinstance(a, dict) and a.get("type") == "wallet"
                and a.get("chain_type") == "ethereum" and a.get("connector_type") == "embedded"
                and a.get("wallet_client_type") == "privy"]
        first = [a for a in mine if a.get("wallet_index") == 0]
        if len(first) != 1:
            return None
        wallet_id = first[0].get("id")
        if wallet_id is not None and not (isinstance(wallet_id, str) and _ID.match(wallet_id)):
            raise PrivyError("bad_answer", UNREADABLE)
        return EmbeddedWallet(wallet_id, _address(first[0].get("address")))

    def wallet(self, wallet_id: str) -> WalletInfo:
        """GET /v1/wallets/{id}: its address, owner and additional signers with their override policies."""
        body = self._json("GET", f"/v1/wallets/{_id(wallet_id)}", "wallet")
        signers = body.get("additional_signers")
        owner = body.get("owner_id")
        if (body.get("id") != wallet_id or not isinstance(signers, list)
                or not (owner is None or isinstance(owner, str))):
            raise PrivyError("bad_answer", UNREADABLE)
        out = []
        for s in signers:
            policies = s.get("override_policy_ids") if isinstance(s, dict) else None
            policies = [] if policies is None else policies
            if (not isinstance(s, dict) or not isinstance(s.get("signer_id"), str) or not isinstance(policies, list)
                    or not all(isinstance(p, str) for p in policies)):
                raise PrivyError("bad_answer", UNREADABLE)
            out.append(Signer(s["signer_id"], tuple(policies)))
        return WalletInfo(wallet_id, _address(body.get("address")), owner, tuple(out))

    def policy(self, policy_id: str) -> PolicyInfo:
        """GET /v1/policies/{id}: its owner and rules."""
        body = self._json("GET", f"/v1/policies/{_id(policy_id)}", "policy")
        rules, owner, name = body.get("rules"), body.get("owner_id"), body.get("name")
        if (body.get("id") != policy_id or not isinstance(rules, list) or not all(isinstance(r, dict) for r in rules)
                or not (owner is None or isinstance(owner, str)) or not isinstance(name, str)):
            raise PrivyError("bad_answer", UNREADABLE)
        return PolicyInfo(policy_id, name, owner, str(body.get("chain_type", "")), rules)

    # --- the policy's setup (app secret only; policy.py) ---

    def create_aggregation(self, body: Mapping[str, Any]) -> str:
        """POST /v1/aggregations: a 24-hour sum the policy's rules refer to. Returns its ID."""
        return _created(self._json("POST", "/v1/aggregations", "aggregation", body))

    def create_policy(self, body: Mapping[str, Any]) -> str:
        """POST /v1/policies. Returns its ID."""
        return _created(self._json("POST", "/v1/policies", "policy", body))

    # --- the one write that moves money ---

    def send_transaction(self, wallet_id: str, tx: cd.Tx, *, key: str, nonce: int | None = None) -> Sent:
        """Asks Privy to sign `tx` with Osprey's key (within the policy) and send it on Base. `key` is the
        idempotency key and reference_id ('<swap>:<leg>:<step>:<attempt>'); `nonce` pins the transaction's nonce.
        Only the transactions calldata.py builds or checks may be passed here. A timeout, a cut connection or a 5xx
        is tried again (up to SEND_TRIES in all) with the identical request; a refusal is never tried again."""
        if tx.value != 0:
            raise PrivyError("rejected", "Osprey never sends ETH with a swap.")
        if not _KEY.match(key) or (nonce is not None and not 0 <= nonce <= MAX_SAFE_INT):
            raise PrivyError("rejected", "Osprey built a request it won't send.")
        transaction: dict[str, Any] = {"to": cd.checksum(tx.to), "data": tx.data_hex, "value": 0, "chain_id": CHAIN_ID}
        if nonce is not None:
            transaction["nonce"] = nonce
        body = {"method": "eth_sendTransaction", "caip2": CAIP2, "chain_type": "ethereum",
                "params": {"transaction": transaction}, "reference_id": key}
        path = f"/v1/wallets/{_id(wallet_id)}/rpc"
        payload = signature_payload("POST", API + path, body, self._app_id, key)
        headers = {**self._headers, "privy-idempotency-key": key,
                   "privy-authorization-signature": sign(self._signing_key(), payload),
                   "Content-Type": "application/json"}
        content = canonical_json(body)  # exactly what was signed
        last: PrivyError | None = None
        maybe = False
        for attempt in range(SEND_TRIES):
            if attempt:
                self._sleep(RETRY_WAIT * attempt)
            try:
                answer = self._call("POST", path, "rpc", headers, content)
                return _sent(answer)
            except PrivyError as e:
                last, again = e, e.code in ("timeout", "unavailable")
                if maybe and not again:  # an earlier try may have gone through: a refusal now proves nothing
                    log.warning("Privy answered %s after a try that may have been sent; the chain decides", e.code)
                    raise PrivyError("timeout", UNCLEAR) from None
                maybe = maybe or e.maybe_sent
                if not again:
                    raise
        assert last is not None
        if maybe and not last.maybe_sent:  # an earlier try may have gone through
            raise PrivyError("timeout", UNCLEAR)
        raise last

    # --- plumbing ---

    def _json(self, method: str, path: str, what: str, body: Mapping[str, Any] | None = None) -> dict[str, Any]:
        headers = dict(self._headers)
        content = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            content = canonical_json(body)
        answer = self._call(method, path, what, headers, content)
        if not isinstance(answer, dict):
            raise PrivyError("bad_answer", UNREADABLE)
        return answer

    def _call(self, method: str, path: str, what: str, headers: Mapping[str, str], content: bytes | None) -> Any:
        """One request. `what` names it in the log (never the path: it holds IDs)."""
        try:
            r = self._client.request(method, path, headers=headers, content=content)
        except httpx.ConnectTimeout:
            log.warning("privy %s: connect timeout", what)
            raise PrivyError("unavailable", "Privy can't be reached right now.") from None
        except httpx.TimeoutException:
            log.warning("privy %s: timeout", what)
            raise PrivyError("timeout", "Privy didn't answer in time.") from None
        except httpx.ConnectError:
            log.warning("privy %s: can't connect", what)
            raise PrivyError("unavailable", "Privy can't be reached right now.") from None
        except httpx.HTTPError as e:  # the request may have arrived (a cut connection)
            log.warning("privy %s: %s", what, type(e).__name__)
            raise PrivyError("timeout", "Privy's answer was cut off.") from None
        if 200 <= r.status_code < 300:
            try:
                return r.json()
            except ValueError:
                log.warning("privy %s: unreadable answer", what)
                raise PrivyError("timeout" if what == "rpc" else "bad_answer", UNREADABLE) from None
        code = _error_code(r)
        log.warning("privy %s: HTTP %s %s", what, r.status_code, code or "")
        raise _status_error(r.status_code, code, what)


def _id(value: str) -> str:
    if not _ID.match(value):
        raise PrivyError("rejected", "A Privy ID on the server isn't one Privy makes.")
    return value


def _address(value: Any) -> str:
    try:
        return cd.address(value if isinstance(value, str) else "")
    except cd.Refused:
        raise PrivyError("bad_answer", UNREADABLE) from None


def _created(body: dict[str, Any]) -> str:
    new_id = body.get("id")
    if not isinstance(new_id, str) or not _ID.match(new_id):
        raise PrivyError("bad_answer", UNREADABLE)
    return new_id


def _sent(answer: Any) -> Sent:
    data = answer.get("data") if isinstance(answer, dict) else None
    tx_hash = data.get("hash") if isinstance(data, dict) else None
    if not isinstance(tx_hash, str) or not _HASH.match(tx_hash):  # it may have been sent: the chain decides
        raise PrivyError("timeout", UNREADABLE)
    assert isinstance(data, dict)
    tid, ref = data.get("transaction_id"), data.get("reference_id")
    return Sent(tx_hash.lower(), tid if isinstance(tid, str) else None, ref if isinstance(ref, str) else None)


def _error_code(r: httpx.Response) -> str | None:
    """Privy's error code (a short enum like 'policy_violation'), never its message."""
    try:
        body = r.json()
    except ValueError:
        return None
    code = body.get("code") if isinstance(body, dict) else None
    return code if isinstance(code, str) and re.fullmatch(r"[a-z0-9_]{1,64}", code) else None


def _status_error(status: int, code: str | None, what: str) -> PrivyError:
    if code == POLICY_VIOLATION:
        return PrivyError("policy_denied", "Privy's policy for Osprey's key refused it, so nothing was sent.")
    if status == 429:
        return PrivyError("unavailable", "Privy is busy right now (rate limit).")
    if status >= 500:  # Privy may have sent it before failing
        return PrivyError("timeout" if what == "rpc" else "unavailable", "Privy had a problem on its side.")
    if status == 404:
        return PrivyError("rejected" if what == "rpc" else "not_found", "Privy doesn't know it.")
    if status in (401, 403):
        return PrivyError("rejected", "Privy refused Osprey's request (the app secret, or Osprey's key on the wallet).")
    return PrivyError("rejected", "Privy refused the request, so nothing was sent.")


def from_settings(s: Settings | None = None, client: httpx.Client | None = None) -> Privy:
    """Osprey's Privy client from the server's settings (PRIVY_APP_ID, PRIVY_APP_SECRET and PRIVY_AUTH_KEY)."""
    s = s or get_settings()
    return Privy(s.privy_app_id, s.privy_app_secret, s.privy_auth_key, client)


def without_key(s: Settings | None = None, client: httpx.Client | None = None) -> Privy:
    """The same with the app secret only: it can read and make the policy, never sign (policy.py)."""
    s = s or get_settings()
    return Privy(s.privy_app_id, s.privy_app_secret, "", client)
