import { addMoneyBlocked, addMoneyErrorMessage, addMoneyRequest } from '../addMoney';
import { WRONG_WALLET } from '../realSend';

const ME = '0x1111111111111111111111111111111111111aaa';

describe('adding money by bank or card', () => {
  it('asks only for USDC on Base mainnet, to your own wallet, paid in dollars', () => {
    expect(addMoneyRequest(ME)).toEqual({
      destination: { asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', chain: 'eip155:8453', wallet: ME },
      fiat: { source: { assets: ['usd'], defaultAsset: 'usd' }, environment: 'production', defaultAmount: '25' },
    });
  });

  it("refuses a wallet the books don't follow", () => {
    expect(addMoneyBlocked(ME, ME.toUpperCase().replace('0X', '0x'))).toBeNull();
    expect(addMoneyBlocked(ME, '0x2222222222222222222222222222222222222222')).toBe(WRONG_WALLET);
    expect(addMoneyBlocked(ME, null)).toMatch(/Turn on crypto first/);
  });

  it('says nothing when you close the window, and plain words for the rest', () => {
    expect(addMoneyErrorMessage(new Error('User cancelled funding'))).toBeNull();
    expect(addMoneyErrorMessage(new Error('USER_EXITED'))).toBeNull();
    expect(addMoneyErrorMessage(new Error('Existing funding flow in progress'))).toMatch(/already open/);
    expect(addMoneyErrorMessage(new Error('0xdead raw provider error'))).toMatch(/aren't available/);
    expect(addMoneyErrorMessage(undefined)).toMatch(/aren't available/);
  });
});
