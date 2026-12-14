"""Settings from the environment (see .env.example). Set once by create_app()."""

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
    )


_settings = Settings()


def get_settings() -> Settings:
    return _settings


def set_settings(s: Settings) -> None:
    global _settings
    _settings = s
