"""Engine, sessions, Base and column types. Sync SQLAlchemy 2; SQLite in tests, PostgreSQL in deployment."""

import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import BigInteger, Dialect, Engine, Numeric, String, create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.types import DateTime, TypeDecorator


def new_id() -> str:
    return str(uuid.uuid4())


class Base(DeclarativeBase):
    pass


class UtcDateTime(TypeDecorator[datetime]):
    """Stored as naive UTC, always returned timezone-aware (UTC)."""

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("naive datetime; use UTC-aware times")
        return value.astimezone(UTC).replace(tzinfo=None)

    def process_result_value(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        return None if value is None else value.replace(tzinfo=UTC)


class DecimalStr(TypeDecorator[Decimal]):
    """An exact Decimal (prices), stored as text."""

    impl = String(40)
    cache_ok = True

    def process_bind_param(self, value: Decimal | None, dialect: Dialect) -> str | None:
        return None if value is None else str(value)

    def process_result_value(self, value: str | None, dialect: Dialect) -> Decimal | None:
        return None if value is None else Decimal(value)


class Qty(TypeDecorator[int]):
    """Coin quantity in units of 1e-12 (qty_e12). Numeric(38) on PostgreSQL, so big holdings never overflow."""

    impl = BigInteger().with_variant(Numeric(38, 0), "postgresql")
    cache_ok = True

    def process_bind_param(self, value: int | None, dialect: Dialect) -> Any:
        return value

    def process_result_value(self, value: Any, dialect: Dialect) -> int | None:
        return None if value is None else int(value)


_engine: Engine | None = None
_sessions: sessionmaker[Session] | None = None


def configure(url: str) -> Engine:
    """Connects and creates every table (no migrations in the alpha)."""
    global _engine, _sessions
    if _engine is not None:
        _engine.dispose()
    args = {"check_same_thread": False} if url.startswith("sqlite") else {}
    _engine = create_engine(url, connect_args=args)
    _sessions = sessionmaker(_engine, expire_on_commit=False)
    from . import models  # noqa: F401  (registers the tables)

    Base.metadata.create_all(_engine)
    return _engine


def get_engine() -> Engine:
    if _engine is None:
        raise RuntimeError("db.configure() was not called")
    return _engine


def new_session() -> Session:
    if _sessions is None:
        raise RuntimeError("db.configure() was not called")
    return _sessions()


@contextmanager
def session_scope() -> Iterator[Session]:
    """A session that commits on success and rolls back on error."""
    s = new_session()
    try:
        yield s
        s.commit()
    except Exception:
        s.rollback()
        raise
    finally:
        s.close()


def get_db() -> Iterator[Session]:
    """FastAPI dependency. Routes commit their own changes (submit() commits for trades)."""
    s = new_session()
    try:
        yield s
    finally:
        s.close()
