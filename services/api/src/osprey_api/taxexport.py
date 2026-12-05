"""GET /api/tax-export.csv: every fill, with FIFO cost basis and gain on sells (per coin, across pools)."""

import csv
import io
from collections import defaultdict, deque
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import Fill, LedgerEntry
from .money import qty_dec

HEADER = ["date", "account", "coin", "side", "quantity", "price_usd", "gross_usd", "fee_usd", "cost_basis_usd",
          "gain_usd", "source", "why"]


def tax_csv(session: Session, user_key: str) -> str:
    out = io.StringIO()
    out.write("# Pretend money only (Osprey testnet alpha). Not for a real tax return.\n")
    w = csv.writer(out)
    w.writerow(HEADER)
    lots: dict[tuple[str, str], deque[list[Decimal]]] = defaultdict(deque)  # (account, coin) -> [qty_e12, cents]
    fills = (select(Fill).join(LedgerEntry, (LedgerEntry.fill_id == Fill.id) & (LedgerEntry.kind == "trade"))
             .where(Fill.user_key == user_key).order_by(LedgerEntry.seq))  # true order, even at the same instant
    for f in session.scalars(fills):
        basis = gain = ""
        book = lots[(f.account_id, f.coin)]
        if f.side == "buy":
            book.append([Decimal(f.qty_e12), Decimal(f.usd_cents)])  # cost includes the fee
        else:
            left, cost = Decimal(f.qty_e12), Decimal(0)
            while left > 0 and book:
                lot_qty, lot_cost = book[0]
                take = min(left, lot_qty)
                part = lot_cost * take / lot_qty
                cost += part
                left -= take
                if take == lot_qty:
                    book.popleft()
                else:
                    book[0] = [lot_qty - take, lot_cost - part]
            cents = int(cost.quantize(Decimal(1), ROUND_HALF_UP))
            basis, gain = f"{cents / 100:.2f}", f"{(f.usd_cents - f.fee_cents - cents) / 100:.2f}"
        w.writerow([f.at.strftime("%Y-%m-%dT%H:%M:%SZ"), f.account_id[:8], f.coin, f.side, f"{qty_dec(f.qty_e12):.12f}",
                    str(f.price), f"{f.usd_cents / 100:.2f}", f"{f.fee_cents / 100:.2f}", basis, gain, f.source,
                    f.why])
    return out.getvalue()
