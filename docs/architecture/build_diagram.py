#!/usr/bin/env python3
"""Draws Osprey's architecture as a two-page Visio file, with an SVG preview of each page.

- Page 1, "Layers": the overview, one box per service. Data: LAYERS, OUTSIDE, CHAIN, LINKS, WHERE_IT_RUNS, RULES.
- Page 2, "Detailed": a big sheet to zoom into. Every part sits in a bounding box that is a Visio group (it moves as
  one piece), and labelled arrows show what flows where. Data: GROUPS and FLOWS.

Edit the data, then run:

    python3 docs/architecture/build_diagram.py

It rewrites osprey-architecture.vsdx (open in Visio) and the previews osprey-architecture.svg and
osprey-architecture-detailed.svg next to this file, and prints a warning for any text that does not fit its box.
Standard library only. Don't edit the outputs by hand: the next run replaces them. visio-no-style.xml holds Visio's
default style settings, copied from a file saved by Visio.
"""

import math
import textwrap
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

HERE = Path(__file__).resolve().parent
CHECKED = '2026-12-20'

BUILT, PARTLY, PLANNED = 'built', 'partly', 'planned'

# ==== Page 1: Layers =============================================================================================
# The left stack, top to bottom: (number, name, what it is, rows).
# A row is (caption, items); an item is (name, detail, status, shape), shape 'box' or 'store' (a cylinder).
LAYERS = [
    ('1', 'APPLICATION', 'what people use', [('', [
        ('Mobile app', 'iOS and Android with Expo; in Expo Go for now, no login yet', PARTLY, 'box'),
        ('Web app', "in a browser: login, and the owner's REAL MONEY mode", BUILT, 'box'),
        ('Device storage', 'a device ID and the hints switch; the money is kept by the API', BUILT, 'store'),
        ('Admin dashboard', 'no screens yet; the kill switch and halt work through the API', PLANNED, 'box'),
    ])]),
    ('2', 'HOSTING', 'where it runs', [('', [
        ('Dev box', 'an AWS server: the whole alpha in Docker', BUILT, 'box'),
        ('Ways in', 'a port forward, a tunnel, or our fixed address', BUILT, 'box'),
        ('Web hosting', 'the API serves the web app on the dev box', PARTLY, 'box'),
        ('App stores', 'App Store and Google Play, via Expo EAS', PLANNED, 'box'),
        ('Front door', 'domain, HTTPS, firewall', PLANNED, 'box'),
    ])]),
    ('3', 'OUR SERVICES', 'code we write and run', [
        ('Customer side: what the app asks for', [
            ('App API', "FastAPI: the app's only way in; checks the login", BUILT, 'box'),
            ('Permissions', "a pretend permission; for the owner's real money, Privy's signer and policy", PARTLY, 'box'),
            ('Ramps service', 'a pretend bank for now; real cash later', PARTLY, 'box'),
            ('Notifications', 'an in-app inbox; push and email later', PARTLY, 'box'),
        ]),
        ('Trading side: from a decision to a trade', [
            ('Nautilus engine', "5 crypto stand-ins, customers' own settings, the stock mixes", BUILT, 'box'),
            ('Rules', 'customer rules and recurring buys; in the API', BUILT, 'box'),
            ('Trade router', "pretend fills, stock orders, the owner's real swaps; in the API", BUILT, 'box'),
            ('Risk engine', 'checks every trade; fails closed; in the API', BUILT, 'box'),
            ('Chain watcher', "the swap worker: the owner's swaps and wallet; customers later", PARTLY, 'box'),
        ]),
    ]),
    ('4', 'DATA', 'what we store', [('', [
        ('Postgres', 'accounts, trades, ledger, real swaps; dev box, copied nightly', BUILT, 'store'),
        ('Redis', 'Valkey runs on the dev box, unused', PARTLY, 'store'),
        ('Trade queue', 'SQS set up on AWS, unused', PARTLY, 'store'),
        ('Secret store', "AWS slots empty; tokens and the owner's real-money keys in a root-only file", PARTLY, 'store'),
        ('Locked archive', 'ledger copies no one can change', PLANNED, 'store'),
    ])]),
]
# The right column: (number, name, what it is, items).
OUTSIDE = ('5', 'OUTSIDE SERVICES', "other companies' services we call", [
    ('Privy', "login and wallets (web); Osprey's signer and policy for the owner's crypto", PARTLY, 'box'),
    ('Coinbase (public data)', 'free live prices, the coin list and candles', BUILT, 'box'),
    ('Alpaca', "paper stock trading; real-money stocks in your own account (owner, invited; capped); free prices",
     BUILT, 'box'),
    ('RPC provider', "the public Base Sepolia RPC (test balances); a free-tier Base mainnet one for the owner", BUILT,
     'box'),
    ('0x Swap API', "the best swap route: the owner's real swaps; customers later", PARTLY, 'box'),
    ('Coinbase Onramp and MoonPay', 'cash in and out, ID checks', PLANNED, 'box'),
    ('Expo push', 'notifications to Apple and Google', PLANNED, 'box'),
])
CHAIN = ('6', 'BLOCKCHAIN', '', [
    ('Base', 'wallets and coins; testnet, mainnet for the owner', BUILT, 'store'),
])
# Arrows between layers: (from, to, label, happens today?).
LINKS = [
    ('1', '2', 'runs on', True),
    ('2', '3', 'requests reach the API through a port forward or tunnel', True),
    ('3', '4', 'read and write', True),
    ('1', '5', 'login,\nbalances', True),
    ('3', '5', 'API calls', True),
    ('5', '6', "wallets, balances,\nthe owner's swaps", True),
]
WHERE_IT_RUNS = [
    ('Today, for testing:', 'the AWS dev box runs Postgres, the API with the web app and seven engines in Docker '
     "Compose, and the owner's own real money. Its keys are in a root-only file; the database is copied nightly."),
    ('Production, not decided:', 'the lab plan (ECS, RDS, ElastiCache, SQS, Secrets Manager and KMS, S3 archive), '
     'or one server with Docker and Supabase. The signing key moves to KMS or Secrets Manager before any customer.'),
]
RULES = [
    'We never hold customer money. Customers own their wallets.',
    "Nautilus decides what to trade; the trade router makes each customer's trade.",
    'The app talks only to the App API, never to the database.',
]


# ==== Page 2: Detailed ===========================================================================================
# A 49 x 36 inch sheet. Positions are inches from the page's top-left corner: (x, y, width, height).
#
# GROUPS: G(id, parent, title, subtitle, (x, y, w, h), columns, items). A group is a bounding box, drawn inside its
# parent group (None for the page), so its box must sit inside the parent's. Its items fill a grid of `columns`
# below the title, left to right, top to bottom. An item is I(id, name, detail, status), or with store=True for a
# data store (drawn as a cylinder). Ids name the item or group in FLOWS and in Visio.
#
# FLOWS: F(from, to, kind, label, status, via, both, at). `from` and `to` are 'id:side' or 'id:side:fraction': id is
# an item or a group, side is top, bottom, left or right, and fraction (0 to 1, default 0.5) is where along that
# side. The arrow leaves `from` straight out of that side, then turns at each value in `via` in order: a value is
# the y it runs to while going up or down, or the x while going left or right. Then it turns into `to`.
# `both` puts a head on each end. The label sits on the longest straight stretch, or centred on `at` (x, y).
# The status of a flow sets its line: solid when it happens today, dashed when planned.
KINDS = {  # kind: (colour, legend)
    'app': ('#2B5C9E', 'Requests and calls'),
    'trade': ('#C2571A', 'The trade path (steps 1 to 6)'),
    'data': ('#5F6B7A', 'Reads and writes to our data'),
    'cash': ('#1F7A72', 'Cash in and out'),
    'lab': ('#7A4BA8', 'Strategies from the lab'),
}


def G(gid, parent, title, subtitle, rect, columns=1, items=()):
    return gid, parent, title, subtitle, rect, columns, items


def I(iid, name, detail, status, store=False):
    return iid, name, detail, status, store


def F(src, dst, kind, label, status=PLANNED, via=(), both=False, at=None):
    return src, dst, kind, label, status, via, both, at


GROUPS = [
    # ---- Row 1: the app, the lab, delivery and admin, Privy
    G('device', None, "CUSTOMER'S PHONE OR BROWSER", 'the Osprey app: one Expo codebase for iOS, Android and web '
      '(apps/mobile)', (1.0, 2.8, 11.5, 6.6)),
    G('screens', 'device', 'Screens', 'the five tabs, all on the API', (1.25, 3.55, 11.0, 1.75), 5, [
        I('scr_home', 'Home', 'one total of crypto and stocks, chart, holdings, approvals and stock rebalances, '
          'automations', BUILT),
        I('scr_strategies', 'Strategies', 'Crypto / Stocks: strategy cards, your own mix, rules; the quiz, '
          'stock mixes and rules, Test it first', BUILT),
        I('scr_trade', 'Trade', 'Crypto / Stocks: buy and sell, recurring buys, the bank; stocks by access', BUILT),
        I('scr_activity', 'Activity', 'every ledger entry with its why; filters', BUILT),
        I('scr_account', 'Account', 'limits, pause, permission, stock broker and level, God mode; wallet and real '
          'money (web)', BUILT),
    ]),
    G('appstate', 'device', 'App state', 'what the app keeps while it runs', (1.25, 5.5, 11.0, 1.75), 4, [
        I('st_api', 'API client', 'every request carries the device ID; on the web, also the Privy token', BUILT),
        I('st_poll', 'Refreshing', 'prices every 15 s; approvals and inbox every 20 s; the account every 30 s',
          BUILT),
        I('st_modes', 'Demo, Live, Real money', 'Demo: pretend money, kept by the API. Live: your Privy wallet (web). '
          "Real money: the owner's real book (web)", BUILT),
        I('st_wallet', 'Wallet (Live)', 'Privy login, address, test balances, send test USDC; web only for now',
          PARTLY),
    ]),
    G('ondevice', 'device', 'Kept on the device', '', (1.25, 7.45, 11.0, 1.7), 2, [
        I('dev_storage', 'Device storage',
          'osprey.device.v1: a device ID that names your Demo account to the API; osprey.hints: hints on or off. '
          'Money, trades and settings are on the server', BUILT, store=True),
        I('dev_session', 'Privy session', "the login, kept by Privy's SDK on the web; keys stay inside Privy", PARTLY),
    ]),
    G('frontdoor', None, 'FRONT DOOR', 'how requests reach our servers', (1.0, 9.9, 11.5, 1.8), 5, [
        I('fd_ssm', 'Port forward', 'AWS Session Manager: localhost:8000; the only way in for real money', BUILT),
        I('fd_tunnel', 'Cloudflare tunnel', 'a free https address for a phone; new at each start', BUILT),
        I('fd_domain', 'Domain and HTTPS', 'one fixed address on our domain (Cloudflare named tunnel), once set up', PARTLY),
        I('fd_lb', 'Load balancer', 'spreads requests across servers', PLANNED),
        I('fd_waf', 'Firewall (WAF)', 'blocks attacks and floods', PLANNED),
    ]),
    G('lab', None, 'STRATEGY LAB', 'unconstructed/osprey, a separate repo', (13.5, 2.8, 8.0, 6.6), 2, [
        I('lab_research', 'Research and backtests', 'Nautilus backtests and validation, with fees, slippage and gas',
          PARTLY),
        I('lab_approval', 'Owner approval', 'only strategies you approve ship; none yet, so the alpha runs '
          'placeholders', PARTLY),
        I('lab_export', 'Export config', "exports/<name>/config.yaml: each setting's default and approved range",
          PLANNED),
        I('lab_parity', 'Decision-parity test', "for the lab's strategies: Nautilus decides exactly like the decision code called directly",
          PLANNED),
        I('lab_risk', 'Risk levels', "config/risk_levels.yaml: the app's five levels use some of its values; "
          'the rest are placeholders', BUILT),
        I('lab_package', 'Strategy package', 'versioned Python package of decision code; never copied', PLANNED),
    ]),
    G('hosting', None, 'APP DELIVERY AND HOSTING', 'how the app reaches phones, and where our services run',
      (22.5, 2.8, 13.0, 3.1), 5, [
          I('host_devbox', 'Dev box', 'an AWS server: Postgres, the API with the web app and 7 engines, in Docker '
            'Compose', BUILT),
          I('host_expogo', 'Expo Go testing', "the phone runs the app from Expo's dev server and reaches the API "
            'through the tunnel', BUILT),
          I('host_web', 'Web hosting', 'the API serves the web build on the dev box; real hosting later', PARTLY),
          I('host_eas', 'EAS builds', 'the development build comes first: login on the phone needs it', PLANNED),
          I('host_stores', 'App stores', 'App Store and Google Play', PLANNED),
      ]),
    G('admin', None, 'ADMIN DASHBOARD', 'for you; no screens yet', (22.5, 6.3, 13.0, 3.1), 5, [
        I('adm_lookup', 'User lookup', "a customer's account, trades and permissions", PLANNED),
        I('adm_health', 'Strategy health', 'live vs backtest: a colour a day per model account; a page at '
          '/api/drift-check with the admin token', PARTLY),
        I('adm_halt', 'Halt a strategy', 'stops new trades for that strategy; works through the API today, with '
          'the admin token', PARTLY),
        I('adm_revoke', 'Revoke', 'remove auto-trading for one customer, or for everyone', PLANNED),
        I('adm_kill', 'Kill switch', 'stops every trade at once; works through the API today, with the admin '
          'token', PARTLY),
    ]),
    G('privy', None, 'PRIVY', 'login and wallets (an outside service)', (36.5, 2.8, 10.5, 6.6), 2, [
        I('pv_login', 'Login', 'email on the web today; Apple and Google later; the phone needs the development '
          'build', PARTLY),
        I('pv_wallet', 'Embedded wallet', 'one per customer, made at first login; test USDC sends on the web; the '
          "owner's also on Base mainnet; keys never leave Privy", PARTLY),
        I('pv_token', 'Public keys', 'the App API checks each login token against them (kept for an hour)', BUILT),
        I('pv_passkey', 'Face ID passkey', 'the customer adds our signer, approves trades and cashes out', PLANNED),
        I('pv_policy', 'Signer and policy', "Osprey's key on the owner's wallet (the app adds and removes it); its "
          'policy allows only 0x approvals and swaps, within limits. Customers later', PARTLY),
        I('pv_gas', 'Gas sponsorship', "we pay the network fees, so customers never need ETH (the owner's real "
          'swaps pay their own)', PLANNED),
    ]),

    # ---- Row 2: our services and the outside services they call
    G('customer', None, 'OUR SERVICES: CUSTOMER SIDE', '', (1.0, 12.2, 11.5, 8.6)),
    G('api', 'customer', 'App API', "services/api: Python (FastAPI); the app's only way in",
      (1.25, 12.95, 7.0, 4.5), 3, [
          I('api_auth', 'Login check', 'the Privy token, checked on every request; or a device ID for Demo', BUILT),
          I('api_portfolio', 'Portfolio and trades', 'coins, stocks (broker plug, access), Activity', BUILT),
          I('api_subs', 'Strategies', 'subscribe; Auto or Approve; own settings; a sleeve of cash each', BUILT),
          I('api_rules', 'Automations', 'rules and recurring buys', BUILT),
          I('api_approvals', 'Approvals', 'approve or skip, stock rebalances too; every check runs again first',
            BUILT),
          I('api_limits', 'Controls', 'limits, loss limits, Pause everything', BUILT),
          I('api_prices', 'Live prices', "in the API's memory: every 15 s, 5-minute candles, chart history", BUILT),
          I('api_sched', 'Scheduler', 'a thread: rules, buys, mixes, drift check', BUILT),
          I('api_web', 'Web app', 'serves the web build at /; the API is under /api', BUILT),
          I('api_stockmix', 'Stock mixes, rules', "each run's book from its fills; trades: Approve or Auto", BUILT),
          I('api_stocktests', 'Test it first', 'keeps each test; engine-stocks runs it and posts the result', BUILT),
          I('api_daily', 'Daily bars', "Alpaca's, for engine-stocks; kept in memory for the New York day", BUILT),
      ]),
    G('perms', 'customer', 'Permissions', 'Auto-trade on and off', (8.5, 12.95, 3.75, 4.5), 1, [
        I('perm_summary', 'Plain-English summary', 'what Auto-trade would allow, before Face ID or a confirm', BUILT),
        I('perm_policy', 'Pretend permission', "allowed coins, optional caps, 90 days; Privy's real policy later",
          PARTLY),
        I('perm_record', 'Record and revoke', 'grants, revokes and expiry, in the ledger; a reminder 7 days before',
          BUILT),
    ]),
    G('ramps', 'customer', 'Ramps', 'cash in and cash out', (1.25, 17.7, 5.35, 2.85), 1, [
        I('ramp_bank', 'Pretend bank', 'link a made-up bank; ACH takes 20 seconds, a card is instant', BUILT),
        I('ramp_session', 'Real cash in and out', 'a Coinbase session or a signed MoonPay link; webhooks back',
          PLANNED),
        I('ramp_cashout', 'Cash-out address', 'the customer sends USDC there with Face ID', PLANNED),
    ]),
    G('notify', 'customer', 'Notifications', '', (6.85, 17.7, 5.4, 2.85), 1, [
        I('ntf_inbox', 'Inbox', 'in-app messages: Auto fills, approvals, blocks, pauses, transfers', BUILT),
        I('ntf_push', 'Push', 'approval requests and trade results; needs the phone build', PLANNED),
        I('ntf_email', 'Monthly email', 'statements', PLANNED),
    ]),
    G('engine', None, 'DECISION ENGINE', 'decides what to trade; never touches a wallet', (13.5, 12.2, 8.0, 8.6)),
    G('nautilus', 'engine', 'Nautilus engine', 'services/engine: seven processes, the only place a strategy '
      'decides', (13.75, 12.95, 7.5, 5.4), 3, [
          I('nt_steady', 'cash-first-mix, steady-mix', 'stand-in rebalancing; each trades its own pretend model account', BUILT),
          I('nt_dip', 'dip-buy-btc', 'stand-in dip buying; trades its own pretend model account', BUILT),
          I('nt_bold', 'momentum-bold, momentum-explorer', 'stand-in momentum; each trades its own pretend model account', BUILT),
          I('nt_custom', 'Your own settings', "each customer's settings and state come from the API; decided on "
            'every bar', BUILT),
          I('nt_mix', 'Your own mix', 'its own engine, no model account: any coins and cash, back to the mix '
            'past the band', BUILT),
          I('nt_market', 'Market data', 'Coinbase candles: a REST warm-up, then the live WebSocket. engine-stocks: '
            'daily bars from the API', BUILT),
          I('nt_stocks', 'engine-stocks', 'each stock mix and each stock rule, once a session; Test it first for '
            'both', BUILT),
          I('nt_code', 'Strategy code', 'services/strategies: the placeholders, your own mix and the stock mixes; '
            'only the engines run it', BUILT),
          I('nt_parity', 'Parity test', 'a Nautilus backtest makes the same decisions as decide(), for crypto and '
            'stock mixes', BUILT),
          I('nt_pinned', 'Pinned versions', "the lab's package, export and model hash; refuses to start on a "
            'mismatch', PLANNED),
      ]),
    G('rules', 'engine', 'Automations', 'inside the API: its scheduler decides', (13.75, 18.55, 7.5, 2.0), 2, [
        I('rl_rules', 'Customer rules', 'buy the dip, price drop, at a price (stop-loss on each lot); take profit, trailing '
          'stop; every minute', BUILT),
        I('rl_recurring', 'Recurring buys', 'a coin every hour, day, week or month', BUILT),
    ]),
    G('money', None, 'MONEY PATH', 'one decision becomes one right-sized trade per customer',
      (22.5, 12.2, 13.0, 8.6)),
    G('risk', 'money', 'Risk engine', "in the API: four layers, then a sleeve's fee budget; any error blocks it",
      (22.75, 12.95, 8.5, 3.6), 4, [
          I('rk_platform', '1 Platform', 'kill switch; a fresh price (90 s); slippage for signals', BUILT),
          I('rk_level', '2 Strategy and level', "halted strategy; the level's coins, max per coin, cash floor",
            BUILT),
          I('rk_customer', '3 Customer', 'Pause everything, loss-limit pause, their own limits', BUILT),
          I('rk_wallet', '4 Wallet', "pretend permission; the real book: Osprey's caps, then Privy's policy",
            PARTLY),
      ]),
    G('watcher', 'money', 'Swap worker', "in the API; the owner's real swaps", (31.5, 12.95, 3.75, 3.6), 1, [
        I('cw_confirm', 'Send and follow', 'one swap at a time: a checked 0x quote, signed through Privy, booked from '
          'its receipt', BUILT),
        I('cw_reconcile', 'Reconcile', 'every 5 min the wallet against the books (short: pause); hourly, the key and '
          'policy', BUILT),
    ]),
    G('router', 'money', 'Trade router', 'one function in the API for every trade, never twice',
      (22.75, 16.8, 12.5, 3.75), 6, [
          I('tr_intake', '1 Intake', 'save the signal; a repeat is ignored', BUILT),
          I('tr_fanout', '2 Fan-out', 'subscribers on default settings, each in their mode', BUILT),
          I('tr_size', '3 Size', "the sleeve to the strategy's target; skip under 1 USD", BUILT),
          I('tr_check', '4 Check', 'the risk engine says yes, or the trade stops', BUILT),
          I('tr_quote', '5 Price', "Coinbase's latest price; the owner's real swaps: a 0x quote", BUILT),
          I('tr_execute', '6 Fill', "a pretend fill (0.3% fee); on the owner's real book, a swap for the worker",
            BUILT),
      ]),
    G('market', None, 'OUTSIDE SERVICES: MARKET AND CHAIN', '', (36.5, 12.2, 10.5, 8.6)),
    G('coinbase', 'market', 'Coinbase (public data)', 'free public market data, no keys', (36.75, 12.95, 10.0, 2.95), 1, [
        I('cb_stats', 'Prices and coins', 'every online USD coin and its price in one call; the API asks every 15 seconds', BUILT),
        I('cb_candles', 'Candles', "5-minute bars, only for coins in use: the API's charts and rules, the engines' warm-up", BUILT),
        I('cb_feed', 'Live feed', 'WebSocket candles into each Nautilus node', BUILT),
    ]),
    G('rpc', 'market', 'RPC provider', 'the public Base Sepolia RPC; a free-tier Base mainnet provider',
      (36.75, 16.15, 10.0, 2.3), 2, [
          I('rpc_send', 'Read (mainnet)', "the owner's wallet: balances, nonces, receipts, logs; key in the URL",
            BUILT),
          I('rpc_read', 'Read (Sepolia)', 'the web app reads test ETH and USDC every 30 seconds', BUILT),
      ]),
    G('zerox', 'market', '0x Swap API', 'api.0x.org, free plan', (36.75, 18.7, 10.0, 1.85), 1, [
        I('zx_quote', 'Quote', "the best route on Base for the owner's real swaps (AllowanceHolder); customers later",
          BUILT),
    ]),

    # ---- Row 3: our data, and the outside services for cash and messages
    G('postgres', None, 'POSTGRES', 'Postgres 17 in Docker on the dev box; SQLite when the API runs on its own. '
      'Only the API reads and writes it. Tables are made at start; no migrations: new tables only',
      (1.0, 22.0, 15.0, 8.3)),
    G('pg_customers', 'postgres', 'Customers', '', (1.25, 22.75, 3.8, 5.3), 2, [
        I('db_users', 'users', 'Privy or device user: limits, pause', BUILT, store=True),
        I('db_accounts', 'accounts', 'one open per user; pools (free and sleeves) and holdings', BUILT, store=True),
        I('db_subs', 'subscriptions', "strategy, mode, settings, the strategy's state, allocation; fee_budgets",
          BUILT, store=True),
        I('db_rules', 'rules', 'with their lots; and recurring_buys', BUILT, store=True),
        I('db_perms', 'permissions', 'the pretend permission: coins, caps, expiry', BUILT, store=True),
        I('db_bank', 'bank', 'bank_links and transfers (pretend; real for chain deposits)', BUILT, store=True),
    ]),
    G('pg_records', 'postgres', 'Records', '', (5.25, 22.75, 2.9, 5.3), 1, [
        I('db_ledger', 'ledger', 'every trade, block, approval and cash move; append-only', BUILT, store=True),
        I('db_inbox', 'inbox', 'in-app messages', BUILT, store=True),
        I('db_snapshots', 'value_snapshots', 'account value every 5 minutes and after each trade', BUILT,
          store=True),
        I('db_platform', 'platform_settings', 'kill switch, halted strategies', BUILT, store=True),
        I('db_stock_orders', 'stock_orders', 'broker_connections (encrypted), stock_profiles (quiz, level)',
          BUILT, store=True),
    ]),
    G('pg_real', 'postgres', 'Real money', "the owner's crypto", (8.35, 22.75, 3.3, 5.3), 1, [
        I('db_real_wallets', 'real_wallets', 'the wallet, the switch, the last check and reconcile', BUILT,
          store=True),
        I('db_real_swaps', 'real_swaps', "each real swap, queued to booked, in the wallet's order", BUILT,
          store=True),
        I('db_real_sign_log', 'real_sign_log', 'every signing asked for; append-only, calldata as a hash', BUILT,
          store=True),
    ]),
    G('pg_trading', 'postgres', 'Trading', '', (11.85, 22.75, 3.9, 5.3), 2, [
        I('db_signals', 'signals', "the engines' signals and their decisions for each customer; unique ID", BUILT, store=True),
        I('db_intents', 'trade_intents', 'one per signal and pool: never twice', BUILT, store=True),
        I('db_approvals', 'approvals', 'waiting for an OK; they expire', BUILT, store=True),
        I('db_fills', 'fills', 'every pretend trade: price, fee, why', BUILT, store=True),
        I('db_catchups', 'catch_ups', 'trades owed, made when the cause clears', BUILT, store=True),
        I('db_models', 'model_accounts', "each engine's pretend record, with its points", BUILT, store=True),
    ]),
    G('pg_stocks', 'postgres', 'Stock mixes', "each run keeps its own book of shares and cash on its stock account: "
      "paper, or a real-money one", (1.25, 28.25, 14.5, 1.85), 6, [
          I('db_stock_subs', 'stock_subscriptions', 'each mix or rule', BUILT, store=True),
          I('db_stock_mix_orders', 'stock_mix_orders', "a run's orders: its book", BUILT, store=True),
          I('db_stock_rebalances', 'stock_rebalances', "a run's trades; they expire", BUILT, store=True),
          I('db_stock_tests', 'stock_tests', 'Test it first results', BUILT, store=True),
          I('db_stock_recurring', 'stock_recurring_buys', 'buys at the open', BUILT, store=True),
          I('db_real_money', 'real_money_switches', 'switch, caps, recurring; '
            'live_broker_connections (encrypted)', BUILT, store=True),
      ]),
    G('redis', None, 'REDIS', 'Valkey 8 on the dev box; unused', (16.5, 22.0, 5.0, 6.6), 2, [
        I('rd_prices', 'Live prices', "for rules and risk checks; today they are in the API's memory", PLANNED,
          store=True),
        I('rd_signals', 'Signal stream', 'Nautilus to the trade router; today the engines post to the API',
          PLANNED, store=True),
        I('rd_limits', 'Rate limits', 'per customer and per service', PLANNED, store=True),
        I('rd_cache', 'Nautilus cache', 'crash recovery; today a restarted engine starts afresh', PLANNED,
          store=True),
    ]),
    G('vault', None, 'QUEUES AND SECRETS', '', (22.5, 22.0, 13.0, 6.6)),
    G('queues', 'vault', 'Queues (SQS)', 'set up on AWS, unused: the API works each signal itself',
      (22.75, 22.75, 7.0, 5.6), 1, [
          I('q_trades', 'Trade queue', 'one job per customer per signal', PLANNED, store=True),
          I('q_failed', 'Failed-trade queue', 'after 5 failed tries; a person reviews it', PLANNED, store=True),
      ]),
    G('secrets', 'vault', 'Secret store', 'KMS and Secrets Manager: set up, empty', (30.0, 22.75, 5.25, 5.6), 1, [
        I('sec_key', 'Auto-trading key', 'only the trade router may use it; every use logged', PLANNED,
          store=True),
        I('sec_privy', 'Privy app secret', 'for our server calls to Privy', PLANNED, store=True),
        I('sec_other', 'Other keys', '0x, RPC and ramp partners', PLANNED, store=True),
        I('sec_box', 'Dev box settings', '/opt/osprey/.env, root only: tokens, the database password, Alpaca keys; '
          "for the owner's real money, the live key, Privy's app secret and Osprey's key, 0x, the RPC URL",
          BUILT, store=True),
    ]),
    G('cash', None, 'OUTSIDE SERVICES: STOCKS, CASH AND MESSAGES', '', (36.5, 22.0, 10.5, 6.6)),
    G('alpaca', 'cash', 'Alpaca', "a stock broker: paper accounts (pretend money), and real-money ones",
      (36.75, 22.75, 10.0, 2.25), 3, [
          I('alp_paper', 'Paper trading', "Osprey's Demo account, or a customer's own (Alpaca sign-in); the record. "
            'Orders by hand and from stock mixes', BUILT),
          I('alp_data', 'Market data', "Osprey's key: stock prices and charts (IEX), daily bars (SIP), hours, the stock "
            'list', BUILT),
          I('alp_live', 'Live trading', "the owner's account (live key), or an invited customer's own (Alpaca "
            'sign-in); with the switch on, capped', BUILT),
      ]),
    G('cash_partners', 'cash', 'Cash partners', 'they run the ID checks', (36.75, 25.2, 10.0, 1.7), 2, [
        I('ext_onramp', 'Coinbase Onramp and Offramp', 'cash in and out with Apple Pay, card or bank', PLANNED),
        I('ext_moonpay', 'MoonPay', 'the same, as a second partner', PLANNED),
    ]),
    G('messages', 'cash', 'Messages', '', (36.75, 27.0, 10.0, 1.35), 1, [
        I('ext_push', 'Expo push', 'delivers notifications through Apple and Google', PLANNED),
    ]),

    # ---- Row 4: where it runs, records and alerts, the blockchain
    G('aws', None, 'WHERE IT RUNS TODAY: AWS DEV', 'Terraform in infra/; the dev box runs the whole alpha and the '
      "owner's real money; about 19 USD a month (5 if stopped)", (1.0, 30.9, 11.5, 4.3), 3, [
          I('aws_vpc', 'Network', 'VPC, no NAT gateway; the box takes no inbound connections', BUILT),
          I('aws_box', 'Dev box', 't4g.small, 2 GB: the alpha in Docker Compose. Its Valkey is unused', BUILT),
          I('aws_sqs', 'SQS', 'trade queue and failed-trade queue; unused', PARTLY),
          I('aws_kms', 'KMS and secrets', 'a key and 2 empty secret slots', PARTLY),
          I('aws_state', 'Terraform state', 'S3 bucket', BUILT),
          I('aws_prod', 'Production', 'the prod AWS account (infra/PROD.md) before any customer', PLANNED),
      ]),
    G('records', None, 'RECORDS AND ALERTS', '', (13.5, 30.9, 8.0, 4.3), 2, [
        I('rec_archive', 'Locked archive', 'scheduled copies of the ledger and audit log no one can change (S3 '
          'Object Lock)', PLANNED, store=True),
        I('rec_backup', 'Nightly copy', 'pg_dump on the box at 03:17 UTC, the newest 14 kept; to S3 only when set '
          '(backup.sh)', BUILT, store=True),
        I('rec_monitor', 'Monitoring', "today: Docker health checks, logs, and the inbox for the owner's swaps. "
          'Later: alerts that page you', PARTLY),
    ]),
    G('base', None, 'BASE BLOCKCHAIN', "Sepolia testnet; mainnet (chain 8453) for the owner's crypto only. The truth "
      'for every real balance. Demo trades never touch it', (22.5, 30.9, 24.5, 4.3)),
    G('ch_wallets', 'base', 'Wallets', 'made by Privy, owned by each customer (the owner too); we never hold their '
      'money', (22.75, 31.65, 15.0, 3.3), 4, [
          I('ch_usdc', 'USDC', "cash, shown as dollars: test USDC on Sepolia; the owner's real cash on mainnet", BUILT,
            store=True),
          I('ch_eth', 'ETH', "test ETH; on mainnet, the owner's network fees", BUILT, store=True),
          I('ch_cbbtc', 'cbBTC and WETH', "the owner's real BTC and ETH (the default coins), 1:1 on Base", BUILT,
            store=True),
          I('ch_weth', 'Other Base coins', "35 checked in real-coins.json (cbXRP, AERO, SOL...): traded once the "
            "liquidity check passes them", BUILT, store=True),
      ]),
    G('ch_exchanges', 'base', 'Exchanges', '', (38.0, 31.65, 8.75, 3.3), 1, [
        I('ch_0x', '0x swap contracts', "AllowanceHolder and Settler: the owner's swaps, through Uniswap and others",
          BUILT),
    ]),
]

FLOWS = [
    # The app's own calls to outside services, over the top of the page (web only)
    F('scr_account:right', 'rpc_read:right', 'app', 'test ETH and USDC balances, every 30 seconds (web)', BUILT,
      (12.7, 2.3, 47.4), at=(17.5, 2.3)),
    F('dev_session:right', 'pv_login:left', 'app', 'log in with email; wallet address (web)', BUILT,
      (13.1, 2.66, 36.2), at=(31.5, 2.66)),
    # Requests to the API
    F('device:bottom', 'frontdoor:top', 'app', 'API requests, with the device ID\nand, on the web, the Privy token',
      BUILT, at=(8.4, 9.65)),
    F('frontdoor:bottom:0.5', 'api:top', 'app', '', BUILT),
    F('admin:bottom:0.12', 'frontdoor:right:0.17', 'app', 'admin requests'),
    F('api:top:0.9', 'pv_token:left', 'app', "Privy's public keys", BUILT, via=(11.95, 12.75, 10.5, 35.65),
      at=(28.0, 10.5)),
    F('perm_policy:right:0.15', 'pv_policy:left:0.3', 'app', 'make the policy; remove our signer',
      via=(13.2, 10.8, 35.85), at=(31.0, 10.8)),
    F('customer:right:0.08', 'coinbase:left:0.3', 'app', 'coins and prices every 15 seconds; candles of coins in use; chart history', BUILT,
      via=(13.0, 11.2, 36.2), at=(25.0, 11.2)),
    F('customer:bottom:0.97', 'alpaca:left', 'trade',
      "stock orders, holdings (paper; real money); prices, daily bars, hours, search; sign-in tokens", BUILT, via=(21.7, 36.2),
      at=(24.3, 21.7)),
    F('customer:left', 'postgres:left', 'data', 'reads and\nwrites', BUILT, via=(0.5,), both=True, at=(0.5, 21.6)),
    F('ramps:left', 'cash_partners:left', 'cash', 'sessions and signed links; webhooks back',
      via=(0.25, 30.4, 36.15), both=True, at=(27.0, 30.4)),
    F('ntf_push:right', 'ext_push:left', 'app', 'push messages', via=(13.0, 21.5, 16.25, 29.2, 35.95),
      at=(26.0, 29.2)),
    # The trade path
    F('lab_package:bottom:0.8', 'engine:top', 'lab', 'pinned package and export', at=(20.53, 8.86)),
    F('cb_feed:left', 'nautilus:top:0.95', 'trade', 'live candles', BUILT, via=(35.6, 11.5)),
    F('nautilus:right:0.455', 'tr_intake:left:0.25', 'trade', "signals, and each\ncustomer's decisions", BUILT, via=(22.2,),
      at=(22.2, 16.2)),
    F('nautilus:right:0.69', 'rd_signals:right:0.3', 'trade', '', via=(21.75,)),
    F('rd_signals:right:0.7', 'tr_intake:bottom', 'trade', '', via=(22.3, 21.35)),
    F('customer:right:0.372', 'nt_custom:left', 'trade', "each customer's\nsettings and state", BUILT, at=(13.0, 15.4)),
    F('customer:right:0.457', 'nt_stocks:left', 'trade', 'work list, daily\nbars, tests', BUILT, at=(13.0, 16.13)),
    F('nt_stocks:left:0.85', 'customer:right', 'trade', 'decisions,\ntest\nresults', BUILT, at=(13.2, 16.81)),
    F('rules:right:0.294', 'tr_intake:left', 'trade', '', BUILT),
    F('tr_intake:right', 'tr_fanout:left', 'trade', '', BUILT),
    F('tr_fanout:right', 'tr_size:left', 'trade', '', BUILT),
    F('tr_size:right', 'tr_check:left', 'trade', '', BUILT),
    F('tr_check:right', 'tr_quote:left', 'trade', '', BUILT),
    F('tr_quote:right', 'tr_execute:left', 'trade', '', BUILT),
    F('tr_fanout:bottom', 'q_trades:top', 'trade', 'one job per\ncustomer', at=(25.9, 22.45)),
    F('q_trades:top', 'tr_size:bottom', 'trade', 'a worker\ntakes it', at=(27.97, 22.45)),
    F('q_trades:bottom', 'q_failed:top', 'trade', 'after 5 failed tries'),
    F('tr_check:top', 'risk:bottom', 'trade', 'yes or no', BUILT, both=True, at=(30.03, 16.67)),
    F('money:right:0.615', 'rpc:left', 'trade', 'reads', BUILT, at=(36.1, 17.49)),
    F('tr_quote:bottom', 'zx_quote:left', 'trade', 'quote', BUILT, via=(20.1,), at=(34.4, 20.1)),
    F('watcher:right:0.3', 'pv_policy:left:0.7', 'trade', "the owner's swaps,\nsigned by\nOsprey's key", BUILT,
      via=(36.05,), at=(36.05, 11.0)),
    F('sec_key:top', 'tr_execute:bottom', 'trade', 'signing key', at=(34.17, 21.4)),
    F('privy:right:0.95', 'base:right:0.6', 'trade', "sends the\nowner's\nswaps", BUILT, via=(47.8,),
      at=(47.8, 30.0)),
    F('privy:right:0.4', 'base:right:0.2', 'app', 'test\nUSDC\nsends', BUILT, via=(48.3,), at=(48.3, 12.0)),
    F('rpc:right:0.8', 'base:right:0.3', 'app', 'reads', BUILT, via=(47.6,), at=(47.6, 24.0)),
    F('router:bottom:0.05', 'pg_trading:right', 'data', "signals, intents, approvals, fills, ledger, real swaps", BUILT,
      via=(21.15, 16.15)),
    F('postgres:bottom:0.95', 'rec_backup:top', 'data', 'nightly copy', BUILT, via=(30.62,), at=(17.2, 30.62)),
    # Cash in and out
    F('cash_partners:right', 'ch_wallets:top:0.97', 'cash', 'USDC in and out', via=(47.2, 29.3), both=True,
      at=(42.0, 29.3)),
]

# ==== Look =======================================================================================================
PAGE_W, PAGE_H = 17.0, 11.0  # page 1, inches, landscape tabloid
DETAIL_W, DETAIL_H = 49.0, 36.0  # page 2
FONT = 'Calibri'
INK, SOFT, FAINT = '#1E2B38', '#55606E', '#8A94A1'
TAB, TAB_SOFT = '#243447', '#C9D4E0'
BAND_FILL, BAND_LINE = '#F4F6F9', '#CBD3DD'
STATUS = {  # fill, line, dashed
    BUILT: ('#E3F1DF', '#4E8A3E', False),
    PARTLY: ('#FFF3CD', '#C49A1A', False),
    PLANNED: ('#FFFFFF', '#9AA4B1', True),
}
ARROW = '#3A4756'

LEFT_X, LEFT_W, TAB_W = 0.5, 11.6, 1.7
RIGHT_X, RIGHT_W = 13.0, 3.5
BOX_W, BOX_H, STORE_H, GAP = 1.74, 0.66, 0.84, 0.2


# ==== Drawing: every call adds a Visio shape and the matching SVG ================================================
class Drawing:
    def __init__(self, page_w, page_h):
        self.page_w, self.page_h = page_w, page_h
        self.svg, self.colors, self.warnings = [], {ARROW}, []
        self._next_id = 1
        self._open = [(0.0, 0.0, page_w, page_h, '', 0, [])]  # the page, then each open group: x, y, w, h, ...

    @property
    def shapes(self):
        return self._open[0][6]

    def _new_id(self):
        self._next_id += 1
        return self._next_id - 1

    def _pin(self, x, y, w, h):
        """The centre of (x, y, w, h) in the open group's own coordinates: from its bottom-left, y up."""
        gx, gy, _, gh = self._open[-1][:4]
        return x + w / 2 - gx, gy + gh - y - h / 2

    def begin_group(self, name, x, y, w, h):
        self._open.append((x, y, w, h, name, self._new_id(), []))
        self.svg.append(f'<g id="{escape(name)}">')

    def end_group(self):
        x, y, w, h, name, sid, shapes = self._open.pop()
        self._open[-1][6].append(_vgroup(sid, name, *self._pin(x, y, w, h), w, h, shapes))
        self.svg.append('</g>')

    def box(self, x, y, w, h, fill=None, line=None, dashed=False, weight=1.0, rounding=0.0, lines=(), align='center',
            store=False, name=None):
        """A rectangle (or a cylinder when store=True) at (x, y) from the page's top-left, in inches."""
        e = min(0.09, h * 0.14) if store else 0
        sid = self._new_id()
        self._open[-1][6].append(_vshape(sid, name or f'Shape{sid}', *self._pin(x, y, w, h), w, h, fill, line,
                                         dashed, weight, rounding, lines, align, e))
        need = sum(size * 1.18 / 72 for _, size, _, _ in lines) + 0.04 + 2 * e
        if lines and need > h + 0.03:
            self.warnings.append(f'text taller than its box ({need:.2f} > {h:.2f} in): {lines[0][0]!r}')
        stroke = f'stroke="{line}" stroke-width="{weight * 4 / 3:.2f}"' if line else 'stroke="none"'
        dash = ' stroke-dasharray="5 3.5"' if dashed else ''
        fill_attr = f'fill="{fill}"' if fill else 'fill="none"'
        X, Y, W, H, E = (_px(v) for v in (x, y, w, h, e))
        if store:
            self.svg.append(f'<path d="M{X:.1f},{Y + E:.1f} L{X:.1f},{Y + H - E:.1f} A{W / 2:.1f},{E:.1f} 0 0 0 '
                            f'{X + W:.1f},{Y + H - E:.1f} L{X + W:.1f},{Y + E:.1f} A{W / 2:.1f},{E:.1f} 0 0 0 '
                            f'{X:.1f},{Y + E:.1f} Z" {fill_attr} {stroke}{dash}/>')
            self.svg.append(f'<ellipse cx="{X + W / 2:.1f}" cy="{Y + E:.1f}" rx="{W / 2:.1f}" ry="{E:.1f}" '
                            f'fill="none" {stroke}{dash}/>')
        elif fill or line:
            self.svg.append(f'<rect x="{X:.1f}" y="{Y:.1f}" width="{W:.1f}" height="{H:.1f}" rx="{_px(rounding):.1f}" '
                            f'{fill_attr} {stroke}{dash}/>')
        self.svg.append(_svg_text(x, y + (2 * e if store else 0) * 0.6, w, h - (2 * e if store else 0) * 0.6,
                                  lines, align))

    def text(self, x, y, w, h, lines, align='left'):
        self.box(x, y, w, h, lines=lines, align=align)

    def path(self, points, color=ARROW, dashed=False, both=False, weight=1.25):
        """An arrow through points (x, y from the page's top-left), with its head at the last point. Always on the
        page itself, never inside a group, so it can join any two shapes."""
        self.colors.add(color)
        up = [(x, self.page_h - y) for x, y in points]
        self.shapes.append(_varrow(self._new_id(), up, color, dashed, both, weight))
        dash = f' stroke-dasharray="{6 * weight / 1.25:.1f} {4 * weight / 1.25:.1f}"' if dashed else ''
        mark = f'url(#head{color[1:]})'
        self.svg.append(f'<polyline points="{" ".join(f"{_px(x):.1f},{_px(y):.1f}" for x, y in points)}" fill="none" '
                        f'stroke="{color}" stroke-width="{weight * 4 / 3:.2f}"{dash} marker-end="{mark}"'
                        + (f' marker-start="{mark}"' if both else '') + '/>')

    def arrow(self, x1, y1, x2, y2, dashed=False):
        self.path([(x1, y1), (x2, y2)], dashed=dashed)


def line(text, size=9.0, bold=False, color=INK):
    return (text, size, bold, color)


def text_width(text, size, bold=False):
    """A rough width in inches, for Calibri."""
    return len(text) * size / 72 * (0.56 if bold else 0.5)


def wrapped(text, width, size, bold=False, color=SOFT):
    """Breaks text into lines that fit the width, so Visio and the SVG show the same lines."""
    chars = max(8, int(width / (size / 72 * (0.56 if bold else 0.5))))
    out = []
    for part in text.split('\n'):
        out += [line(t, size, bold, color) for t in textwrap.wrap(part, chars)]
    return out


def item_lines(name, detail, width, name_size=10.5, detail_size=8.5):
    return wrapped(name, width, name_size, True, INK) + wrapped(detail, width, detail_size, False, SOFT)


# ==== Page 1 layout ==============================================================================================
def build_layers():
    d = Drawing(PAGE_W, PAGE_H)
    d.text(0.5, 0.42, 12, 0.42, [line('Osprey: system architecture', 20, True, INK)])
    d.text(0.5, 0.86, 12, 0.3, [line(
        "Testnet alpha: pretend money at live prices, wallets on Base Sepolia; the owner's own real money apart. Each "
        'layer, from the app people use down to the blockchain.', 10.5, False, SOFT)])

    bands = {}  # layer number -> (x, y, w, h)
    heights = {1: 1.05, 2: 2.25}  # by number of rows
    y = 1.35
    for number, name, what, rows in LAYERS:
        all_stores = all(shape == 'store' for _, items in rows for *_, shape in items)
        h = heights[len(rows)] + (0.1 if all_stores else 0)
        bands[number] = (LEFT_X, y, LEFT_W, h)
        d.box(LEFT_X + TAB_W, y, LEFT_W - TAB_W, h, BAND_FILL, BAND_LINE, weight=0.75)
        d.box(LEFT_X, y, TAB_W, h, TAB, lines=[line(f'{number}  {name}', 11, True, '#FFFFFF'),
                                               line(what, 9, False, TAB_SOFT)])
        body_x, body_w = LEFT_X + TAB_W, LEFT_W - TAB_W
        if len(rows) == 1:
            _row(d, rows[0][1], body_x, body_w, y + h / 2)
        else:
            ry = y + 0.1
            for caption, items in rows:
                d.text(body_x + 0.2, ry, 6, 0.22, [line(caption, 9, True, SOFT)])
                _row(d, items, body_x, body_w, ry + 0.32 + BOX_H / 2)
                ry += 1.06
        y += h + 0.45

    # The right column: outside services from layer 1's top to layer 3's bottom, the blockchain beside layer 4.
    top, bottom = bands['1'][1], bands['3'][1] + bands['3'][3]
    _column(d, OUTSIDE, top, bottom - top, bands)
    _column(d, CHAIN, bands['4'][1], bands['4'][3], bands)

    for a, b, label, today in LINKS:
        ax, ay, aw, ah = bands[a]
        bx, by, bw, bh = bands[b]
        if ax + aw <= bx:  # b is to the right: a level arrow from a's middle
            yy = ay + ah / 2
            d.arrow(ax + aw, yy, bx, yy, dashed=not today)
            parts = label.split('\n')
            d.text(ax + aw, yy - 0.1 - 0.17 * len(parts), bx - ax - aw, 0.17 * len(parts),
                   [line(p, 8.5, False, SOFT) for p in parts], align='center')
        else:  # b is below: a straight-down arrow in the gap
            xx = (max(ax + (TAB_W if ax == LEFT_X else 0), bx) + min(ax + aw, bx + bw)) / 2
            d.arrow(xx, ay + ah, xx, by, dashed=not today)
            d.text(xx + 0.12, ay + ah, 4, by - ay - ah, [line(label.replace('\n', ' '), 8.5, False, SOFT)])

    _notes(d, y)
    _footer(d, 0.5, PAGE_H - 0.42, 8)
    return d


def _footer(d, x, y, size):
    d.text(x, y, 40, size / 36, [line(
        f'Checked {CHECKED}. Source: docs/architecture.md. Made by docs/architecture/build_diagram.py: edit that '
        'file and run it, rather than editing this drawing.', size, False, FAINT)])


def _row(d, items, body_x, body_w, cy):
    total = len(items) * BOX_W + (len(items) - 1) * GAP
    x = body_x + (body_w - total) / 2
    for name, detail, status, shape in items:
        fill, stroke, dashed = STATUS[status]
        h = STORE_H if shape == 'store' else BOX_H
        d.box(x, cy - h / 2, BOX_W, h, fill, stroke, dashed, rounding=0.06 if shape == 'box' else 0,
              lines=item_lines(name, detail, BOX_W - 0.16), store=shape == 'store')
        x += BOX_W + GAP


def _column(d, layer, y, h, bands):
    number, name, what, items = layer
    head = 0.5 if what else 0.36
    bands[number] = (RIGHT_X, y, RIGHT_W, h)
    d.box(RIGHT_X, y, RIGHT_W, h, BAND_FILL, BAND_LINE, weight=0.75)
    d.box(RIGHT_X, y, RIGHT_W, head, TAB, lines=[line(f'{number}  {name}', 11, True, '#FFFFFF')]
          + ([line(what, 9, False, TAB_SOFT)] if what else []))
    w = RIGHT_W - 0.4
    body_top, body_h = y + head + 0.12, h - head - 0.24
    box_h = 0.6 if len(items) > 1 else min(0.72, body_h)
    gap = (body_h - len(items) * box_h) / max(1, len(items) - 1) if len(items) > 1 else 0
    by = body_top + (0 if len(items) > 1 else (body_h - box_h) / 2)
    for item_name, detail, status, shape in items:
        fill, stroke, dashed = STATUS[status]
        d.box(RIGHT_X + 0.2, by, w, box_h, fill, stroke, dashed, rounding=0.06 if shape == 'box' else 0,
              lines=item_lines(item_name, detail, w - 0.2), store=shape == 'store')
        by += box_h + gap


def _status_key(d, x, y, size=9.0, step=0.3, swatch=(0.42, 0.2)):
    rows = [(BUILT, 'Built and working'), (PARTLY, 'Partly built, or set up but not used yet'),
            (PLANNED, 'Planned')]
    for i, (status, label) in enumerate(rows):
        fill, stroke, dashed = STATUS[status]
        ry = y + i * step
        d.box(x, ry, swatch[0], swatch[1], fill, stroke, dashed, rounding=0.03)
        d.text(x + swatch[0] + 0.13, ry + swatch[1] / 2 - 0.12, 4.5, 0.24, [line(label, size, False, INK)])


def _notes(d, y):
    y += 0.05
    # Legend
    d.box(0.5, y, 4.3, 1.75, '#FFFFFF', BAND_LINE, weight=0.75)
    d.text(0.7, y + 0.12, 3, 0.22, [line('LEGEND', 9, True, SOFT)])
    _status_key(d, 0.75, y + 0.45)
    for i, (dashed, label) in enumerate([(False, 'Happens today'), (True, 'Planned connection')]):
        ry = y + 1.37 + i * 0.27
        d.arrow(0.75, ry, 1.17, ry, dashed=dashed)
        d.text(1.3, ry - 0.12, 3.4, 0.24, [line(label, 9, False, INK)])

    # Where it runs
    d.box(5.2, y, 6.9, 1.75, '#FFFFFF', BAND_LINE, weight=0.75)
    d.text(5.4, y + 0.12, 6, 0.22, [line('WHERE IT RUNS', 9, True, SOFT)])
    ty = y + 0.42
    for head, body in WHERE_IT_RUNS:
        lines = [line(head, 9.5, True, INK)] + wrapped(body, 6.4, 9, False, INK)
        h = 0.16 * len(lines) + 0.04
        d.text(5.4, ty, 6.5, h, lines)
        ty += h + 0.1

    # Three rules
    d.box(RIGHT_X, y, RIGHT_W, 1.75, '#FFFFFF', BAND_LINE, weight=0.75)
    d.text(RIGHT_X + 0.2, y + 0.12, 3, 0.22, [line('THREE RULES', 9, True, SOFT)])
    ty = y + 0.42
    for i, rule in enumerate(RULES, 1):
        lines = wrapped(f'{i}. {rule}', RIGHT_W - 0.45, 9, False, INK)
        h = 0.15 * len(lines) + 0.02
        d.text(RIGHT_X + 0.2, ty, RIGHT_W - 0.35, h, lines)
        ty += h + 0.1


# ==== Page 2 layout ==============================================================================================
OUTER_FILL, OUTER_LINE = '#F4F6F9', '#A9B4C2'
INNER_FILL, INNER_LINE = '#FFFFFF', '#BFC8D3'


def build_detailed():
    d = Drawing(DETAIL_W, DETAIL_H)
    d.pos = {}  # id -> (x, y, w, h) of every group and item, for FLOWS
    d.text(1.0, 0.5, 24, 0.7, [line('Osprey: detailed architecture', 34, True, INK)])
    d.text(1.0, 1.3, 24, 0.75, [
        line('Every part of the system, grouped, with what flows between them. Zoom in to read it.', 14, False, SOFT),
        line("Testnet alpha: pretend money at live prices, except the owner's own real money (stocks on Alpaca, crypto "
             'on Base mainnet). The overview is on the Layers page.', 14, False, SOFT)])
    _detail_legend(d, 25.5, 0.35, 21.5, 1.7)

    children = {}
    for g in GROUPS:
        children.setdefault(g[1], []).append(g)
    known = {g[0] for g in GROUPS} | {None}
    for parent in children:
        if parent not in known:
            raise SystemExit(f'GROUPS: unknown parent {parent!r}')
    for g in children[None]:
        _group(d, g, children, 0)

    labels = []
    for src, dst, kind, label, status, via, both, at in FLOWS:
        points = _route(d.pos, src, dst, via)
        color = KINDS[kind][0]
        d.path(points, color, dashed=status != BUILT, both=both, weight=1.75)
        if label:
            labels.append((at or _longest_middle(points), label, color))
    for (cx, cy), label, color in labels:  # after every line, so labels sit on top
        parts = label.split('\n')
        w = max(text_width(p, 9.5) for p in parts) + 0.22
        h = 0.17 * len(parts) + 0.08
        d.box(cx - w / 2, cy - h / 2, w, h, '#FFFFFF', lines=[line(p, 9.5, False, color) for p in parts])

    _footer(d, 1.0, DETAIL_H - 0.6, 11)
    return d


def _group(d, g, children, depth):
    gid, _, title, subtitle, (x, y, w, h), columns, items = g
    d.pos[gid] = (x, y, w, h)
    d.begin_group(title, x, y, w, h)
    if depth == 0:  # a page-level box: a dark tab with the title, the subtitle beside it
        d.box(x, y, w, h, OUTER_FILL, OUTER_LINE, weight=1.5)
        tab_w = text_width(title, 15, True) * 1.12 + 0.45
        d.box(x, y, tab_w, 0.5, TAB, lines=[line(title, 15, True, '#FFFFFF')])
        if subtitle:
            sub = wrapped(subtitle, w - tab_w - 0.4, 11, False, SOFT)
            d.text(x + tab_w + 0.15, y + 0.02, w - tab_w - 0.25, 0.46, sub)
        top, pad, gap = y + 0.75, 0.25, 0.25
    else:  # a box inside a group: the title and subtitle on one line, or two when it is long
        d.box(x, y, w, h, INNER_FILL, INNER_LINE, weight=1.0, rounding=0.08)
        title_w = text_width(title, 12.5, True) * 1.05 + 0.1
        if subtitle and title_w + text_width(subtitle, 10) + 0.3 < w:
            d.text(x + 0.12, y + 0.08, title_w, 0.3, [line(title, 12.5, True, INK)])
            d.text(x + 0.12 + title_w, y + 0.1, w - title_w - 0.2, 0.28, [line(subtitle, 10, False, SOFT)])
            top = y + 0.5
        else:
            d.text(x + 0.12, y + 0.08, w - 0.2, 0.5 if subtitle else 0.3,
                   [line(title, 12.5, True, INK)] + (wrapped(subtitle, w - 0.3, 10, False, SOFT) if subtitle else []))
            top = y + (0.72 if subtitle else 0.5)
        pad, gap = 0.15, 0.2
    if items:
        _grid(d, items, columns, x + pad, top, w - 2 * pad, y + h - pad - top, gap)
    for child in children.get(gid, []):
        cx, cy, cw, ch = child[4]
        if cx < x or cy < y or cx + cw > x + w or cy + ch > y + h:
            d.warnings.append(f'group {child[0]!r} is not inside {gid!r}')
        _group(d, child, children, depth + 1)
    d.end_group()


def _grid(d, items, columns, x, y, w, h, gap):
    rows = math.ceil(len(items) / columns)
    item_w = (w - (columns - 1) * gap) / columns
    item_h = min(1.4 if all(i[4] for i in items) else 1.15, (h - (rows - 1) * gap) / rows)
    y += (h - rows * item_h - (rows - 1) * gap) / 2
    for n, (iid, name, detail, status, store) in enumerate(items):
        if iid in d.pos:
            raise SystemExit(f'GROUPS: the id {iid!r} is used twice')
        ix, iy = x + (n % columns) * (item_w + gap), y + (n // columns) * (item_h + gap)
        d.pos[iid] = (ix, iy, item_w, item_h)
        fill, stroke, dashed = STATUS[status]
        d.box(ix, iy, item_w, item_h, fill, stroke, dashed, weight=1.25, rounding=0 if store else 0.07,
              lines=item_lines(name, detail, item_w - 0.24, 13, 10.5), store=store, name=iid)


def _parse(pos, spec):
    """'id:side' or 'id:side:fraction' -> (the box, the side, the fraction or None)."""
    iid, side, *frac = spec.split(':')
    if iid not in pos:
        raise SystemExit(f'FLOWS: unknown id {iid!r} in {spec!r}')
    if side not in ('top', 'bottom', 'left', 'right'):
        raise SystemExit(f'FLOWS: the side in {spec!r} must be top, bottom, left or right')
    return pos[iid], side, float(frac[0]) if frac else None


def _point(box, side, f):
    x, y, w, h = box
    return {'top': (x + w * f, y), 'bottom': (x + w * f, y + h), 'left': (x, y + h * f), 'right': (x + w, y + h * f)}[side]


def _route(pos, src, dst, via):
    """The corners of an arrow: out of src's side, a turn at each value in via, then into dst's side. Without a
    fraction, an end lines up with the other one when the arrow can go straight in."""
    sb, s_side, s_f = _parse(pos, src)
    eb, e_side, e_f = _parse(pos, dst)
    vertical = s_side in ('top', 'bottom')  # is the next stretch up or down?
    if not via and s_f is None and e_f is None and vertical == (e_side in ('top', 'bottom')):
        a, n = (0, 2) if vertical else (1, 3)  # facing sides: straight across the middle of their overlap
        lo, hi = max(sb[a], eb[a]), min(sb[a] + sb[n], eb[a] + eb[n])
        if hi - lo > 0.3:
            s_f, e_f = ((lo + hi) / 2 - sb[a]) / sb[n], ((lo + hi) / 2 - eb[a]) / eb[n]
    pts = [_point(sb, s_side, 0.5 if s_f is None else s_f)]
    for v in via:
        px, py = pts[-1]
        pts.append((px, v) if vertical else (v, py))
        vertical = not vertical
    px, py = pts[-1]
    x, y, w, h = eb
    into_vertical = e_side in ('top', 'bottom')
    if e_f is None:
        if into_vertical and vertical and x + 0.15 < px < x + w - 0.15:
            e_f = (px - x) / w
        elif not into_vertical and not vertical and y + 0.15 < py < y + h - 0.15:
            e_f = (py - y) / h
        else:
            e_f = 0.5
    ex, ey = _point(eb, e_side, e_f)
    if into_vertical:
        if not vertical:
            pts.append((ex, py))
        elif abs(px - ex) > 1e-6:
            pts += [(px, (py + ey) / 2), (ex, (py + ey) / 2)]
    else:
        if vertical:
            pts.append((px, ey))
        elif abs(py - ey) > 1e-6:
            pts += [((px + ex) / 2, py), ((px + ex) / 2, ey)]
    pts.append((ex, ey))
    out = [pts[0]]
    for p in pts[1:]:  # drop repeated points and points in the middle of a straight stretch
        if math.dist(p, out[-1]) < 1e-6:
            continue
        if len(out) >= 2 and _collinear(out[-2], out[-1], p):
            out[-1] = p
        else:
            out.append(p)
    return out


def _collinear(a, b, c):
    return abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) < 1e-9


def _longest_middle(points):
    a, b = max(zip(points, points[1:]), key=lambda s: math.dist(*s))
    return (a[0] + b[0]) / 2, (a[1] + b[1]) / 2


def _detail_legend(d, x, y, w, h):
    d.box(x, y, w, h, '#FFFFFF', BAND_LINE, weight=1.0)
    d.text(x + 0.25, y + 0.15, 5, 0.3, [line('BOXES', 11, True, SOFT)])
    _status_key(d, x + 0.3, y + 0.55, 11, 0.36, (0.55, 0.25))
    kx = x + 6.4
    d.text(kx, y + 0.15, 6, 0.3, [line('ARROWS: WHAT FLOWS', 11, True, SOFT)])
    for i, (color, label) in enumerate(KINDS.values()):
        ry = y + 0.6 + i * 0.24
        d.path([(kx, ry), (kx + 0.7, ry)], color, weight=1.75)
        d.text(kx + 0.85, ry - 0.13, 5, 0.26, [line(label, 11, False, INK)])
    sx = x + 13.6
    d.text(sx, y + 0.15, 6, 0.3, [line('ARROWS: WHEN', 11, True, SOFT)])
    for i, (dashed, label) in enumerate([(False, 'Happens today'), (True, 'Planned')]):
        ry = y + 0.6 + i * 0.27
        d.path([(sx, ry), (sx + 0.7, ry)], ARROW, dashed=dashed, weight=1.75)
        d.text(sx + 0.85, ry - 0.13, 3, 0.26, [line(label, 11, False, INK)])
    d.text(sx, y + 1.08, w - (sx - x) - 0.25, 0.5, wrapped(
        'Each titled box is a Visio group: click it to select it, drag it to move it as one piece.',
        w - (sx - x) - 0.4, 10.5, False, SOFT))


# ==== Visio XML ==================================================================================================
NS = ("xmlns='http://schemas.microsoft.com/office/visio/2012/main' "
      "xmlns:r='http://schemas.openxmlformats.org/officeDocument/2006/relationships' xml:space='preserve'")


def _attr(text):
    """Text for an attribute in single quotes."""
    return escape(str(text), {"'": '&apos;'})


def _cell(name, value, formula=None):
    if isinstance(value, float):
        value = f'{value:.6f}'.rstrip('0').rstrip('.') if abs(value) >= 5e-7 else '0'
    f = f" F='{_attr(formula)}'" if formula else ''
    return f"<Cell N='{name}' V='{_attr(value)}'{f}/>"


def _row_xml(kind, ix, **cells):
    return f"<Row T='{kind}' IX='{ix}'>" + ''.join(_cell(k, *v) if isinstance(v, tuple) else _cell(k, v)
                                                  for k, v in cells.items()) + '</Row>'


def _vshape(sid, name, pin_x, pin_y, w, h, fill, line_color, dashed, weight, rounding, lines, align, e):
    c = [_cell('PinX', pin_x), _cell('PinY', pin_y), _cell('Width', w), _cell('Height', h),
         _cell('LocPinX', w / 2, 'Width*0.5'), _cell('LocPinY', h / 2, 'Height*0.5'), _cell('Angle', 0)]
    if fill:
        c += [_cell('FillForegnd', fill), _cell('FillBkgnd', fill), _cell('FillPattern', 1)]
    else:
        c += [_cell('FillPattern', 0)]
    if line_color:
        c += [_cell('LineColor', line_color), _cell('LinePattern', 2 if dashed else 1),
              _cell('LineWeight', weight / 72)]
    else:
        c += [_cell('LinePattern', 0)]
    c += [_cell('Rounding', rounding), _cell('VerticalAlign', 1), _cell('LeftMargin', 0.06),
          _cell('RightMargin', 0.06), _cell('TopMargin', 0.02 + 2 * e), _cell('BottomMargin', 0.02)]
    sections = ''
    if fill or line_color:
        if e:  # a cylinder: body with the bottom arc and the back of the top, then the front of the top
            ef, d_ratio = e / h, (w / 2) / e
            sections += ("<Section N='Geometry' IX='0'>" + _cell('NoFill', 0) + _cell('NoLine', 0)
                         + _cell('NoShow', 0) + _cell('NoSnap', 0)
                         + _row_xml('MoveTo', 1, X=(0, 'Width*0'), Y=(h - e, f'Height*{1 - ef:.6f}'))
                         + _row_xml('LineTo', 2, X=(0, 'Width*0'), Y=(e, f'Height*{ef:.6f}'))
                         + _row_xml('EllipticalArcTo', 3, X=(w, 'Width*1'), Y=(e, f'Height*{ef:.6f}'),
                                    A=(w / 2, 'Width*0.5'), B=(0, 'Height*0'), C=0,
                                    D=(d_ratio, f'Width*0.5/(Height*{ef:.6f})'))
                         + _row_xml('LineTo', 4, X=(w, 'Width*1'), Y=(h - e, f'Height*{1 - ef:.6f}'))
                         + _row_xml('EllipticalArcTo', 5, X=(0, 'Width*0'), Y=(h - e, f'Height*{1 - ef:.6f}'),
                                    A=(w / 2, 'Width*0.5'), B=(h, 'Height*1'), C=0,
                                    D=(d_ratio, f'Width*0.5/(Height*{ef:.6f})'))
                         + '</Section>'
                         + "<Section N='Geometry' IX='1'>" + _cell('NoFill', 1) + _cell('NoLine', 0)
                         + _cell('NoShow', 0) + _cell('NoSnap', 0)
                         + _row_xml('MoveTo', 1, X=(0, 'Width*0'), Y=(h - e, f'Height*{1 - ef:.6f}'))
                         + _row_xml('EllipticalArcTo', 2, X=(w, 'Width*1'), Y=(h - e, f'Height*{1 - ef:.6f}'),
                                    A=(w / 2, 'Width*0.5'), B=(h - 2 * e, f'Height*{1 - 2 * ef:.6f}'), C=0,
                                    D=(d_ratio, f'Width*0.5/(Height*{ef:.6f})'))
                         + '</Section>')
        else:
            corners = [(0, 0), (1, 0), (1, 1), (0, 1), (0, 0)]
            sections += ("<Section N='Geometry' IX='0'>" + _cell('NoFill', 0) + _cell('NoLine', 0)
                         + _cell('NoShow', 0) + _cell('NoSnap', 0)
                         + ''.join(_row_xml('MoveTo' if i == 0 else 'LineTo', i + 1, X=(w * a, f'Width*{a}'),
                                            Y=(h * b, f'Height*{b}')) for i, (a, b) in enumerate(corners))
                         + '</Section>')
    text = ''
    if lines:
        sections += "<Section N='Character'>" + ''.join(
            f"<Row IX='{i}'>" + _cell('Font', FONT) + _cell('Color', color) + _cell('Style', 1 if bold else 0)
            + _cell('Size', size / 72) + '</Row>' for i, (_, size, bold, color) in enumerate(lines)) + '</Section>'
        sections += ("<Section N='Paragraph'><Row IX='0'>"
                     + _cell('HorzAlign', {'left': 0, 'center': 1, 'right': 2}[align]) + _cell('SpLine', -1.15)
                     + '</Row></Section>')
        text = '<Text>' + '\n'.join(f"<cp IX='{i}'/>{escape(t)}" for i, (t, *_) in enumerate(lines)) + '</Text>'
    return (f"<Shape ID='{sid}' NameU='{_attr(name)}' Name='{_attr(name)}' Type='Shape' LineStyle='0' "
            f"FillStyle='0' TextStyle='0'>" + ''.join(c) + sections + text + '</Shape>')


def _vgroup(sid, name, pin_x, pin_y, w, h, shapes):
    """A Visio group: its members' positions are measured from the group's bottom-left corner."""
    cells = [_cell('PinX', pin_x), _cell('PinY', pin_y), _cell('Width', w), _cell('Height', h),
             _cell('LocPinX', w / 2, 'Width*0.5'), _cell('LocPinY', h / 2, 'Height*0.5'), _cell('Angle', 0)]
    return (f"<Shape ID='{sid}' NameU='{_attr(name)}' Name='{_attr(name)}' Type='Group' LineStyle='0' "
            f"FillStyle='0' TextStyle='0'>" + ''.join(cells) + '<Shapes>' + ''.join(shapes) + '</Shapes></Shape>')


def _varrow(sid, pts, color, dashed, both, weight):
    """A 1-D line from the first point to the last, through the others. Its geometry is measured along the line
    from its start, as Visio does for lines."""
    (bx, by), (ex, ey) = pts[0], pts[-1]
    length, angle = math.hypot(ex - bx, ey - by), math.atan2(ey - by, ex - bx)
    cos, sin = math.cos(angle), math.sin(angle)
    local = [((x - bx) * cos + (y - by) * sin, -(x - bx) * sin + (y - by) * cos) for x, y in pts]
    cells = [
        _cell('PinX', (bx + ex) / 2, '(BeginX+EndX)/2'), _cell('PinY', (by + ey) / 2, '(BeginY+EndY)/2'),
        _cell('Width', length, 'SQRT((EndX-BeginX)^2+(EndY-BeginY)^2)'), _cell('Height', 0),
        _cell('LocPinX', length / 2, 'Width*0.5'), _cell('LocPinY', 0, 'Height*0.5'),
        _cell('Angle', angle, 'ATAN2(EndY-BeginY,EndX-BeginX)'),
        _cell('BeginX', bx), _cell('BeginY', by), _cell('EndX', ex), _cell('EndY', ey),
        _cell('FillPattern', 0), _cell('LineColor', color), _cell('LinePattern', 2 if dashed else 1),
        _cell('LineWeight', weight / 72), _cell('EndArrow', 4), _cell('EndArrowSize', 2),
    ] + ([_cell('BeginArrow', 4), _cell('BeginArrowSize', 2)] if both else [])
    if len(pts) == 2:  # a straight line keeps Visio's own formulas, so dragging an end works
        rows = (_row_xml('MoveTo', 1, X=(0, 'Width*0'), Y=(0, 'Height*0'))
                + _row_xml('LineTo', 2, X=(length, 'Width*1'), Y=(0, 'Height*0')))
    else:
        rows = ''.join(_row_xml('MoveTo' if i == 0 else 'LineTo', i + 1, X=lx, Y=ly) for i, (lx, ly) in enumerate(local))
    geometry = ("<Section N='Geometry' IX='0'>" + _cell('NoFill', 1) + _cell('NoLine', 0) + _cell('NoShow', 0)
                + _cell('NoSnap', 0) + rows + '</Section>')
    return (f"<Shape ID='{sid}' NameU='Arrow{sid}' Name='Arrow{sid}' Type='Shape' LineStyle='0' FillStyle='0' "
            f"TextStyle='0'>" + ''.join(cells) + geometry + '</Shape>')


def write_vsdx(pages, path):
    """pages: [(name, Drawing)], written as page1.xml, page2.xml, ..."""
    xml = "<?xml version='1.0' encoding='utf-8' ?>\n"
    pkg = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    rels = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"'
    no_style = (HERE / 'visio-no-style.xml').read_text().strip()
    first = pages[0][1]
    parts = {
        '[Content_Types].xml': pkg
        + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/visio/document.xml" ContentType="application/vnd.ms-visio.drawing.main+xml"/>'
        '<Override PartName="/visio/pages/pages.xml" ContentType="application/vnd.ms-visio.pages+xml"/>'
        + ''.join(f'<Override PartName="/visio/pages/page{n}.xml" ContentType="application/vnd.ms-visio.page+xml"/>'
                  for n in range(1, len(pages) + 1))
        + '<Override PartName="/visio/windows.xml" ContentType="application/vnd.ms-visio.windows+xml"/>'
        '<Override PartName="/docProps/core.xml" '
        'ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
        '<Override PartName="/docProps/app.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>',
        '_rels/.rels': pkg + f'<Relationships {rels}>'
        '<Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" '
        'Target="visio/document.xml"/>'
        '<Relationship Id="rId2" '
        'Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" '
        'Target="docProps/core.xml"/>'
        '<Relationship Id="rId3" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" '
        'Target="docProps/app.xml"/></Relationships>',
        'docProps/core.xml': pkg
        + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
        'xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Osprey: system architecture</dc:title>'
        '</cp:coreProperties>',
        'docProps/app.xml': pkg
        + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">'
        '<Application>Microsoft Visio</Application><Template></Template></Properties>',
        'visio/_rels/document.xml.rels': pkg + f'<Relationships {rels}>'
        '<Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" '
        'Target="pages/pages.xml"/>'
        '<Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/windows" '
        'Target="windows.xml"/></Relationships>',
        'visio/document.xml': xml + f'<VisioDocument {NS}>'
        "<DocumentSettings TopPage='0' DefaultTextStyle='0' DefaultLineStyle='0' DefaultFillStyle='0' "
        "DefaultGuideStyle='0'><GlueSettings>9</GlueSettings><SnapSettings>65847</SnapSettings>"
        '<SnapExtensions>34</SnapExtensions><SnapAngles/><DynamicGridEnabled>1</DynamicGridEnabled>'
        '<ProtectStyles>0</ProtectStyles><ProtectShapes>0</ProtectShapes><ProtectMasters>0</ProtectMasters>'
        '<ProtectBkgnds>0</ProtectBkgnds></DocumentSettings>'
        f"<Colors/><FaceNames><FaceName NameU='{FONT}'/></FaceNames>"
        f'<StyleSheets>{no_style}</StyleSheets>'
        "<DocumentSheet NameU='TheDoc' Name='TheDoc' LineStyle='0' FillStyle='0' TextStyle='0'>"
        + _cell('DocLangID', 'en-US') + '</DocumentSheet></VisioDocument>',
        'visio/windows.xml': xml + f"<Windows ClientWidth='1600' ClientHeight='900' {NS}>"
        "<Window ID='0' WindowType='Drawing' WindowState='1073741824' ContainerType='Page' Page='0' "
        f"ViewScale='-1' ViewCenterX='{first.page_w / 2}' ViewCenterY='{first.page_h / 2}'><ShowRulers>1</ShowRulers>"
        '<ShowGrid>0</ShowGrid><ShowPageBreaks>0</ShowPageBreaks><ShowGuides>1</ShowGuides>'
        '<ShowConnectionPoints>1</ShowConnectionPoints></Window></Windows>',
        'visio/pages/_rels/pages.xml.rels': pkg + f'<Relationships {rels}>'
        + ''.join(f'<Relationship Id="rId{n}" Type="http://schemas.microsoft.com/visio/2010/relationships/page" '
                  f'Target="page{n}.xml"/>' for n in range(1, len(pages) + 1)) + '</Relationships>',
        'visio/pages/pages.xml': xml + f'<Pages {NS}>' + ''.join(
            f"<Page ID='{n - 1}' NameU='{name}' Name='{name}' ViewScale='-1' ViewCenterX='{d.page_w / 2}' "
            f"ViewCenterY='{d.page_h / 2}'><PageSheet LineStyle='0' FillStyle='0' TextStyle='0'>"
            + _cell('PageWidth', d.page_w) + _cell('PageHeight', d.page_h) + "<Cell N='PageScale' V='1' U='IN'/>"
            + "<Cell N='DrawingScale' V='1' U='IN'/>" + _cell('DrawingSizeType', 3) + _cell('DrawingScaleType', 0)
            + _cell('PrintPageOrientation', 2) + f"</PageSheet><Rel r:id='rId{n}'/></Page>"
            for n, (name, d) in enumerate(pages, 1)) + '</Pages>',
    }
    for n, (_, d) in enumerate(pages, 1):
        parts[f'visio/pages/page{n}.xml'] = xml + f'<PageContents {NS}><Shapes>' + ''.join(d.shapes) \
            + '</Shapes></PageContents>'
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        for name in ['[Content_Types].xml'] + [n for n in parts if n != '[Content_Types].xml']:
            z.writestr(zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0)), parts[name], zipfile.ZIP_DEFLATED)


# ==== SVG preview ================================================================================================
def _px(inches):
    return inches * 96


def _svg_text(x, y, w, h, lines, align):
    if not lines:
        return ''
    heights = [size * 1.18 / 72 for _, size, _, _ in lines]
    ty = y + (h - sum(heights)) / 2
    anchor, tx = {'left': ('start', x + 0.06), 'center': ('middle', x + w / 2), 'right': ('end', x + w - 0.06)}[align]
    out = []
    for (text, size, bold, color), lh in zip(lines, heights):
        ty += lh
        out.append(f'<text x="{_px(tx):.1f}" y="{_px(ty - lh * 0.24):.1f}" font-size="{size * 4 / 3:.1f}" '
                   f'font-weight="{700 if bold else 400}" fill="{color}" text-anchor="{anchor}">{escape(text)}</text>')
    return ''.join(out)


def write_svg(d, path):
    W, H = _px(d.page_w), _px(d.page_h)
    markers = ''.join(
        f'<marker id="head{c[1:]}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" '
        f'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="{c}"/></marker>' for c in sorted(d.colors))
    path.write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W:.0f} {H:.0f}" width="{W:.0f}" height="{H:.0f}" '
        f'font-family="{FONT}, Carlito, \'Segoe UI\', Arial, sans-serif"><defs>{markers}</defs>'
        f'<rect width="{W:.0f}" height="{H:.0f}" fill="#FFFFFF"/>' + ''.join(d.svg) + '</svg>\n')


if __name__ == '__main__':
    layers, detailed = build_layers(), build_detailed()
    write_vsdx([('Layers', layers), ('Detailed', detailed)], HERE / 'osprey-architecture.vsdx')
    write_svg(layers, HERE / 'osprey-architecture.svg')
    write_svg(detailed, HERE / 'osprey-architecture-detailed.svg')
    for warning in layers.warnings + detailed.warnings:
        print('Warning:', warning)
    print('Wrote osprey-architecture.vsdx, osprey-architecture.svg and osprey-architecture-detailed.svg')
