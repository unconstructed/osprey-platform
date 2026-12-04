import { balanceOfData, fetchBalances, fromUnits } from '../chain';

describe('Base Sepolia balance reads', () => {
  it('turns hex amounts into coins', () => {
    expect(fromUnits('0xde0b6b3a7640000', 18)).toBe(1); // 1 ETH
    expect(fromUnits('0x1e8480', 6)).toBe(2); // 2 USDC
    expect(fromUnits('0x0', 18)).toBe(0);
    expect(fromUnits('0x', 6)).toBe(0);
    expect(fromUnits('0x7a120', 6)).toBe(0.5);
  });

  it('builds balanceOf call data for an address', () => {
    const data = balanceOfData('0xAbCdEf0000000000000000000000000000001234');
    expect(data).toBe('0x70a08231000000000000000000000000abcdef0000000000000000000000000000001234');
    expect(data).toHaveLength(2 + 8 + 64);
  });
});

describe('fetchBalances', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    jest.useRealTimers();
  });

  it('gives up on a node that never answers, so the balances never load for ever', async () => {
    jest.useFakeTimers();
    const signals: (AbortSignal | undefined)[] = [];
    global.fetch = jest.fn((_url: unknown, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined);
      return new Promise<Response>(() => undefined);
    }) as unknown as typeof fetch;
    const pending = fetchBalances('0xAbCdEf0000000000000000000000000000001234', 10_000);
    const settled = expect(pending).rejects.toThrow('too long');
    jest.advanceTimersByTime(10_000);
    await settled;
    expect(signals).toHaveLength(2);
    expect(signals.every((s) => s?.aborted)).toBe(true);
  });

  it('returns both balances when the node answers in time', async () => {
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      const { method } = JSON.parse(String(init?.body)) as { method: string };
      const result = method === 'eth_getBalance' ? '0xde0b6b3a7640000' : '0x1e8480';
      return { json: async () => ({ result }) };
    }) as unknown as typeof fetch;
    await expect(fetchBalances('0xAbCdEf0000000000000000000000000000001234')).resolves.toEqual({ eth: 1, usdc: 2 });
  });
});
