from types import SimpleNamespace

import pytest
from conftest import ADMIN_TOKEN, ENGINE_TOKEN, Env
from starlette.requests import Request

from osprey_api import auth
from osprey_api.config import get_settings, set_settings
from osprey_api.errors import ApiError


def test_privy_token_identifies_a_privy_user(env: Env) -> None:
    me = env.privy_client("did:privy:abc").get("/api/me").json()
    assert me["userKey"] == "privy:did:privy:abc" and me["kind"] == "privy"


def test_logins_work_from_the_first_second_after_the_machine_starts(monkeypatch: pytest.MonkeyPatch) -> None:
    from conftest import APP_ID, FakePrivy

    monkeypatch.setattr(auth, "time", SimpleNamespace(monotonic=lambda: 5.0))  # seconds since it started
    privy = FakePrivy()
    assert auth.PrivyVerifier(APP_ID, privy.jwks).verify(privy.token("did:privy:abc"))["sub"] == "did:privy:abc"


@pytest.mark.parametrize("kwargs", [{"expires_in": -10}, {"aud": "another-app"}, {"iss": "evil.example"}])
def test_bad_privy_tokens_are_refused(env: Env, kwargs: dict[str, object]) -> None:
    token = env.privy.token(**kwargs)  # type: ignore[arg-type]
    r = env.client.get("/api/me", headers={"Authorization": f"Bearer {token}", "X-Device-Id": DEVICE})
    assert r.status_code == 401 and r.json()["error"]["code"] == "signed_out"  # no fallback to the device


def test_token_signed_by_another_key_is_refused(env: Env) -> None:
    from conftest import FakePrivy

    r = env.client.get("/api/me", headers={"Authorization": f"Bearer {FakePrivy().token()}"})
    assert r.status_code == 401


DEVICE = "6f1c1f0e-8d9a-4c47-9a39-2a8f6f0b5e11"


def test_device_ids(env: Env) -> None:
    assert env.device_client(DEVICE).get("/api/me").json()["userKey"] == f"device:{DEVICE}"
    assert env.client.get("/api/me", headers={"X-Device-Id": "not-a-uuid"}).status_code == 401
    assert env.client.get("/api/me").status_code == 401


def _req(token: str | None) -> Request:
    headers = [(b"authorization", f"Bearer {token}".encode())] if token else []
    return Request({"type": "http", "headers": headers})


def test_engine_admin_and_dev_tokens(env: Env) -> None:
    auth.require_engine(_req(ENGINE_TOKEN))
    auth.require_admin(_req(ADMIN_TOKEN))
    auth.require_dev(_req(None))
    for check, token in [(auth.require_engine, ADMIN_TOKEN), (auth.require_admin, None)]:
        with pytest.raises(ApiError) as e:
            check(_req(token))
        assert e.value.status == 401
    s = get_settings()
    set_settings(type(s)(**{**s.__dict__, "engine_token": "", "dev_tools": False}))
    for check in (auth.require_engine, auth.require_dev):
        with pytest.raises(ApiError) as e:
            check(_req(ENGINE_TOKEN))
        assert e.value.status == 403
