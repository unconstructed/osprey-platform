import { checkUsdcSend, NOT_TESTNET, sendErrorMessage, sendTestUsdc, shortAddress, WALLET_LOADING } from '../chain';

const ME = '0x1111111111111111111111111111111111111111';
const THEM = '0x2222222222222222222222222222222222222222';

describe('the send test USDC form', () => {
  it('is not ready, without errors, while empty', () => {
    expect(checkUsdcSend({ to: '', amount: '', from: ME, balance: 10 })).toEqual({
      to: null,
      units: null,
      toError: null,
      amountError: null,
    });
  });

  it('turns a good address and amount into USDC units (6 decimals)', () => {
    const r = checkUsdcSend({ to: ` ${THEM} `, amount: '2.5', from: ME, balance: 10 });
    expect(r).toEqual({ to: THEM, units: 2_500_000n, toError: null, amountError: null });
    expect(checkUsdcSend({ to: THEM, amount: '.25', from: ME, balance: 10 }).units).toBe(250_000n);
    expect(checkUsdcSend({ to: THEM, amount: '10', from: ME, balance: 10 }).units).toBe(10_000_000n);
  });

  it('refuses bad addresses and your own', () => {
    expect(checkUsdcSend({ to: '0x123', amount: '', from: ME, balance: 1 }).toError).toMatch(/isn't a wallet address/);
    expect(checkUsdcSend({ to: 'hello', amount: '', from: ME, balance: 1 }).to).toBeNull();
    expect(checkUsdcSend({ to: ME.toUpperCase().replace('0X', '0x'), amount: '', from: ME, balance: 1 }).toError).toMatch(/own address/);
  });

  it('refuses amounts that are zero, too precise, not numbers or more than the balance', () => {
    const amountError = (amount: string, balance: number | null = 5) => checkUsdcSend({ to: THEM, amount, from: ME, balance }).amountError;
    expect(amountError('0')).toMatch(/above 0/);
    expect(amountError('.')).toMatch(/above 0/);
    expect(amountError('abc')).toMatch(/above 0/);
    expect(amountError('-1')).toMatch(/above 0/);
    expect(amountError('1.1234567')).toMatch(/6 decimals/);
    expect(amountError('5.000001')).toMatch(/more than your 5 test USDC/);
    expect(amountError('5000', null)).toBeNull(); // balance not read yet: the wallet itself refuses
  });

  it('shortens addresses for confirm text', () => {
    expect(shortAddress(THEM)).toBe('0x2222…2222');
    expect(shortAddress('0x12')).toBe('0x12');
  });
});

describe('send failures in plain words', () => {
  it('says when the person cancelled', () => {
    expect(sendErrorMessage({ code: 4001, message: 'x' })).toMatch(/cancelled/);
    expect(sendErrorMessage(new Error('User rejected the request.'))).toMatch(/cancelled/);
  });

  it('says when test ETH for the fee is missing', () => {
    expect(sendErrorMessage({ shortMessage: 'insufficient funds for gas * price + value' })).toMatch(/test ETH/);
  });

  it('keeps the wrong-network message and hides anything else', () => {
    expect(sendErrorMessage(new Error(NOT_TESTNET))).toBe(NOT_TESTNET);
    expect(sendErrorMessage(new Error(WALLET_LOADING))).toBe(WALLET_LOADING);
    const m = sendErrorMessage(new Error('RPC Request failed.\n  at Object.request (stack...)'));
    expect(m).not.toMatch(/stack|RPC/);
    expect(sendErrorMessage(null)).toMatch(/didn't go through/);
  });
});

describe('sendTestUsdc', () => {
  it('refuses to send when the wallet is not on Base Sepolia', async () => {
    const sent: string[] = [];
    const provider = {
      request: async ({ method }: { method: string }) => {
        sent.push(method);
        if (method === 'eth_chainId') return '0x2105'; // Base mainnet (8453)
        throw new Error('should not get here');
      },
    };
    await expect(sendTestUsdc(provider, ME, THEM, 1n)).rejects.toThrow(NOT_TESTNET);
    expect(sent).toEqual(['eth_chainId']);
  });

  it('sends an ERC-20 transfer of test USDC on Base Sepolia', async () => {
    const calls: { method: string; params?: unknown[] }[] = [];
    const provider = {
      request: async (args: { method: string; params?: unknown[] }) => {
        calls.push(args);
        if (args.method === 'eth_chainId') return '0x14a34'; // 84532
        if (args.method === 'eth_sendTransaction') return `0x${'ab'.repeat(32)}`;
        throw new Error(`unexpected ${args.method}`);
      },
    };
    const hash = await sendTestUsdc(provider, ME, THEM, 2_500_000n);
    expect(hash).toBe(`0x${'ab'.repeat(32)}`);
    const tx = calls.find((c) => c.method === 'eth_sendTransaction')?.params?.[0] as { to: string; data: string; from: string };
    expect(tx.to.toLowerCase()).toBe('0x036cbd53842c5426634e7929541ec2318f3dcf7e');
    expect(tx.from.toLowerCase()).toBe(ME);
    // transfer(address,uint256) selector, the recipient, then 2.5 USDC = 2,500,000 = 0x2625a0.
    expect(tx.data.startsWith('0xa9059cbb')).toBe(true);
    expect(tx.data).toContain(THEM.slice(2));
    expect(tx.data.endsWith('2625a0')).toBe(true);
  });
});
