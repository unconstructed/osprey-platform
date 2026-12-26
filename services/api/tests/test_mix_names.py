"""Naming your own mixes, crypto and stock (mixnames.py): given at the start, changed later, and used wherever the mix
shows: its page, Home, Activity, approvals and the inbox."""

from typing import Any

from conftest import Env, engine_round
from fastapi.testclient import TestClient
from test_stock_mixes import (  # noqa: F401
    OWN_SETTINGS,
    _market,
    add_test,
    at,
    error,
    key_of,
    old_mixes,
    run_of,
    started,
    waiting,
)
from test_strategy_money import edit, next_top_up, ok, subscribe

from osprey_api import mixnames
from osprey_api.models import MixName


def titles(user: TestClient) -> list[str]:
    return [e["title"] for e in ok(user.get("/api/activity", params={"limit": 20}))]


def own(user: TestClient, **body: Any) -> dict[str, Any]:
    return subscribe(user, **({"strategy": "own-mix", "settings": {"btcPct": 50, "ethPct": 0}} | body))


def test_a_name_is_one_line_of_at_most_40_characters() -> None:
    assert mixnames.clean("  Rainy \n day  ") == "Rainy day"
    assert mixnames.clean("x" * 39 + " yz") == "x" * 39
    assert mixnames.clean("   ") is None and mixnames.clean("") is None and mixnames.clean(None) is None


def test_your_own_crypto_mix_has_your_name_everywhere(env: Env, user: TestClient) -> None:
    sub, other = own(user, name=" Rainy  day "), own(user)
    assert (sub["name"], sub["sleeve"]["name"], other["name"]) == ("Rainy day", "Rainy day", "Your own mix")
    sleeves = {s["subscriptionId"]: s["name"] for s in ok(user.get("/api/account"))["sleeves"]}
    assert sleeves == {sub["id"]: "Rainy day", other["id"]: "Your own mix"}
    assert titles(user)[:2] == ["Started Your own mix", "Started Rainy day"]

    path = f"/api/subscriptions/{sub['id']}"
    ok(user.patch(path, json={"autoTopUp": {"usd": 50, "every": "week"}}))
    assert titles(user)[0] == "Changed Rainy day"
    next_top_up(env)
    assert "Topped up Rainy day" in titles(user)

    out = ok(user.patch(path, json={"name": "Long haul", "lossLimitPct": 12}))
    assert out["name"] == "Long haul"
    entry = ok(user.get("/api/activity"))[0]
    assert (entry["title"], entry["detail"]) == ("Changed Long haul", "Renamed from Rainy day; loss limit 12%.")
    count = len(titles(user))
    ok(user.patch(path, json={"name": "Long haul"}))  # the same name: nothing to say
    assert len(titles(user)) == count
    assert ok(user.patch(path, json={"mode": "approve"}))["name"] == "Long haul"  # not sent: unchanged
    assert ok(user.patch(path, json={"name": " "}))["name"] == "Your own mix"
    ok(user.patch(path, json={"name": "Long haul"}))
    ok(user.delete(path))
    assert titles(user)[0] == "Stopped Long haul"


def test_an_approval_says_which_mix_asks(env: Env, user: TestClient) -> None:
    sub = own(user, name="Rainy day", mode="approve")
    edit(env, sub["id"], targets={"BTC": 0.5})
    ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"allocationUsd": 1500}))
    asked = ok(user.get("/api/approvals", params={"status": "pending"}))
    assert [a["sourceName"] for a in asked] == ["Rainy day"]
    ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"name": "Long haul"}))  # the one waiting too
    assert ok(user.get("/api/approvals", params={"status": "pending"}))[0]["sourceName"] == "Long haul"
    ok(user.post(f"/api/approvals/{asked[0]['id']}/skip"))
    ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"name": "Later"}))
    assert ok(user.get("/api/approvals"))[0]["sourceName"] == "Long haul"  # history stays


def test_only_your_own_mixes_can_be_named(env: Env, user: TestClient) -> None:
    sub = subscribe(user, strategy="dip-buy-btc", name="Mine")
    assert sub["name"] == "BTC dip buyer"  # ours keep their names
    no = ("bad_change", "Only your own mixes can be named.")
    assert error(user.patch(f"/api/subscriptions/{sub['id']}", json={"name": "Mine"})) == no
    run = started(user, name="Mine")
    assert run["name"] != "Mine"
    assert error(user.patch(f"/api/stocks/subscriptions/{run['id']}", json={"name": "Mine"})) == no
    with env.session() as s:
        assert s.query(MixName).count() == 0


def test_your_own_stock_mix_has_your_name_everywhere(env: Env, user: TestClient) -> None:
    test_id = add_test(env, key_of(user), OWN_SETTINGS, status="done")
    run = started(user, "own-stocks", settings=OWN_SETTINGS, testId=test_id, name="Retirement")
    assert run["name"] == "Retirement" and run["own"] is True
    assert titles(user)[0] == "Started Retirement"
    at(env, 30, 10, month=11)
    engine_round(env)
    assert waiting(user)[0]["mixName"] == "Retirement"

    path = f"/api/stocks/subscriptions/{run['id']}"
    assert ok(user.patch(path, json={"name": "Retire early"}))["name"] == "Retire early"
    assert waiting(user)[0]["mixName"] == "Retire early"  # the one waiting too
    entry = ok(user.get("/api/activity"))[0]
    assert (entry["title"], entry["detail"]) == ("Changed Retire early", "Renamed from Retirement.")
    assert ok(user.patch(path, json={"name": ""}))["name"] == "Your own stock mix"
    ok(user.patch(path, json={"name": "Retire early"}))
    ok(user.delete(path))
    assert run_of(user, run["id"])["name"] == "Retire early"  # a stopped one keeps it
