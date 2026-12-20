"""A strategy's version: a short hash of its decision code and default settings. The expected band is made per
version, and a new version starts the live vs backtest check again."""

from __future__ import annotations

import hashlib
import inspect
import json

from osprey_strategies import StrategyEntry, base


def strategy_version(entry: StrategyEntry) -> str:
    """12 hex digits from decide()'s module, the shared helpers it calls, and the default settings."""
    module = inspect.getmodule(entry.decide)
    code = inspect.getsource(module) if module is not None else entry.decide.__qualname__
    defaults = {s.key: s.default for s in entry.spec.settings}
    payload = json.dumps([entry.spec.slug, code, inspect.getsource(base), defaults], sort_keys=True)
    return hashlib.sha256(payload.encode()).hexdigest()[:12]
