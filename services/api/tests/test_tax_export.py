import csv
import io

from conftest import Env
from fastapi.testclient import TestClient


def test_fifo_cost_basis_and_gain(env: Env, user: TestClient) -> None:
    user.post("/api/trades", json={"coin": "ETH", "side": "buy", "usd": 1000})  # 0.4985 ETH, cost 1000
    env.set_price("ETH", 4000)
    user.post("/api/trades", json={"coin": "ETH", "side": "buy", "usd": 1000})  # 0.24925 ETH, cost 1000
    env.set_price("ETH", 5000)
    user.post("/api/trades", json={"coin": "ETH", "side": "sell", "usd": 2500})  # 0.5 ETH: lot 1 + part of lot 2
    r = user.get("/api/tax-export.csv")
    assert r.headers["content-type"].startswith("text/csv")
    first, *lines = r.text.splitlines()
    assert "Pretend money" in first
    rows = list(csv.DictReader(io.StringIO("\n".join(lines))))
    assert [x["side"] for x in rows] == ["buy", "buy", "sell"]
    sell = rows[2]
    # basis: 1000 + 1000 * 0.0015 / 0.24925 = 1006.02; proceeds 2500 - 7.50 fee
    assert sell["cost_basis_usd"] == "1006.02" and sell["gain_usd"] == "1486.48"
    assert sell["quantity"] == "0.500000000000" and sell["source"] == "manual"
