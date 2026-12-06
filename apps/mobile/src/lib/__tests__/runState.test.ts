import type { Permission } from '@osprey/shared';

import { anyNeedsPermission, runState, runText } from '../runState';

const on: Pick<Permission, 'status' | 'allowedCoins'> = { status: 'active', allowedCoins: ['BTC', 'ETH', 'USDC'] };
const off: Pick<Permission, 'status' | 'allowedCoins'> = { status: 'revoked', allowedCoins: ['BTC', 'ETH', 'USDC'] };

describe('whether something automatic can trade now', () => {
  it('says its own pause first, then Pause everything', () => {
    expect(runState({ status: 'paused', mode: 'auto' }, true, off)).toBe('paused');
    expect(runText({ status: 'paused', mode: 'auto' }, true, off, 'Paused by you')).toBe('Paused by you');
    expect(runText({ status: 'active', mode: 'approve' }, true, on)).toBe('Paused with everything');
  });

  it('says Auto-trade is blocked without the permission, or when it misses a coin', () => {
    expect(runText({ status: 'active', mode: 'auto', coins: ['BTC'] }, false, off)).toBe('Blocked: Auto-trade needs the auto-trading permission');
    expect(runText({ status: 'active', mode: 'auto', coins: ['BTC', 'SOL'] }, false, on)).toBe("Partly blocked: the auto-trading permission doesn't cover SOL");
    expect(runText({ status: 'active', mode: 'auto', coins: ['SOL', 'XRP'] }, false, on)).toBe("Blocked: the auto-trading permission doesn't cover SOL, XRP");
    expect(runText({ status: 'active', mode: 'auto', coins: ['BTC'] }, false, on)).toBe('Running');
    expect(runText({ status: 'active', mode: 'approve', coins: ['SOL'] }, false, off)).toBe('Running');
  });

  it("doesn't guess while the permission loads", () => {
    expect(runState({ status: 'active', mode: 'auto' }, false, undefined)).toBe('running');
    expect(anyNeedsPermission([{ status: 'active', mode: 'auto' }], false, undefined)).toBe(false);
    expect(anyNeedsPermission([{ status: 'active', mode: 'approve' }, { status: 'active', mode: 'auto' }], false, off)).toBe(true);
    expect(anyNeedsPermission([{ status: 'active', mode: 'auto' }], true, off)).toBe(false);
  });
});
