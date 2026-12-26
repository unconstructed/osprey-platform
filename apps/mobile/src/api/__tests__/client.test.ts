import { ApiError, BOOK_HEADER, bookHeaders, CANT_REACH, parseApiError, resolveApiBase, toApiError } from '../client';

// Hoisted above the imports by babel-jest.
jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-crypto', () => ({ randomUUID: () => '11111111-1111-4111-8111-111111111111' }));

describe('the API base URL', () => {
  it('uses EXPO_PUBLIC_API_URL when set, adding /api to a bare origin', () => {
    expect(resolveApiBase('https://abc.trycloudflare.com/api/', 'ios')).toBe('https://abc.trycloudflare.com/api');
    expect(resolveApiBase(' https://abc.trycloudflare.com ', 'android')).toBe('https://abc.trycloudflare.com/api');
    expect(resolveApiBase('http://10.0.0.5:8000/api', 'web', { origin: 'http://localhost:8081', port: '8081' })).toBe('http://10.0.0.5:8000/api');
  });

  it("on the web, uses the page's own origin, or localhost:8000 from the Expo dev server", () => {
    expect(resolveApiBase(undefined, 'web', { origin: 'http://localhost:8081', port: '8081' })).toBe('http://localhost:8000/api');
    expect(resolveApiBase('', 'web', { origin: 'http://localhost:8000', port: '8000' })).toBe('http://localhost:8000/api');
    expect(resolveApiBase(undefined, 'web', { origin: 'https://osprey.example', port: '' })).toBe('https://osprey.example/api');
  });

  it('has no address on a phone without EXPO_PUBLIC_API_URL', () => {
    expect(resolveApiBase(undefined, 'ios')).toBeNull();
    expect(resolveApiBase('  ', 'android')).toBeNull();
  });
});

describe('API errors', () => {
  it("keep the API's code and customer message", () => {
    const e = parseApiError(400, { error: { code: 'too_small', message: 'The smallest order is $1.' } });
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 400, code: 'too_small', message: 'The smallest order is $1.' });
  });

  it('get a plain message when the body is not the API error shape', () => {
    expect(parseApiError(502, null)).toMatchObject({ status: 502, code: 'server_error' });
    expect(parseApiError(502, 'Bad gateway').message).not.toMatch(/gateway|502/i);
    expect(parseApiError(401, {})).toMatchObject({ code: 'signed_out', message: 'Please sign in again.' });
    expect(parseApiError(404, { detail: 'x' }).code).toBe('not_found');
  });

  it("turn anything else thrown into a plain can't-reach message", () => {
    expect(toApiError(new TypeError('Failed to fetch'))).toMatchObject({ status: 0, code: 'network', message: CANT_REACH });
    const own = new ApiError(400, 'x', 'y');
    expect(toApiError(own)).toBe(own);
  });
});

describe('requests', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    delete process.env.EXPO_PUBLIC_API_URL;
  });

  function loadClient(): typeof import('../client') {
    process.env.EXPO_PUBLIC_API_URL = 'http://api.test/api';
    let client!: typeof import('../client');
    jest.isolateModules(() => {
      client = jest.requireActual('../client');
    });
    return client;
  }

  it('send the device id always, and the Privy token when there is one', async () => {
    const client = loadClient();
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true, pricesUpdatedAt: null }) });
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(client.getHealth()).resolves.toEqual({ ok: true, pricesUpdatedAt: null });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://api.test/api/health');
    expect(init.headers['X-Device-Id']).toBe('11111111-1111-4111-8111-111111111111');
    expect(init.headers.Authorization).toBeUndefined();

    client.setAccessTokenGetter(async () => 'token-abc');
    await client.trade({ coin: 'BTC', side: 'buy', usd: 25 });
    const [url2, init2] = fetchMock.mock.calls[1];
    expect(url2).toBe('http://api.test/api/trades');
    expect(init2.method).toBe('POST');
    expect(init2.headers.Authorization).toBe('Bearer token-abc');
    expect(JSON.parse(init2.body)).toEqual({ coin: 'BTC', side: 'buy', usd: 25 });
  });

  it('throw the API error, or the plain message when the network fails', async () => {
    const client = loadClient();
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: { code: 'prices_offline', message: 'Live prices are offline, so nothing was traded.' } }),
    }) as unknown as typeof fetch;
    await expect(client.trade({ coin: 'ETH', side: 'sell', usd: 5 })).rejects.toMatchObject({
      status: 400,
      code: 'prices_offline',
      message: 'Live prices are offline, so nothing was traded.',
    });

    global.fetch = jest.fn().mockRejectedValue(new TypeError('Network request failed')) as unknown as typeof fetch;
    await expect(client.getMe()).rejects.toMatchObject({ status: 0, code: 'network', message: CANT_REACH });
  });

  it('build query strings and return the tax export as text', async () => {
    const client = loadClient();
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [], text: async () => 'pretend,csv\n' });
    global.fetch = fetchMock as unknown as typeof fetch;
    await client.getActivity({ limit: 20, before: 'a b' });
    await client.getApprovals('pending');
    await client.getAccountHistory('1w');
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      'http://api.test/api/activity?limit=20&before=a%20b',
      'http://api.test/api/approvals?status=pending',
      'http://api.test/api/account/history?range=1w',
    ]);
    await expect(client.getTaxExportCsv()).resolves.toBe('pretend,csv\n');
  });
});

describe('the book header', () => {
  it('is sent only on the real book, and only to the routes the real book has', () => {
    expect(BOOK_HEADER).toBe('X-Osprey-Book');
    for (const path of ['/account', '/trades', '/real-money', '/real-money/crypto', '/activity?limit=20', '/tax-export.csv', '/me']) {
      expect(bookHeaders('real', path)).toEqual({ 'X-Osprey-Book': 'real' });
      expect(bookHeaders('coinbase', path)).toEqual({ 'X-Osprey-Book': 'coinbase' });
      expect(bookHeaders('own', path)).toEqual({});
    }
  });

  it('is never sent to stocks, which have their own real-money account', () => {
    expect(bookHeaders('real', '/stocks/real-money')).toEqual({});
    expect(bookHeaders('real', '/brokers/alpaca')).toEqual({});
  });

  it('refuses Demo-only routes on the real book before anything is sent', () => {
    for (const path of ['/bank', '/bank/deposit', '/dev/prices', '/account-reset', '/unknown']) {
      expect(() => bookHeaders('real', path)).toThrow(expect.objectContaining({ status: 403, code: 'not_on_real_money' }));
    }
    expect(bookHeaders('own', '/bank')).toEqual({});
  });

  it('sends the paper header on every request in the paper account, stocks included', () => {
    for (const path of ['/me', '/trades', '/stocks/account', '/brokers/alpaca']) {
      expect(bookHeaders('paper', path)).toEqual({ [BOOK_HEADER]: 'paper' });
    }
  });
});

describe('requests on the real book', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    delete process.env.EXPO_PUBLIC_API_URL;
  });

  function loadClient(): typeof import('../client') {
    process.env.EXPO_PUBLIC_API_URL = 'http://api.test/api';
    let client!: typeof import('../client');
    jest.isolateModules(() => {
      client = jest.requireActual('../client');
    });
    return client;
  }

  it('keep the book they were started in', async () => {
    const client = loadClient();
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    global.fetch = fetchMock as unknown as typeof fetch;

    const started = client.inBook('real', () => client.getAccount());
    expect(client.currentBook()).toBe('own');
    await started;
    await client.getAccount();
    expect(fetchMock.mock.calls[0][1].headers[BOOK_HEADER]).toBe('real');
    expect(fetchMock.mock.calls[1][1].headers[BOOK_HEADER]).toBeUndefined();

    client.setBook('real');
    await client.realTrade({ coin: 'BTC', side: 'buy', usd: 25, idempotencyKey: '22222222-2222-4222-8222-222222222222' });
    const [url, init] = fetchMock.mock.calls[2];
    expect(url).toBe('http://api.test/api/trades');
    expect(init.headers[BOOK_HEADER]).toBe('real');
    expect(JSON.parse(init.body).idempotencyKey).toBe('22222222-2222-4222-8222-222222222222');
    await client.getRealMoney();
    expect(fetchMock.mock.calls[3][1].headers[BOOK_HEADER]).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
