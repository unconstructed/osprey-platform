"""engine-stocks (`STRATEGY=stock-mix`): decides every running stock mix and stock rule once a session, and runs
Test it first.

One bare Nautilus LiveNode (no data or execution client: the API owns the books, the window and the orders) runs a
`StockHost` strategy with a 5-second timer. Each tick it takes the newest work list from the outbox
(GET /internal/strategies/stock-mix/work) and a `StockDesk` decides once for each (run, rev):
- a stock mix (no `kind`, or "mix": its settings, state, asOf and its book at the last close) with
  `stock_mix.decide()` on the S&P 500's closes up to asOf;
- a stock rule (kind "rule": its rule, state, facts and asOf) with `stock_rules.decide()` on the daily closes of its
  symbols up to asOf.
Every decision goes back to the API (POST /internal/decisions); a state-only one (targets None, or no actions) marks
the run done for the session.

A `StockWorker` thread does all the slow work, so the timer never waits on the network:
- it fetches SPY's daily closes, and each rule symbol's, for each new asOf (GET /internal/stocks/daily; the API holds
  the broker key);
- every 5 seconds it claims a Test it first (a mix's or a rule's), fetches its daily bars, runs it in a
  BacktestEngine (stocktest.py; rc9 can't run one inside a LiveNode callback) and posts the result or the reason it
  couldn't run. One at a time.

Nothing about a customer is kept here between ticks: settings, state and books live in the API's database."""

from __future__ import annotations

import logging
import os
import threading
from collections.abc import Callable, Mapping, Sequence
from datetime import UTC, date, datetime, timedelta
from typing import Any, Protocol

import httpx
from nautilus_trader.common import Environment, LoggerConfig, LogLevel
from nautilus_trader.config import StrategyConfig
from nautilus_trader.live import LiveNode
from nautilus_trader.model import TraderId
from nautilus_trader.trading import Strategy
from osprey_strategies import stock_mix, stock_rules

from . import stocktest
from .api import Outbox, iso

ENGINE_SLUG = "stock-mix"  # the API's work list for the stock mixes (and STRATEGY for this engine)
TICK_S = 5  # how often the host looks at the work list
RETRY = timedelta(minutes=15)  # a (run, rev) still listed this long after its decision is decided again
SPY_SESSIONS = stocktest.SPY_SESSIONS
MIN_SPY = stocktest.WARM_UP  # fewer S&P 500 closes than this and the run waits (protection would read as off)
CLAIM_EVERY_S = 5.0
SPY_RETRY_S = 60.0  # after the API couldn't give SPY's closes
KEEP_AS_OF = 3  # SPY closes kept for this many sessions
ANSWER_FOR = timedelta(minutes=10)  # a test's answer is retried this long, then dropped (the API gives up too)
DAILY_TIMEOUT_S = 120.0  # a test's bars can take the API a while (up to 40 symbols, about 11 years)
DAILY_MAX_SYMBOLS = 40  # symbols in one GET /internal/stocks/daily (the API's limit)
RULE_SESSIONS = stock_rules.SESSIONS  # the closes a rule's look gets
COULDNT_RUN = "The test couldn't run. Try again."
log = logging.getLogger(__name__)


def _utcnow() -> datetime:
    return datetime.now(UTC)


# ------------------------------------------------------------------------------------------- deciding


RuleCloses = Callable[[Sequence[str], str], Mapping[str, Sequence[tuple[str, float]]] | None]


class StockDesk:
    """Decides each (run, rev) once. The rev names the settings (or rule), state, book (or facts) and session a
    decision is made from; the API keeps the decision's state and leaves the run off the list for the rest of the
    session. A run still listed with the same rev 15 minutes on (the API never got its decision) is decided again:
    same inputs, same decision."""

    def __init__(self) -> None:
        self.done: dict[str, tuple[str, datetime]] = {}  # run -> (rev, when decided)
        self.refused: dict[str, str] = {}  # run -> rev decide() failed on, logged once

    def decide(
        self,
        jobs: Sequence[Mapping[str, Any]],
        closes: Callable[[str], Sequence[float] | None],
        created: datetime,
        rule_closes: RuleCloses | None = None,
    ) -> list[dict[str, Any]]:
        """Decisions to post: one per run due. `closes(asOf)` gives SPY's closes up to asOf, and
        `rule_closes(symbols, asOf)` each symbol's [(day, close)] up to asOf ([] when the API has none), or None while
        the worker fetches them (the run waits for a later tick). Without `rule_closes`, rule jobs wait."""
        out: list[dict[str, Any]] = []
        live = set()
        for job in jobs:
            run_id, rev = str(job["id"]), str(job["rev"])
            live.add(run_id)
            last = self.done.get(run_id)
            if last is not None and last[0] == rev and created - last[1] < RETRY:
                continue
            rule = job.get("kind", "mix") == "rule"
            what = "Stock rule" if rule else "Stock mix"
            try:
                decision = self._rule(job, rule_closes) if rule else self._mix(job, closes)
            except Exception as exc:  # one run's failure never stops the others; tried again with a new rev
                self.done[run_id] = (rev, created)
                if self.refused.get(run_id) != rev:
                    self.refused[run_id] = rev
                    if isinstance(exc, ValueError):  # settings today's code refuses
                        log.warning("%s %s: %s", what, run_id, exc)
                    else:
                        log.exception("%s %s could not be decided", what, run_id)
                continue
            if decision is None:  # the closes aren't here yet
                continue
            self.done[run_id] = (rev, created)
            out.append({"subscriptionId": run_id, "rev": rev, **decision, "at": iso(created)})
        for gone in [r for r in (*self.done, *self.refused) if r not in live]:
            self.done.pop(gone, None)
            self.refused.pop(gone, None)
        return out

    @staticmethod
    def _mix(job: Mapping[str, Any], closes: Callable[[str], Sequence[float] | None]) -> dict[str, Any] | None:
        spy = closes(str(job["asOf"]))
        if spy is None:
            return None
        book = job["book"]
        decision = stock_mix.decide(spy, job["settings"], job["state"], book["weights"], float(book["value"]),
                                    date.fromisoformat(str(job["asOf"])))
        return {"state": decision.state, "targets": decision.targets, "reason": decision.reason}  # targets None: a
        # state-only decision

    @staticmethod
    def _rule(job: Mapping[str, Any], rule_closes: RuleCloses | None) -> dict[str, Any] | None:
        if rule_closes is None:
            return None
        rule, as_of = job["rule"], str(job["asOf"])
        symbols = [str(s) for s in rule["symbols"]]
        got = rule_closes(symbols, as_of)
        if got is None:
            return None
        decision = stock_rules.decide(rule, got, job["state"], job["facts"], as_of)
        return {"state": decision.state, "targets": None, "reason": None,  # no actions: a state-only decision
                "actions": [a.to_json() for a in decision.actions]}


class Sink(Protocol):
    def work(self) -> tuple[int, list[dict[str, Any]]]: ...
    def add_decisions(self, decisions: list[dict[str, Any]]) -> None: ...


class Closes(Protocol):
    def closes(self, as_of: str) -> Sequence[float] | None: ...
    def rule_closes(self, symbols: Sequence[str], as_of: str) -> Mapping[str, Sequence[tuple[str, float]]] | None: ...


class StockHost(Strategy):
    """The engine's one Nautilus strategy: every 5 seconds, the desk decides for the work list. No network here."""

    def __new__(cls, *_args: Any, **_kwargs: Any) -> StockHost:
        return super().__new__(cls, StrategyConfig())  # type: ignore[call-arg]  # the native class takes a config

    def __init__(self, sink: Sink, worker: Closes, desk: StockDesk | None = None, tick_s: float = TICK_S) -> None:
        super().__init__(StrategyConfig())
        self.sink = sink
        self.worker = worker
        self.desk = desk or StockDesk()
        self.tick_s = tick_s
        self.ticks = 0

    def on_start(self) -> None:
        self.clock.set_timer("stock-desk", timedelta(seconds=self.tick_s), callback=self._on_timer)

    def _on_timer(self, event: Any) -> None:
        self.ticks += 1
        try:
            self.serve(datetime.fromtimestamp(event.ts_event / 1e9, UTC))
        except Exception:  # keep the node running; the next tick tries again
            log.exception("Deciding the stock mixes and rules failed")

    def serve(self, now: datetime) -> int:
        """Decide for the newest work list and hand the decisions to the outbox. Memory only: no network."""
        _, jobs = self.sink.work()
        decisions = self.desk.decide(jobs, self.worker.closes, now, self.worker.rule_closes)
        if decisions:
            log.info("Decided for %d stock mix or rule run(s)", len(decisions))
            self.sink.add_decisions(decisions)
        return len(decisions)


# ------------------------------------------------------------------------------------------- the worker thread


class StockWorker:
    """SPY's closes and the rules' closes for the desk, and Test it first. All its HTTP calls happen in its own
    thread."""

    def __init__(
        self,
        api_url: str,
        token: str,
        client: httpx.Client | None = None,
        now: Callable[[], datetime] = _utcnow,
        run_test: Callable[..., dict[str, Any]] = stocktest.run_test,
        run_rule_test: Callable[..., dict[str, Any]] = stocktest.run_rule_test,
    ) -> None:
        self.base = api_url.rstrip("/")
        self.client = client or httpx.Client(timeout=15.0)
        if token:
            self.client.headers.update({"Authorization": f"Bearer {token}"})
        self.now = now
        self.run_test = run_test
        self.run_rule_test = run_rule_test
        self.lock = threading.Lock()
        self.spy: dict[str, list[float]] = {}  # asOf -> SPY's closes up to it, oldest first
        self.wanted: set[str] = set()
        self.next_spy: datetime | None = None
        self.rules: dict[str, dict[str, list[tuple[str, float]]]] = {}  # asOf -> {SYM: [(day, close)]}, oldest first
        self.rule_wanted: set[tuple[str, str]] = set()  # (asOf, symbol)
        self.next_rules: datetime | None = None
        self.next_claim: datetime | None = None
        self.answer: tuple[str, dict[str, Any], datetime] | None = None  # (test id, body, since) not yet taken
        self.tests = 0  # tests run

    def closes(self, as_of: str) -> list[float] | None:
        """SPY's closes up to `as_of`, or None (then asked for: fetched on the worker's next pass)."""
        with self.lock:
            got = self.spy.get(as_of)
            if got is None:
                self.wanted.add(as_of)
            return got

    def rule_closes(self, symbols: Sequence[str], as_of: str) -> dict[str, list[tuple[str, float]]] | None:
        """Each symbol's [(day, close)] up to `as_of` ([] when the API has none), or None while any is missing (then
        asked for: fetched on the worker's next pass)."""
        with self.lock:
            got = self.rules.get(as_of, {})
            missing = [s for s in symbols if s not in got]
            if missing:
                self.rule_wanted.update((as_of, s) for s in missing)
                return None
            return {s: got[s] for s in symbols}

    def step(self) -> None:
        """One pass: the closes the desk waits for first, then a test when one is due."""
        self.fetch_spy()
        self.fetch_rule_closes()
        self.test()

    def run(self, stop: threading.Event, interval_s: float = 1.0) -> None:
        while not stop.wait(interval_s):
            try:
                self.step()
            except Exception:  # never let the worker thread die
                log.exception("Stock worker failed")

    # ---------------------------------------------------------------------- SPY

    def fetch_spy(self) -> None:
        now = self.now()
        with self.lock:
            wanted = sorted(self.wanted - self.spy.keys())
        if not wanted or (self.next_spy is not None and now < self.next_spy):
            return
        for as_of in wanted:
            data = self._get("/internal/stocks/daily",
                             {"symbols": stock_mix.BENCHMARK, "end": as_of, "sessions": SPY_SESSIONS})
            try:
                bars = stocktest.parse_bars(data["bars"]).get(stock_mix.BENCHMARK, []) if data else []
            except (KeyError, TypeError, ValueError, IndexError):
                bars = []
            if len(bars) < MIN_SPY:
                log.warning("Only %d S&P 500 closes up to %s; the stock mixes wait and it's asked again", len(bars),
                            as_of)
                self.next_spy = now + timedelta(seconds=SPY_RETRY_S)
                return
            with self.lock:
                self.spy[as_of] = [b.close for b in bars]
                self.wanted.discard(as_of)
                for old in sorted(self.spy)[:-KEEP_AS_OF]:
                    del self.spy[old]
            log.info("S&P 500 closes up to %s: %d sessions", bars[-1].day, len(bars))
        self.next_spy = None

    # ---------------------------------------------------------------------- the rules' symbols

    def fetch_rule_closes(self) -> None:
        """The closes the desk asked for, DAILY_MAX_SYMBOLS symbols a request. A symbol the API has no bars for (or
        can't have: not a symbol) is kept as [] (decide() skips it), so it isn't asked again for that asOf. After a
        failed request the rest wait a minute."""
        now = self.now()
        with self.lock:
            for as_of, sym in [w for w in self.rule_wanted if not stock_rules.SYMBOL.fullmatch(w[1])]:
                self.rules.setdefault(as_of, {})[sym] = []
            wanted = sorted((a, s) for a, s in self.rule_wanted if s not in self.rules.get(a, {}))
            self.rule_wanted = set(wanted)
        if not wanted or (self.next_rules is not None and now < self.next_rules):
            return
        by_as_of: dict[str, list[str]] = {}
        for as_of, sym in wanted:
            by_as_of.setdefault(as_of, []).append(sym)
        for as_of, symbols in sorted(by_as_of.items()):
            for i in range(0, len(symbols), DAILY_MAX_SYMBOLS):
                batch = symbols[i:i + DAILY_MAX_SYMBOLS]
                data = self._get("/internal/stocks/daily",
                                 {"symbols": ",".join(batch), "end": as_of, "sessions": RULE_SESSIONS},
                                 timeout=DAILY_TIMEOUT_S)
                try:
                    bars = stocktest.parse_bars(data["bars"]) if data is not None else None
                except (KeyError, TypeError, ValueError, IndexError, AttributeError):
                    bars = None
                if bars is None:
                    log.warning("The closes of %d rule symbol(s) up to %s didn't come; asked again in a minute",
                                len(batch), as_of)
                    self.next_rules = now + timedelta(seconds=SPY_RETRY_S)
                    return
                days: dict[date, str] = {}  # one string per day, shared by every symbol
                with self.lock:
                    kept = self.rules.setdefault(as_of, {})
                    for sym in batch:
                        kept[sym] = [(days.setdefault(b.day, b.day.isoformat()), b.close)
                                     for b in bars.get(sym, [])][-RULE_SESSIONS:]
                        self.rule_wanted.discard((as_of, sym))
                    for old in sorted(self.rules)[:-KEEP_AS_OF]:
                        del self.rules[old]
                missing = [s for s in batch if not bars.get(s)]
                log.info("Closes up to %s for %d rule symbol(s)%s", as_of, len(batch),
                         f"; none for {', '.join(missing)}" if missing else "")
        self.next_rules = None

    # ---------------------------------------------------------------------- Test it first

    def test(self) -> None:
        now = self.now()
        if self.answer is not None:  # an answer the API hasn't taken yet comes first
            self._send_answer(now)
            return
        if self.next_claim is not None and now < self.next_claim:
            return
        self.next_claim = now + timedelta(seconds=CLAIM_EVERY_S)
        claimed = self._post("/internal/stocks/tests/claim", {})
        test = claimed.get("test") if isinstance(claimed, dict) else None
        if not isinstance(test, dict):
            return
        body = self._run(test)
        if body is not None:
            self.answer = (str(test["id"]), body, now)
            self._send_answer(now)

    def _run(self, test: Mapping[str, Any]) -> dict[str, Any] | None:
        """{result} or {error} for a claimed test (kind "mix", the default, with settings; or "rule", with rule), or
        None for a passing problem (the API offers it again)."""
        self.tests += 1
        try:
            rule = test.get("kind", "mix") == "rule"
            end = date.fromisoformat(str(test["end"]))
            settings: dict[str, Any]
            if rule:
                settings = stock_rules.validate(test["rule"])
                symbols = list(settings["symbols"])
            else:
                settings = stock_mix.validate_stock_settings(test["settings"])
                symbols = [h["symbol"] for h in settings["holdings"]]
                symbols += [stock_mix.TBILL] if settings["protectPct"] else []
            symbols = list(dict.fromkeys([*symbols, stock_mix.BENCHMARK]))
            data = self._get("/internal/stocks/daily",
                             {"symbols": ",".join(symbols), "end": end.isoformat(), "sessions": stocktest.SESSIONS},
                             timeout=DAILY_TIMEOUT_S)
            if data is None:
                return None
            started = datetime.now(UTC)
            run = self.run_rule_test if rule else self.run_test
            result = run(settings, stocktest.parse_bars(data["bars"]), end)
            log.info("Test %s ran in %.1f s: %s to %s, %d trades", test["id"],
                     (datetime.now(UTC) - started).total_seconds(), result["from"], result["to"], result["trades"])
            return {"result": result}
        except stocktest.TestError as exc:
            log.info("Test %s couldn't run: %s", test.get("id"), exc)
            return {"error": str(exc)}
        except Exception:
            log.exception("Test %s failed", test.get("id"))
            return {"error": COULDNT_RUN}

    def _send_answer(self, now: datetime) -> None:
        assert self.answer is not None
        test_id, body, since = self.answer
        if now - since > ANSWER_FOR:
            log.warning("Dropped the answer to test %s: the API didn't take it", test_id)
            self.answer = None
            return
        if self._post(f"/internal/stocks/tests/{test_id}", body, answer=True) is not None:
            self.answer = None

    # ---------------------------------------------------------------------- HTTP (logs name the path and status only)

    def _get(self, path: str, params: Mapping[str, Any], timeout: float | None = None) -> dict[str, Any] | None:
        try:
            response = self.client.get(self.base + path, params=dict(params),
                                       timeout=timeout if timeout is not None else httpx.USE_CLIENT_DEFAULT)
            if response.status_code == 200:
                data = response.json()
                return data if isinstance(data, dict) else None
            log.warning("GET %s answered %d", path, response.status_code)
        except (httpx.HTTPError, ValueError) as exc:
            log.warning("GET %s failed: %s", path, type(exc).__name__)
        return None

    def _post(self, path: str, body: dict[str, Any], answer: bool = False) -> dict[str, Any] | None:
        """The reply, or None to try again later. With `answer`, a 4xx other than 408/429 counts as taken: the API
        refused it for good (logged), and retrying won't help."""
        try:
            response = self.client.post(self.base + path, json=body)
        except httpx.HTTPError as exc:
            log.warning("POST %s failed: %s", path, type(exc).__name__)
            return None
        code = response.status_code
        if code < 400:
            try:
                data = response.json()
            except ValueError:
                data = None
            return data if isinstance(data, dict) else {}
        if answer and 400 <= code < 500 and code not in (408, 429):
            log.error("POST %s refused with %d; dropped", path, code)
            return {}
        log.warning("POST %s answered %d", path, code)
        return None


# ------------------------------------------------------------------------------------------- the process


def build_node(host: StockHost, level: LogLevel = LogLevel.WARNING, quick_stop: bool = False) -> LiveNode:
    """A LiveNode with no clients: the host only needs its clock. Nautilus's logger serves the whole process, so a
    test's backtest logs through it too: at INFO every one of its orders would be logged. This engine's own lines
    go through Python's logging."""
    builder = (
        LiveNode.builder("OSPREY-STOCKS", TraderId.from_str("OSPREY-002"), Environment.SANDBOX)
        .with_logging(LoggerConfig(stdout_level=level))
        .with_reconciliation(reconciliation=False)
    )
    if quick_stop:  # tests: no grace period after a stop
        builder = builder.with_delay_post_stop_secs(0).with_delay_shutdown_secs(0)
    node = builder.build()
    node.add_strategy(host)
    return node


def main() -> int:
    from .node import ALIVE_FILE

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)  # its request lines would repeat every few seconds
    api_url = os.environ.get("API_URL", "http://localhost:8000/api")
    token = os.environ.get("ENGINE_TOKEN", "")
    if not token:
        log.warning("ENGINE_TOKEN is not set, so the API will refuse the engine")
    log.info("Starting %s: the stock mixes' and rules' decisions and Test it first (pretend money, Alpaca paper)",
             ENGINE_SLUG)
    outbox = Outbox(api_url, token, ENGINE_SLUG, alive=ALIVE_FILE)
    worker = StockWorker(api_url, token)
    stop = threading.Event()
    threading.Thread(target=outbox.run, args=(stop,), name="outbox", daemon=True).start()
    threading.Thread(target=worker.run, args=(stop,), name="stock-worker", daemon=True).start()
    node = build_node(StockHost(outbox, worker))
    try:
        node.run()  # until Ctrl-C / SIGINT
    finally:
        stop.set()
        outbox.flush()
        node.dispose()
    return 0
