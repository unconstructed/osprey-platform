"""The ledger is append-only: no update or delete code path."""

import re
from pathlib import Path

import pytest
from conftest import Env
from fastapi.testclient import TestClient
from sqlalchemy import select

from osprey_api.ledger import AppendOnlyError
from osprey_api.models import LedgerEntry

SRC = Path(__file__).resolve().parents[1] / "src" / "osprey_api"


def test_ledger_rows_cannot_be_changed_or_deleted(env: Env, user: TestClient) -> None:
    user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 10})
    with env.session() as s:
        e = s.scalars(select(LedgerEntry)).one()
        e.title = "changed"
        with pytest.raises(AppendOnlyError):
            s.flush()
        s.rollback()
        s.delete(s.scalars(select(LedgerEntry)).one())
        with pytest.raises(AppendOnlyError):
            s.flush()


def test_no_code_updates_or_deletes_the_ledger() -> None:
    bad = re.compile(r"(update|delete)\(\s*LedgerEntry|LedgerEntry\.__table__\.(update|delete)")
    for path in SRC.rglob("*.py"):
        assert not bad.search(path.read_text()), path
