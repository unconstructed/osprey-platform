import { last4Problem, transferAmount, transferStatus, transferTitle } from '../bank';

describe('the pretend bank', () => {
  const t = { id: 't', kind: 'deposit' as const, usd: 500, status: 'pending' as const, createdAt: '2026-11-30T12:00:00Z', completesAt: '2026-11-30T12:00:20Z', completedAt: null };

  it('counts a pending transfer down', () => {
    expect(transferTitle(t)).toBe('Added from bank');
    expect(transferAmount(t)).toBe('+$500.00');
    expect(transferAmount({ ...t, kind: 'withdrawal' })).toBe('−$500.00');
    expect(transferStatus(t, Date.parse('2026-11-30T12:00:06Z'))).toBe('Arrives in 14 s');
    expect(transferStatus(t, Date.parse('2026-11-30T12:00:25Z'))).toBe('Arriving any moment');
  });

  it('says a finished one arrived at a clock time, unlike the countdown', () => {
    const done = { ...t, status: 'completed' as const, completedAt: '2026-11-30T12:00:21Z' };
    expect(transferStatus(done, Date.parse('2026-11-30T12:05:00Z'))).toMatch(/^Arrived at \d\d:\d\d$/);
  });

  it('wants four digits', () => {
    expect(last4Problem('1234')).toBeNull();
    expect(last4Problem('12a4')).not.toBeNull();
    expect(last4Problem('123')).not.toBeNull();
  });
});
