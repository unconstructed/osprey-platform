import { describeBuy, describeSchedule, newDraft, recurringCopy, toLocal, toRequest } from '../schedule';

describe('recurring buy schedules', () => {
  it('turn a UTC hour into local time, with the day it falls on', () => {
    expect(toLocal(null, 9, 60)).toEqual({ weekday: null, time: '10:00', dayShift: 0 });
    expect(toLocal(0, 20, 600)).toEqual({ weekday: 1, time: '06:00', dayShift: 1 }); // Monday 20:00 UTC = Tuesday 06:00 at UTC+10
    expect(toLocal(0, 2, -300)).toEqual({ weekday: 6, time: '21:00', dayShift: -1 }); // Monday 02:00 UTC = Sunday 21:00 at UTC-5
    expect(toLocal(null, 9, 330).time).toBe('14:30'); // UTC+5:30
  });

  it('say the schedule in words, UTC and local', () => {
    expect(describeSchedule({ every: 'hour', weekday: null, hourUtc: null }, 60)).toBe('Every hour, on the hour');
    expect(describeSchedule({ every: 'day', weekday: null, hourUtc: 9 }, 0)).toBe('Every day at 09:00 UTC');
    expect(describeSchedule({ every: 'day', weekday: null, hourUtc: 9 }, 60)).toBe('Every day at 09:00 UTC (10:00 your time)');
    expect(describeSchedule({ every: 'week', weekday: 0, hourUtc: 20 }, 600)).toBe('Every Monday at 20:00 UTC (Tuesday 06:00 your time)');
    expect(describeSchedule({ every: 'month', weekday: null, hourUtc: 23 }, 120)).toBe('On the 1st of each month at 23:00 UTC (01:00 on the 2nd your time)');
    expect(describeBuy({ usd: 25, coin: 'BTC' })).toBe('$25 of BTC');
    expect(describeBuy({ usd: 12.5, coin: 'ETH' })).toBe('$12.50 of ETH');
  });

  it('send only the parts of the schedule that apply', () => {
    const d = newDraft();
    expect(toRequest(d)).toEqual({ coin: 'BTC', usd: 25, every: 'week', weekday: 4, hourUtc: 14, mode: 'approve' });
    expect(toRequest({ ...d, every: 'day' })).toMatchObject({ weekday: null, hourUtc: 14 });
    expect(toRequest({ ...d, every: 'hour' })).toMatchObject({ weekday: null, hourUtc: null });
    expect(toRequest({ ...d, amount: '0.50' })).toBeNull();
    expect(toRequest({ ...d, amount: '200000' })).toMatchObject({ usd: 200_000 }); // no limit on amounts (owner, 2026-11-30)
    expect(toRequest({ ...d, amount: '10000001' })).toBeNull(); // over $10,000,000: a typo
  });
});

describe('recurring buy words', () => {
  it('never mix the paper account up with real money', () => {
    const real = Object.values(recurringCopy(false)).join(' ');
    expect(real).not.toMatch(/pretend|0\.3%|demo|paper/i);
    expect(real).toMatch(/Fees are inside the price/);
    expect(real).not.toMatch(/ETH|server/);
    const paper = Object.values(recurringCopy(true)).join(' ');
    expect(paper).not.toMatch(/real money|USDC|ETH|wallet/i);
    expect(paper).toMatch(/Paper money.*0\.3% fee/);
  });
});
