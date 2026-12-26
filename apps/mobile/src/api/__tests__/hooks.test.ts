import { ApiError, currentBook } from '../client';
import { clearApiCacheForTests, invalidate, isInboxNews, resetApiCache, snapshotOf, switchBook, watch } from '../hooks';

// Hoisted above the imports by babel-jest.
jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-crypto', () => ({ randomUUID: () => '11111111-1111-4111-8111-111111111111' }));
jest.mock('../../state/toast', () => ({ useToast: () => ({ show: jest.fn() }) }));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the invalidation bus', () => {
  afterEach(() => clearApiCacheForTests());

  it('fetches when first shown and shares one answer per key', async () => {
    const fn = jest.fn().mockResolvedValue({ cash: 10 });
    const stopA = watch('account', fn, () => undefined);
    const stopB = watch('account', fn, () => undefined);
    await flush();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(snapshotOf('account')).toMatchObject({ data: { cash: 10 }, error: undefined, fetching: false });
    stopA();
    stopB();
  });

  it('refetches shown keys, including keys with parameters, and leaves others alone', async () => {
    const account = jest.fn().mockResolvedValue(1);
    const strategy = jest.fn().mockResolvedValue('dip');
    const rules = jest.fn().mockResolvedValue([]);
    const stops = [watch('account', account, () => undefined), watch('strategy:dip-buy-btc', strategy, () => undefined)];
    const stopRules = watch('rules', rules, () => undefined);
    await flush();
    stopRules(); // rules is no longer shown

    await invalidate('account', 'strategy', 'rules');
    expect(account).toHaveBeenCalledTimes(2);
    expect(strategy).toHaveBeenCalledTimes(2);
    expect(rules).toHaveBeenCalledTimes(1);
    stops.forEach((stop) => stop());
  });

  it('runs again after a request that started before the change', async () => {
    let calls = 0;
    const fn = jest.fn(() => Promise.resolve(++calls));
    const stop = watch('activity', fn, () => undefined); // first request in flight
    await invalidate('activity');
    await flush();
    expect(fn).toHaveBeenCalledTimes(2);
    expect(snapshotOf('activity').data).toBe(2);
    stop();
  });

  it('keeps the data and records the error when a refresh fails', async () => {
    const fn = jest.fn().mockResolvedValueOnce('ok').mockRejectedValueOnce(new ApiError(400, 'nope', 'That did not work.'));
    const notify = jest.fn();
    const stop = watch('approvals', fn, notify);
    await flush();
    await invalidate('approvals');
    expect(snapshotOf('approvals')).toMatchObject({ data: 'ok', error: { code: 'nope', message: 'That did not work.' } });
    expect(notify).toHaveBeenCalled();
    stop();
  });

  it('forgets every answer when the user changes, except the keys kept', async () => {
    let user = 'device';
    const me = jest.fn(() => Promise.resolve(user));
    const account = jest.fn(() => Promise.resolve(`${user} account`));
    const stops = [watch('me', me, () => undefined), watch('account', account, () => undefined)];
    await flush();
    user = 'privy';
    resetApiCache(['me']);
    expect(snapshotOf('me').data).toBe('device');
    expect(snapshotOf('account').data).toBeUndefined();
    await flush();
    expect(snapshotOf('me').data).toBe('privy');
    expect(snapshotOf('account').data).toBe('privy account');
    stops.forEach((stop) => stop());
  });
});

describe('news from the server', () => {
  it('is a newest inbox message not seen before, never the first load', () => {
    expect(isInboxNews(undefined, 'm1')).toBe(false);
    expect(isInboxNews('m1', 'm1')).toBe(false);
    expect(isInboxNews('m1', 'm2')).toBe(true);
    expect(isInboxNews(null, 'm1')).toBe(true); // the first message ever
    expect(isInboxNews('m1', undefined)).toBe(false);
  });
});

describe('one cache per book', () => {
  afterEach(() => clearApiCacheForTests());

  it('keeps each book apart, and each fetch runs in its own book', async () => {
    const books: string[] = [];
    const demo = jest.fn(() => {
      books.push(currentBook());
      return Promise.resolve('demo account');
    });
    const real = jest.fn(() => {
      books.push(currentBook());
      return Promise.resolve('real account');
    });
    const stopDemo = watch('account', demo, () => undefined);
    await flush();
    expect(snapshotOf('account').data).toBe('demo account');

    switchBook('real', { me: 'real me' });
    expect(currentBook()).toBe('real');
    expect(snapshotOf('account', 'own').data).toBeUndefined(); // forgotten on the switch
    expect(snapshotOf('me').data).toBe('real me'); // primed in the new book
    expect(snapshotOf('me', 'own').data).toBeUndefined();
    stopDemo();

    const stopReal = watch('account', real, () => undefined);
    await flush();
    expect(snapshotOf('account').data).toBe('real account');
    expect(snapshotOf('account', 'own').data).toBeUndefined();
    expect(books).toEqual(['own', 'real']);

    // The paper account is a third book, never shown the real one's answers.
    switchBook('paper');
    expect(snapshotOf('account').data).toBeUndefined();
    await flush();
    expect(snapshotOf('account', 'real').data).toBeUndefined();

    switchBook('own');
    expect(snapshotOf('account', 'real').data).toBeUndefined();
    stopReal();
  });

  it("drops an answer that arrives after the switch, so one book's number never shows on another", async () => {
    let finish!: (v: string) => void;
    const slow = jest.fn(() => new Promise<string>((resolve) => (finish = resolve)));
    const stop = watch('account', slow, () => undefined);
    switchBook('real');
    finish('late demo account');
    await flush();
    expect(snapshotOf('account', 'own').data).toBeUndefined();
    expect(snapshotOf('account', 'real').data).toBeUndefined();
    stop();
  });
});

test('an answer asked for by book stays when the app shows another book; the rest are forgotten', async () => {
  clearApiCacheForTests();
  const quiet = () => undefined;
  const stops = [watch('me', async () => 'crypto me', quiet, 'real', true), watch('account', async () => 'own account', quiet)];
  await new Promise((r) => setTimeout(r, 0));
  switchBook('real');
  expect(snapshotOf('me', 'real').data).toBe('crypto me');
  expect(snapshotOf('account', 'own').data).toBeUndefined();
  // Once nothing asks for it by name, it is forgotten like the others.
  stops.forEach((stop) => stop());
  switchBook('own');
  expect(snapshotOf('me', 'real').data).toBeUndefined();
  clearApiCacheForTests();
});
