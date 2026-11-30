"""Ported from apps/mobile/src/lib/__tests__/paper.test.ts: the API fills exactly like the app's Demo."""

from decimal import Decimal

import pytest

from osprey_api.money import FillError, compute_fill, fee_cents, holdings_of, to_cents, value_cents

E12 = 10**12


def test_buy_takes_the_fee_from_the_dollars_spent() -> None:
    m = compute_fill("BTC", "buy", 10_000, Decimal(50_000), 1_000_000, 0)
    assert m.cash_after_cents == 990_000
    assert m.fee_cents == 30
    assert m.qty_e12 == int(Decimal("99.70") / 50_000 * E12)  # 0.001994 BTC
    assert m.held_after_e12 == m.qty_e12


def test_sell_part_pays_out_less_the_fee() -> None:
    a = compute_fill("ETH", "buy", 100_000, Decimal(2000), 1_000_000, 0)
    m = compute_fill("ETH", "sell", 50_000, Decimal(2000), a.cash_after_cents, a.held_after_e12)
    assert m.cash_after_cents == 900_000 + 50_000 - 150
    assert m.held_after_e12 == int(Decimal("0.2485") * E12)


def test_selling_almost_everything_sells_it_all() -> None:
    a = compute_fill("SOL", "buy", 10_000, Decimal(70), 1_000_000, 0)
    held_cents = a.held_after_e12 * 70 * 100 // E12  # floor to the cent, as the app's test does
    m = compute_fill("SOL", "sell", held_cents, Decimal(70), a.cash_after_cents, a.held_after_e12)
    assert m.held_after_e12 == 0
    assert m.qty_e12 == a.held_after_e12


@pytest.mark.parametrize(("side", "usd", "price", "code"), [
    ("buy", 1_000_100, "50000", "not_enough_cash"),
    ("buy", 50, "50000", "too_small"),
    ("sell", 1_000, "50000", "not_enough_coin"),
    ("buy", 1_000, "NaN", "no_price"),
    ("buy", 1_000, "0", "no_price"),
])
def test_refuses_orders_it_cannot_fill(side: str, usd: int, price: str, code: str) -> None:
    with pytest.raises(FillError) as e:
        compute_fill("BTC", side, usd, Decimal(price), 1_000_000, 0)
    assert e.value.code == code
    if code == "not_enough_cash":
        assert e.value.message == "Not enough cash."


def test_rounding_half_up_to_the_cent() -> None:
    assert to_cents("0.005") == 1 and to_cents(1.234) == 123 and to_cents("2.675") == 268
    assert fee_cents(150) == 0 and fee_cents(167) == 1 and fee_cents(10_000) == 30  # 0.45 -> 0, 0.501 -> 1


def test_value_and_holdings() -> None:
    q = {"BTC": E12 // 10, "ETH": 2 * E12}
    prices = {"BTC": Decimal(50_000), "ETH": Decimal(2000)}
    assert value_cents(100_000, q, prices) == 1_000_000
    assert value_cents(100_000, q, {"BTC": Decimal(50_000)}) is None
    assert holdings_of(100_000, q, prices) == [{"coin": "BTC", "valueUsd": 5000.0},
                                               {"coin": "ETH", "valueUsd": 4000.0},
                                               {"coin": "USDC", "valueUsd": 1000.0}]
