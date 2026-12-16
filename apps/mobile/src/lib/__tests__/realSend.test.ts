import { REAL_CHAIN_ID } from '@osprey/shared';

import type { EthereumProvider, Hex } from '../chain';
import { checkRealSend, guardRealTransfer, NOT_MAINNET, REAL_USDC, realSendErrorMessage, sendRealUsdc, WRONG_WALLET, type RealSendInput } from '../realSend';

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
  it('sends only USDC on Base mainnet', () => {
    expect(REAL_CHAIN_ID).toBe(8453);
    expect(REAL_USDC).toMatchObject({ coin: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 });
  });

  it('turns a good address and amount into USDC units', () => {
    expect(checkRealSend(input({ amount: '2.5' }))).toEqual({ to: THEM, units: 2_500_000n, toError: null, amountError: null, blocked: null, warning: null });
    expect(checkRealSend(input({ amount: '1,000.25', balance: 2000, freeCash: 2000 })).units).toBe(1_000_250_000n);
  });

  it('blocks the send until the wallet is the one the books follow and nothing is on its way', () => {
    expect(checkRealSend(input({ from: null })).blocked).toMatch(/still loading/);
    expect(checkRealSend(input({ bookAddress: null })).blocked).toMatch(/Turn on real money/);
    expect(checkRealSend(input({ bookAddress: THEM, to: '0x3333333333333333333333333333333333333333' })).blocked).toBe(WRONG_WALLET);
    expect(checkRealSend(input({ bookAddress: ME.toUpperCase().replace('0X', '0x') })).blocked).toBeNull();
    expect(checkRealSend(input({ swapsOnTheirWay: 1 })).blocked).toMatch(/swaps on their way/);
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

  it('refuses amounts that are zero, too precise or more than the wallet holds, and warns past free cash', () => {
    const check = (amount: string, balance: number | null = 50) => checkRealSend(input({ amount, balance }));
    expect(check('0').amountError).toMatch(/above 0/);
    expect(check('.').amountError).toMatch(/above 0/);
    expect(check('-1').amountError).toMatch(/above 0/);
    expect(check('1.1234567').amountError).toMatch(/6 decimals/);
    expect(check('50.000001').amountError).toMatch(/more than the \$50\.00 of USDC/);
    expect(check('5', null).amountError).toMatch(/hasn't read your wallet/);
    expect(check('45')).toMatchObject({ units: 45_000_000n, amountError: null, warning: expect.stringMatching(/more than your free cash/) });
    expect(check('40').warning).toBeNull();
  });

  it('guards the one transfer the app may ask for', () => {
    const ok = { chainId: 8453, token: REAL_USDC.address, to: THEM, units: 1n };
    expect(() => guardRealTransfer(ok)).not.toThrow();
    expect(() => guardRealTransfer({ ...ok, chainId: 84532 })).toThrow(NOT_MAINNET);
    expect(() => guardRealTransfer({ ...ok, chainId: 1 })).toThrow(NOT_MAINNET);
    expect(() => guardRealTransfer({ ...ok, token: WETH })).toThrow(/Only USDC/);
    expect(() => guardRealTransfer({ ...ok, to: '0x0000000000000000000000000000000000000000' })).toThrow(/not a wallet/);
    expect(() => guardRealTransfer({ ...ok, units: 0n })).toThrow(/above 0/);
  });
});

/** A wallet that answers eth_chainId and records what it was asked to send. */
function fakeWallet(chainId: number) {
  const asked: { method: string; params?: unknown }[] = [];
  const provider = {
    request: async ({ method, params }: { method: string; params?: unknown }) => {
      asked.push({ method, params });
      if (method === 'eth_chainId') return `0x${chainId.toString(16)}`;
      if (method === 'eth_sendTransaction') return `0x${'ab'.repeat(32)}`;
      throw new Error(`unexpected ${method}`);
    },
  } as unknown as EthereumProvider;
  return { provider, asked };
}

describe('the real send itself', () => {
  it('refuses a wallet on any chain but Base mainnet before anything is signed', async () => {
    for (const chainId of [84532, 1]) {
      const w = fakeWallet(chainId);
      await expect(sendRealUsdc(w.provider, ME as Hex, THEM as Hex, 1_000_000n)).rejects.toThrow(NOT_MAINNET);
      expect(w.asked.map((a) => a.method)).not.toContain('eth_sendTransaction');
    }
  });

  it('on Base mainnet, asks the wallet for a USDC transfer and nothing else', async () => {
    const w = fakeWallet(8453);
    await expect(sendRealUsdc(w.provider, ME as Hex, THEM as Hex, 1_000_000n)).resolves.toBe(`0x${'ab'.repeat(32)}`);
    const sent = w.asked.filter((a) => a.method === 'eth_sendTransaction');
    expect(sent).toHaveLength(1);
    const [tx] = sent[0].params as { to: string; data: string; value?: string }[];
    expect(tx.to.toLowerCase()).toBe(REAL_USDC.address.toLowerCase());
    expect(tx.data.startsWith('0xa9059cbb')).toBe(true); // transfer(address,uint256)
    expect(tx.data).toContain(THEM.slice(2));
    expect(tx.value === undefined || BigInt(tx.value) === 0n).toBe(true);
  });

  it('explains failures in plain words', () => {
    expect(realSendErrorMessage(new Error(NOT_MAINNET))).toBe(NOT_MAINNET);
    expect(realSendErrorMessage({ code: 4001, message: 'x' })).toMatch(/cancelled/);
    expect(realSendErrorMessage({ shortMessage: 'insufficient funds for gas' })).toMatch(/ETH on Base/);
    expect(realSendErrorMessage({ message: 'https://rpc.example/key-abc failed' })).not.toMatch(/http|key/);
  });
});
