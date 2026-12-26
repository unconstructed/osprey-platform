import type { Hex } from '../chain';
import { checkRealSend, mostToSend, REAL_USDC, realSendErrorMessage, realTransfer, SEND_FAILED, sendRealUsdc, WRONG_WALLET, type PrivySends, type RealSendInput } from '../realSend';

const ME = '0x1111111111111111111111111111111111111111';
const THEM = '0x2222222222222222222222222222222222222222';
const WETH = '0x4200000000000000000000000000000000000006';

const input = (over: Partial<RealSendInput> = {}): RealSendInput => ({
  to: THEM,
  amount: '10',
  from: ME,
  bookAddress: ME,
  balance: 50,
  freeCash: 40,
  swapsOnTheirWay: 0,
  ...over,
});

describe('sending USDC out of the real wallet', () => {
  it('knows USDC on Base', () => {
    expect(REAL_USDC).toMatchObject({ coin: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 });
  });

  it('turns a good address and amount into USDC units', () => {
    expect(checkRealSend(input({ amount: '2.5' }))).toEqual({ to: THEM, units: 2_500_000n, toError: null, amountError: null, blocked: null, warning: null });
    expect(checkRealSend(input({ amount: '1,000.25', balance: 2000, freeCash: 2000 })).units).toBe(1_000_250_000n);
  });

  it('blocks the send until the wallet is the one the books follow and nothing is on its way', () => {
    expect(checkRealSend(input({ from: null })).blocked).toMatch(/still loading/);
    expect(checkRealSend(input({ bookAddress: null })).blocked).toMatch(/Turn on crypto/);
    expect(checkRealSend(input({ bookAddress: THEM, to: '0x3333333333333333333333333333333333333333' })).blocked).toBe(WRONG_WALLET);
    expect(checkRealSend(input({ bookAddress: ME.toUpperCase().replace('0X', '0x') })).blocked).toBeNull();
    expect(checkRealSend(input({ swapsOnTheirWay: 1 })).blocked).toMatch(/trades on their way/);
  });

  it('refuses addresses where coins are lost', () => {
    const toError = (to: string) => checkRealSend(input({ to })).toError;
    expect(toError('0x123')).toMatch(/isn't a wallet address/);
    expect(toError('0x0000000000000000000000000000000000000000')).toMatch(/lost/);
    expect(toError(REAL_USDC.address)).toMatch(/contract/);
    expect(toError(WETH)).toMatch(/contract/);
    expect(toError(ME)).toMatch(/own address/);
    expect(toError('')).toBeNull();
  });

  it('keeps ten cents for the network fee', () => {
    expect(mostToSend(50)).toBe('49.9');
    expect(mostToSend(0.100001)).toBe('0.000001');
    expect(mostToSend(0.1)).toBe('0');
    expect(mostToSend(0)).toBe('0');
    expect(mostToSend(null)).toBe('0');
    expect(checkRealSend(input({ amount: '49.9', freeCash: 50 }))).toMatchObject({ units: 49_900_000n, amountError: null });
    expect(checkRealSend(input({ amount: '49.900001' })).amountError).toMatch(/most you can send is \$49\.90/);
    expect(checkRealSend(input({ amount: '0.01', balance: 0.05 })).amountError).toMatch(/too little to send/);
  });

  it('refuses amounts that are zero, too precise or more than the wallet can send, and warns past free cash', () => {
    const check = (amount: string, balance: number | null = 50) => checkRealSend(input({ amount, balance }));
    expect(check('0').amountError).toMatch(/above 0/);
    expect(check('.').amountError).toMatch(/above 0/);
    expect(check('-1').amountError).toMatch(/above 0/);
    expect(check('1.1234567').amountError).toMatch(/6 decimals/);
    expect(check('60').amountError).toMatch(/most you can send is \$49\.90/);
    expect(check('5', null).amountError).toMatch(/hasn't read your wallet/);
    expect(check('45')).toMatchObject({ units: 45_000_000n, amountError: null, warning: expect.stringMatching(/more than your free cash/) });
    expect(check('40').warning).toBeNull();
  });

  it('asks for one transfer only: USDC, on Base, to a wallet', () => {
    expect(realTransfer(THEM, 2_500_000n, 'n-1')).toEqual({ source: { asset: 'usdc', chain: 'base', amount: '2.5' }, destination: { address: THEM }, nonce: 'n-1' });
    expect(realTransfer(THEM, 1n, 'n-1').source.amount).toBe('0.000001');
    expect(() => realTransfer('0x0000000000000000000000000000000000000000', 1n, 'n-1')).toThrow(/not a wallet/);
    expect(() => realTransfer('0x123', 1n, 'n-1')).toThrow(/not a wallet/);
    expect(() => realTransfer(THEM, 0n, 'n-1')).toThrow(/above 0/);
  });
});

type Status = Awaited<ReturnType<PrivySends['getAction']>>['status'];
/** Privy, answering with each status in turn (the last one for good; an Error: that look fails), and what it was asked. */
function fakePrivy(...statuses: (Status | Error)[]) {
  const asked: unknown[] = [];
  let i = 0;
  const next = async () => {
    const s = statuses[Math.min(i++, statuses.length - 1)];
    if (s instanceof Error) throw s;
    return { id: 'act-1', status: s };
  };
  const privy: PrivySends = {
    transfer: (walletId, request) => (asked.push(['transfer', walletId, request]), next()),
    getAction: (walletId, actionId) => (asked.push(['look', walletId, actionId]), next()),
  };
  return { privy, asked };
}

describe('the send itself', () => {
  const o = { walletId: 'w-1', to: THEM as Hex, units: 1_000_000n, nonce: 'n-1' };
  const noWait = async () => undefined;

  it('asks once, then waits for Base', async () => {
    const f = fakePrivy('pending', 'pending', new Error('offline'), 'succeeded');
    await expect(sendRealUsdc(f.privy, o, noWait)).resolves.toEqual({ landed: true });
    expect(f.asked[0]).toEqual(['transfer', 'w-1', realTransfer(THEM, 1_000_000n, 'n-1')]);
    expect(f.asked.slice(1)).toEqual(Array(3).fill(['look', 'w-1', 'act-1']));
  });

  it('says it is still on its way after a minute, and that it failed when it did', async () => {
    const slow = fakePrivy('pending');
    await expect(sendRealUsdc(slow.privy, o, noWait)).resolves.toEqual({ landed: false });
    expect(slow.asked).toHaveLength(21);
    for (const end of ['failed', 'rejected'] as const) {
      await expect(sendRealUsdc(fakePrivy('pending', end).privy, o, noWait)).rejects.toThrow(SEND_FAILED);
    }
  });

  it('explains failures in plain words, and says nothing was sent only when that is certain', () => {
    expect(realSendErrorMessage(new Error(SEND_FAILED))).toBe(SEND_FAILED);
    expect(realSendErrorMessage({ code: 4001, message: 'x' })).toMatch(/cancelled/);
    expect(realSendErrorMessage({ status: 400, message: 'Insufficient balance for transfer and fee' })).toMatch(/enough USDC/);
    expect(realSendErrorMessage({ status: 400, message: 'policy rejected' })).toMatch(/nothing was sent/);
    for (const lost of [{ status: 502, message: 'Bad gateway' }, new Error('Failed to fetch'), undefined]) {
      expect(realSendErrorMessage(lost)).toMatch(/may still go/);
    }
    expect(realSendErrorMessage({ message: 'https://rpc.example/key-abc failed' })).not.toMatch(/http|key/);
  });
});
