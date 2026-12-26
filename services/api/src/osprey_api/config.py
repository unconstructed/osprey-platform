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
    pretend_money: bool = False  # pretend money on a person's own book (pretend.py): off, only for the tests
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
    # Customers' own brokers through SnapTrade (brokerlinks.py; owner, 2026-12-26). Off without both keys; then for the
    # owner alone until snaptrade_for is "all". The consumer key is secret: only in the git-ignored .env.
    snaptrade_client_id: str = ""
    snaptrade_consumer_key: str = field(default="", repr=False)
    snaptrade_for: str = ""
    # Real money for stocks, the owner (realmoney.py; owner, 2026-12-16): the owner's own LIVE Alpaca key, the
    # owner's Privy DID ("did:privy:..."), and the hard caps. Off unless the key id, secret and DID are all set. Secret:
    # only in the git-ignored .env, never printed (the DID neither: it names the one account that trades real money).
    alpaca_live_key_id: str = field(default="", repr=False)
    alpaca_live_secret_key: str = field(default="", repr=False)
    real_money_privy_did: str = field(default="", repr=False)
    real_money_max_trade_usd: float = 100.0
    real_money_max_total_usd: float = 500.0
    # Real money for stocks for invited customers (realmoney.py; owner, 2026-12-20): their Privy DIDs, comma-separated.
    # Each connects their own LIVE Alpaca account with Alpaca's sign-in (no key of theirs on the server) and trades
    # within the caps above. Empty: nobody. Not printed (the DIDs name who trades real money).
    real_money_invited_dids: str = field(default="", repr=False)
    # The owner's own Alpaca PAPER key (owner, 2026-12-24): the owner's paper account in the app trades stocks with it,
    # in place of Alpaca's sign-in, until Alpaca lets Osprey's sign-in app connect. Needs REAL_MONEY_PRIVY_DID (who
    # the owner is). Secret: only in the git-ignored .env, never printed.
    owner_paper_key_id: str = field(default="", repr=False)
    owner_paper_secret_key: str = field(default="", repr=False)
    # Real money for crypto, the owner only (realcrypto/; owner, 2026-12-16): Base mainnet, from the owner's own Privy
    # wallet, signed by Osprey's Privy key within these caps and a Privy policy. Off unless all of it is set
    # (realcrypto.gate.config_reasons). The secrets only in the git-ignored .env, never printed; the RPC URL holds the
    # provider's key. PRIVY_AUTH_KEY is read only by realcrypto's Privy client.
    privy_app_secret: str = field(default="", repr=False)
    privy_auth_key: str = field(default="", repr=False)
    zerox_api_key: str = field(default="", repr=False)
    base_mainnet_rpc_url: str = field(default="", repr=False)
    privy_auth_key_id: str = ""
    privy_policy_id: str = ""
    privy_policy_owner_id: str = ""
    real_money_crypto_max_trade_usd: float = 100.0
    real_money_crypto_max_total_usd: float = 500.0
    real_money_crypto_max_day_usd: float = 1000.0
    real_money_crypto_slippage_bps: float = 50.0
    real_money_crypto_max_gap_pct: float = 1.0
    real_money_crypto_min_gas_eth: float = 0.0005
    real_money_crypto_dry_run: bool = False
    real_money_crypto_coins: str = ""  # the real coins traded, e.g. "BTC,ETH,AERO"; empty: BTC and ETH


def from_env() -> Settings:
    env = os.environ.get
    origins = [o.strip() for o in (env("ALLOWED_ORIGINS") or "http://localhost:8081").split(",") if o.strip()]
    return Settings(
        database_url=env("DATABASE_URL") or Settings.database_url,
        privy_app_id=env("PRIVY_APP_ID", ""),
        engine_token=env("ENGINE_TOKEN", ""),
        admin_token=env("ADMIN_TOKEN", ""),
        dev_tools=env("DEV_TOOLS") == "1",
        pretend_money=env("PRETEND_MONEY") == "1",
        allowed_origins=origins,
        web_dist=env("WEB_DIST", ""),
        pretend_ach_seconds=int(env("PRETEND_ACH_SECONDS") or 20),
        alpaca_key_id=env("ALPACA_API_KEY_ID", ""),
        alpaca_secret_key=env("ALPACA_API_SECRET_KEY", ""),
        alpaca_client_id=env("ALPACA_CLIENT_ID", ""),
        alpaca_client_secret=env("ALPACA_CLIENT_SECRET", ""),
        alpaca_redirect_uri=env("ALPACA_REDIRECT_URI") or Settings.alpaca_redirect_uri,
        broker_token_key=env("BROKER_TOKEN_KEY", ""),
        snaptrade_client_id=env("SNAPTRADE_CLIENT_ID", "").strip(),
        snaptrade_consumer_key=env("SNAPTRADE_CONSUMER_KEY", "").strip(),
        snaptrade_for=env("SNAPTRADE_FOR", "").strip(),
        alpaca_live_key_id=env("ALPACA_LIVE_KEY_ID", "").strip(),
        alpaca_live_secret_key=env("ALPACA_LIVE_SECRET_KEY", "").strip(),
        real_money_privy_did=env("REAL_MONEY_PRIVY_DID", "").strip(),
        real_money_max_trade_usd=_usd(env("REAL_MONEY_MAX_TRADE_USD"), Settings.real_money_max_trade_usd),
        real_money_max_total_usd=_usd(env("REAL_MONEY_MAX_TOTAL_USD"), Settings.real_money_max_total_usd),
        real_money_invited_dids=env("REAL_MONEY_INVITED_DIDS", "").strip(),
        owner_paper_key_id=env("OWNER_PAPER_KEY_ID", "").strip(),
        owner_paper_secret_key=env("OWNER_PAPER_SECRET_KEY", "").strip(),
        privy_app_secret=env("PRIVY_APP_SECRET", "").strip(),
        privy_auth_key=env("PRIVY_AUTH_KEY", "").strip(),
        zerox_api_key=env("ZEROX_API_KEY", "").strip(),
        base_mainnet_rpc_url=env("BASE_MAINNET_RPC_URL", "").strip(),
        privy_auth_key_id=env("PRIVY_AUTH_KEY_ID", "").strip(),
        privy_policy_id=env("PRIVY_POLICY_ID", "").strip(),
        privy_policy_owner_id=env("PRIVY_POLICY_OWNER_ID", "").strip(),
        real_money_crypto_max_trade_usd=_usd(env("REAL_MONEY_CRYPTO_MAX_TRADE_USD"),
                                             Settings.real_money_crypto_max_trade_usd),
        real_money_crypto_max_total_usd=_usd(env("REAL_MONEY_CRYPTO_MAX_TOTAL_USD"),
                                             Settings.real_money_crypto_max_total_usd),
        real_money_crypto_max_day_usd=_usd(env("REAL_MONEY_CRYPTO_MAX_DAY_USD"),
                                           Settings.real_money_crypto_max_day_usd),
        real_money_crypto_slippage_bps=_usd(env("REAL_MONEY_CRYPTO_SLIPPAGE_BPS"),
                                            Settings.real_money_crypto_slippage_bps),
        real_money_crypto_max_gap_pct=_usd(env("REAL_MONEY_CRYPTO_MAX_GAP_PCT"),
                                           Settings.real_money_crypto_max_gap_pct),
        real_money_crypto_min_gas_eth=_usd(env("REAL_MONEY_CRYPTO_MIN_GAS_ETH"),
                                           Settings.real_money_crypto_min_gas_eth),
        real_money_crypto_dry_run=env("REAL_MONEY_CRYPTO_DRY_RUN") == "1",
        real_money_crypto_coins=env("REAL_MONEY_CRYPTO_COINS", "").strip(),
    )


def _usd(text: str | None, default: float) -> float:
    """A cap (dollars, basis points, percent or ETH): the default when unset; 0 when it isn't a number above 0, so real
    money is off, and at the start the switch is turned off for good (realmoney.turn_off_where_not_allowed,
    realcrypto.gate.turn_off_where_not_set_up)."""
    if not text or not text.strip():
        return default
    try:
        value = float(text)
    except ValueError:
        return 0.0
    return value if math.isfinite(value) and value > 0 else 0.0


# Real money for crypto's settings that must all be set, by their .env names (realcrypto.gate.config_reasons).
CRYPTO_NAMES = {"PRIVY_APP_ID": "privy_app_id", "PRIVY_APP_SECRET": "privy_app_secret",
                "PRIVY_AUTH_KEY": "privy_auth_key", "PRIVY_AUTH_KEY_ID": "privy_auth_key_id",
                "PRIVY_POLICY_ID": "privy_policy_id", "PRIVY_POLICY_OWNER_ID": "privy_policy_owner_id",
                "ZEROX_API_KEY": "zerox_api_key", "BASE_MAINNET_RPC_URL": "base_mainnet_rpc_url"}


def crypto_missing(s: Settings) -> list[str]:
    """The .env names of real money for crypto's settings that aren't set (names only, never a value)."""
    return [name for name, attr in CRYPTO_NAMES.items() if not getattr(s, attr)]


_settings = Settings()


def get_settings() -> Settings:
    return _settings


def set_settings(s: Settings) -> None:
    global _settings
    _settings = s
