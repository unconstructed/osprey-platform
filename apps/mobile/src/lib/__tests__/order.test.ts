import {
  amountForSide,
  filledCopy,
  maxAmount,
  orderLabel,
  parseAmount,
  previewOrder,
  pulseText,
  receiptLines,
  sanitizeAmount,
  validateOrder,
  type OrderCheck,
} from '../order';
import { newPaperAccount, placeOrder, type Fill } from '../paper';

describe('sanitizeAmount', () => {
  it('keeps digits and the first dot, so extra dots can never make NaN', () => {
    expect(sanitizeAmount('1.2.3')).toBe('1.23');
    expect(sanitizeAmount('..5')).toBe('0.5');
    expect(Number(sanitizeAmount('1.2.3'))).not.toBeNaN();
  });

  it('drops anything that is not a digit, a dot or a comma', () => {
    expect(sanitizeAmount('$1,000')).toBe('1000');
    expect(sanitizeAmount('12a b')).toBe('12');
    expect(sanitizeAmount('-5')).toBe('5');
  });

  it('reads a comma with 1 or 2 digits after it as the decimal point', () => {
    expect(sanitizeAmount('12,5')).toBe('12.5');
    expect(sanitizeAmount('0,99')).toBe('0.99');
    expect(sanitizeAmount('1,000')).toBe('1000');
    expect(sanitizeAmount('1,000.50')).toBe('1000.50');
    expect(sanitizeAmount('1,234,56')).toBe('1234.56');
  });

  it('keeps a comma just typed only where the keypad uses it for decimals', () => {
    expect(sanitizeAmount('12,', ',')).toBe('12.');
    expect(sanitizeAmount('12,', '.')).toBe('12');
    // Typed key by key on a comma keypad: "12," then "12.5", never "125".
    expect(sanitizeAmount(`${sanitizeAmount('12,', ',')}5`, ',')).toBe('12.5');
  });

  it('keeps at most two decimals', () => {
    expect(sanitizeAmount('9.999')).toBe('9.99');
    expect(sanitizeAmount('100.')).toBe('100.');
  });

  it('drops leading zeros but keeps a single zero and "0." while typing', () => {
    expect(sanitizeAmount('005')).toBe('5');
    expect(sanitizeAmount('0')).toBe('0');
    expect(sanitizeAmount('05')).toBe('5');
    expect(sanitizeAmount('.')).toBe('0.');
    expect(sanitizeAmount('')).toBe('');
  });
});

describe('parseAmount', () => {
  it('is null until there is a digit', () => {
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('0.')).toBe(0);
    expect(parseAmount('12.5')).toBe(12.5);
  });
});

const check = (over: Partial<OrderCheck>): OrderCheck => ({
  coin: 'BTC',
  side: 'buy',
  usd: 100,
  cash: 10_000,
  heldQty: 0,
  price: 50_000,
  ...over,
});

describe('validateOrder', () => {
  it('asks for at least $1', () => {
    expect(validateOrder(check({ usd: 0 }))).toBe('Enter $1 or more');
    expect(validateOrder(check({ usd: 0.99 }))).toBe('Enter $1 or more');
    expect(validateOrder(check({ usd: null }))).toBe('Enter $1 or more');
    expect(validateOrder(check({ usd: 1 }))).toBeNull();
  });

  it('caps a buy at the cash', () => {
    expect(validateOrder(check({ usd: 50_000 }))).toBe('Enter up to $10,000.00, your cash');
    expect(validateOrder(check({ usd: 9_900.01, cash: 9_900 }))).toBe('Enter up to $9,900.00, your cash');
    expect(validateOrder(check({ usd: 9_900, cash: 9_900 }))).toBeNull();
    expect(validateOrder(check({ usd: 1, cash: 0.5 }))).toBe('Your cash is under the $1 minimum');
  });

  it('needs something to sell, and caps a sell at what it is worth', () => {
    expect(validateOrder(check({ side: 'sell' }))).toBe('Buy BTC first to sell it');
    expect(validateOrder(check({ side: 'sell', usd: null }))).toBe('Buy BTC first to sell it');
    // 0.002 BTC at $49,850 is $99.70.
    const held = check({ side: 'sell', heldQty: 0.002, price: 49_850 });
    expect(validateOrder({ ...held, usd: 100 })).toBe('You can sell up to $99.70');
    expect(validateOrder({ ...held, usd: 99.7 })).toBeNull();
    expect(validateOrder({ ...held, price: null })).toBeNull();
    expect(validateOrder({ ...held, heldQty: 0.00001 })).toBe('Your BTC is worth under the $1 minimum');
  });

  it('agrees with placeOrder: whatever it passes, placeOrder fills', () => {
    const account = { ...newPaperAccount(new Date('2026-12-04T10:00:00Z')), cash: 9_900, qty: { BTC: 0.002 } };
    const price = 49_850;
    for (const side of ['buy', 'sell'] as const) {
      for (const usd of [1, 50, 99.7, 99.71, 100, 9_900, 9_900.01]) {
        const ok = validateOrder({ coin: 'BTC', side, usd, cash: account.cash, heldQty: account.qty.BTC, price }) === null;
        expect(placeOrder(account, { coin: 'BTC', side, usd }, price, new Date(), 'X').ok).toBe(ok);
      }
    }
  });
});

describe('maxAmount', () => {
  it('is all the cash, or all the coin held, floored to the cent', () => {
    expect(maxAmount({ side: 'buy', cash: 9_900.5, heldQty: 0, price: 1 })).toBe(9_900.5);
    expect(maxAmount({ side: 'sell', cash: 0, heldQty: 0.0019999, price: 50_000 })).toBe(99.99);
    expect(maxAmount({ side: 'sell', cash: 0, heldQty: 0.002, price: null })).toBe(0);
    expect(maxAmount({ side: 'sell', cash: 0, heldQty: 0, price: 50_000 })).toBe(0);
  });

  it('never asks for more than validateOrder allows', () => {
    for (const heldQty of [0.0019999, 0.0123457, 1.23456789]) {
      const price = 49_999.99;
      const usd = maxAmount({ side: 'sell', cash: 0, heldQty, price });
      expect(validateOrder(check({ side: 'sell', usd, heldQty, price }))).toBeNull();
    }
  });
});

describe('amountForSide', () => {
  it('brings an amount down to the most the new side allows', () => {
    // $100 bought leaves $99.70 of the coin, after the fee.
    expect(amountForSide('100', 99.7)).toBe('99.70');
    expect(amountForSide('20000', 9_900)).toBe('9900.00');
  });

  it('keeps an amount that fits, an empty field, and one no amount could fix', () => {
    expect(amountForSide('50', 99.7)).toBe('50');
    expect(amountForSide('99.70', 99.7)).toBe('99.70');
    expect(amountForSide('', 99.7)).toBe('');
    expect(amountForSide('100', 0.5)).toBe('100');
    expect(amountForSide('100', 0)).toBe('100');
  });
});

describe('previewOrder and receiptLines', () => {
  it('takes the 0.3% fee off the dollars, like placeOrder', () => {
    const buy = previewOrder('buy', 100, 50_000);
    expect(buy.fee).toBe(0.3);
    expect(buy.qty).toBeCloseTo(99.7 / 50_000, 12);
    const sell = previewOrder('sell', 100, 50_000);
    expect(sell.getUsd).toBe(99.7);
    expect(sell.qty).toBeCloseTo(0.002, 12);
  });

  it('says what you get and what it costs', () => {
    expect(receiptLines('BTC', 'buy', 100, 51_604.76)).toEqual(['You get ≈ 0.001932 BTC', 'Fee $0.30 · 0.3%']);
    expect(receiptLines('BTC', 'sell', 100, 50_000)).toEqual(['You get $99.70', 'Sells ≈ 0.002 BTC · fee $0.30']);
  });
});

describe('orderLabel', () => {
  it('is a verb and the coin, in 2 words', () => {
    expect(orderLabel('BTC', 'buy')).toBe('Buy BTC');
    expect(orderLabel('ETH', 'sell')).toBe('Sell ETH');
  });
});

describe('filledCopy', () => {
  const fill = (over: Partial<Fill>): Fill => ({
    id: 'A',
    at: '2026-12-04T10:00:00Z',
    coin: 'BTC',
    side: 'buy',
    qty: 0.001932,
    price: 51_604.76,
    usd: 100,
    fee: 0.3,
    ...over,
  });

  it('says what was bought and where the account stands', () => {
    const c = filledCopy(fill({}), { cash: 9_900, heldQty: 0.001932 });
    expect(c.title).toBe('Bought 0.001932 BTC');
    expect(c.insight).toBe('You now hold $99.70 of BTC · cash left $9,900.00');
    expect(c.meta).toBe('At $51,604.76 · fee $0.30');
  });

  it('after a sell, says the cash and what is left (or that nothing is)', () => {
    const some = filledCopy(fill({ side: 'sell', qty: 0.001, price: 50_000 }), { cash: 9_949.85, heldQty: 0.001 });
    expect(some.title).toBe('Sold 0.001 BTC');
    expect(some.insight).toBe('Cash now $9,949.85 · you still hold $50.00 of BTC');
    const none = filledCopy(fill({ side: 'sell', qty: 0.002, price: 50_000 }), { cash: 9_999.7, heldQty: 0 });
    expect(none.insight).toBe('Cash now $9,999.70 · you hold no BTC now');
  });
});

describe('pulseText', () => {
  it('states the market in one line, nothing more', () => {
    expect(pulseText({ up: 3, down: 9, total: 12 })).toBe('9 of 12 coins down today');
    expect(pulseText({ up: 8, down: 4, total: 12 })).toBe('8 of 12 coins up today');
    expect(pulseText({ up: 6, down: 6, total: 12 })).toBe('6 up, 6 down today');
    expect(pulseText({ up: 0, down: 0, total: 12 })).toBe('12 coins flat today');
    expect(pulseText({ up: 0, down: 0, total: 0 })).toBeNull();
  });
});
