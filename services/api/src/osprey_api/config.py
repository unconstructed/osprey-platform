"""Settings from the environment (see .env.example). Set once by create_app()."""

import math
import os
from dataclasses import dataclass, field


@dataclass(frozen=True)
class Settings:
    database_url: str = "sqlite:///./osprey-dev.db"
    privy_app_id: str = ""
    engine_token: str = ""
    admin_token: str = ""
    dev_tools: bool = False
    allowed_origins: list[str] = field(default_factory=lambda: ["http://localhost:8081"])
    web_dist: str = ""
    pretend_ach_seconds: int = 20
    run_scheduler: bool = True
    # Osprey's Alpaca paper key (stocks in Demo and the stock price feed). Secret: only in the git-ignored .env.
    alpaca_key_id: str = ""
    alpaca_secret_key: str = field(default="", repr=False)  # never printed
    # Connecting a customer's own paper account (Alpaca's sign-in). The client ID and the address Alpaca sends the
    # customer back to are public; the client secret and the key that encrypts stored tokens are secret.
    alpaca_client_id: str = ""
    alpaca_client_secret: str = field(default="", repr=False)
    alpaca_redirect_uri: str = "http://localhost:8000/api/brokers/alpaca/callback"
    broker_token_key: str = field(default="", repr=False)
    # Real money for stocks, the owner only (realmoney.py; owner, 2026-12-16): the owner's own LIVE Alpaca key, the
    # owner's Privy DID ("did:privy:..."), and the hard caps. Off unless the key id, secret and DID are all set. Secret:
    # only in the git-ignored .env, never printed (the DID neither: it names the one account that trades real money).
    alpaca_live_key_id: str = field(default="", repr=False)
    alpaca_live_secret_key: str = field(default="", repr=False)
    real_money_privy_did: str = field(default="", repr=False)
    real_money_max_trade_usd: float = 100.0
    real_money_max_total_usd: float = 500.0


def from_env() -> Settings:
    env = os.environ.get
    origins = [o.strip() for o in (env("ALLOWED_ORIGINS") or "http://localhost:8081").split(",") if o.strip()]
    return Settings(
        database_url=env("DATABASE_URL") or Settings.database_url,
        privy_app_id=env("PRIVY_APP_ID", ""),
        engine_token=env("ENGINE_TOKEN", ""),
        admin_token=env("ADMIN_TOKEN", ""),
        dev_tools=env("DEV_TOOLS") == "1",
        allowed_origins=origins,
        web_dist=env("WEB_DIST", ""),
        pretend_ach_seconds=int(env("PRETEND_ACH_SECONDS") or 20),
        alpaca_key_id=env("ALPACA_API_KEY_ID", ""),
        alpaca_secret_key=env("ALPACA_API_SECRET_KEY", ""),
        alpaca_client_id=env("ALPACA_CLIENT_ID", ""),
        alpaca_client_secret=env("ALPACA_CLIENT_SECRET", ""),
        alpaca_redirect_uri=env("ALPACA_REDIRECT_URI") or Settings.alpaca_redirect_uri,
        broker_token_key=env("BROKER_TOKEN_KEY", ""),
        alpaca_live_key_id=env("ALPACA_LIVE_KEY_ID", "").strip(),
        alpaca_live_secret_key=env("ALPACA_LIVE_SECRET_KEY", "").strip(),
        real_money_privy_did=env("REAL_MONEY_PRIVY_DID", "").strip(),
        real_money_max_trade_usd=_usd(env("REAL_MONEY_MAX_TRADE_USD"), Settings.real_money_max_trade_usd),
        real_money_max_total_usd=_usd(env("REAL_MONEY_MAX_TOTAL_USD"), Settings.real_money_max_total_usd),
    )


def _usd(text: str | None, default: float) -> float:
    """A cap in dollars: the default when unset; 0 when it isn't a number above 0, so real money is off, and at the
    start the switch is turned off for good (realmoney.turn_off_where_not_allowed)."""
    if not text or not text.strip():
        return default
    try:
        value = float(text)
    except ValueError:
        return 0.0
    return value if math.isfinite(value) and value > 0 else 0.0


_settings = Settings()


def get_settings() -> Settings:
    return _settings


def set_settings(s: Settings) -> None:
    global _settings
    _settings = s
