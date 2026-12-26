import * as WebBrowser from 'expo-web-browser';

import { cantOpen, closeSignIn, connectWithSignIn, openSignInWindow } from '../signInSheet';

jest.mock('expo-web-browser', () => ({
  openBrowserAsync: jest.fn(() => Promise.resolve({ type: 'opened' })),
  dismissBrowser: jest.fn(() => Promise.resolve({ type: 'dismiss' })),
  WebBrowserPresentationStyle: { PAGE_SHEET: 'pageSheet' },
}));

const URL = 'https://app.alpaca.markets/oauth/authorize?state=x';
const open = WebBrowser.openBrowserAsync as jest.Mock;
const dismiss = WebBrowser.dismissBrowser as jest.Mock;

const fakeWindow = () => ({
  closed: false,
  close: jest.fn(),
  location: { href: '' },
  opener: {} as unknown,
  document: { title: '', body: { textContent: '' as string | null } },
});

// The native test runner's window has no open(): give it one for the web tests.
const w = window as unknown as { open?: unknown };
const realOpen = w.open;
let windowOpen: jest.Mock;
beforeEach(() => {
  windowOpen = jest.fn();
  w.open = windowOpen;
});
afterEach(() => {
  w.open = realOpen;
  jest.clearAllMocks();
});

const answers = (got: { url: string } | undefined) => jest.fn(() => Promise.resolve(got));

describe('Connect on the phone', () => {
  it('opens Alpaca as a sheet over the app, after the request', async () => {
    const start = answers({ url: URL });
    await expect(connectWithSignIn(start, 'ios')).resolves.toEqual({ kind: 'opened' });
    await expect(connectWithSignIn(start, 'android')).resolves.toEqual({ kind: 'opened' });
    expect(open).toHaveBeenCalledWith(URL, { presentationStyle: 'pageSheet', dismissButtonStyle: 'done' });
  });

  it('says so, with a retry, when the browser fails to open', async () => {
    open.mockReturnValueOnce(Promise.reject(new Error('no browser')));
    await expect(connectWithSignIn(answers({ url: URL }), 'ios')).resolves.toEqual({ kind: 'failed', message: cantOpen('Alpaca') });
  });

  it('opens nothing when the connect request fails (its error shows already)', async () => {
    await expect(connectWithSignIn(answers(undefined), 'android')).resolves.toEqual({ kind: 'none' });
    expect(open).not.toHaveBeenCalled();
  });

  it('closes the iPhone sheet once connected; Android leaves its tab to the person', () => {
    closeSignIn('ios');
    expect(dismiss).toHaveBeenCalledTimes(1);
    closeSignIn('android');
    expect(dismiss).toHaveBeenCalledTimes(1);
    dismiss.mockReturnValueOnce(Promise.reject(new Error('nothing open')));
    expect(() => closeSignIn('ios')).not.toThrow();
  });
});

describe('Connect on the web', () => {
  it('opens the window during the tap, before the request, then points it at Alpaca', async () => {
    const win = fakeWindow();
    windowOpen.mockReturnValue(win);
    const start = jest.fn(() => {
      expect(windowOpen).toHaveBeenCalledWith('', 'osprey-sign-in', expect.stringContaining('popup'));
      return Promise.resolve({ url: URL });
    });
    await expect(connectWithSignIn(start, 'web')).resolves.toEqual({ kind: 'opened' });
    expect(start).toHaveBeenCalledTimes(1);
    expect(win.location.href).toBe(URL);
    expect(win.opener).toBeNull();
    expect(win.document.body.textContent).toMatch(/Opening Alpaca/);
    expect(open).not.toHaveBeenCalled();
    closeSignIn('web');
    expect(win.close).toHaveBeenCalledTimes(1);
    closeSignIn('web'); // already closed: nothing left to close
    expect(win.close).toHaveBeenCalledTimes(1);
  });

  it('offers a Continue to Alpaca link when the browser blocks the window', async () => {
    windowOpen.mockReturnValue(null);
    await expect(connectWithSignIn(answers({ url: URL }), 'web')).resolves.toEqual({ kind: 'link', url: URL });
  });

  it('offers the link when the person closed the window before the request came back', async () => {
    const win = fakeWindow();
    windowOpen.mockReturnValue(win);
    const start = jest.fn(() => {
      win.closed = true;
      return Promise.resolve({ url: URL });
    });
    await expect(connectWithSignIn(start, 'web')).resolves.toEqual({ kind: 'link', url: URL });
    expect(win.location.href).toBe('');
  });

  it('closes the blank window when the connect request fails or throws', async () => {
    const win = fakeWindow();
    windowOpen.mockReturnValue(win);
    await expect(connectWithSignIn(answers(undefined), 'web')).resolves.toEqual({ kind: 'none' });
    expect(win.close).toHaveBeenCalledTimes(1);
    const win2 = fakeWindow();
    windowOpen.mockReturnValue(win2);
    await expect(connectWithSignIn(() => Promise.reject(new Error('offline')), 'web')).resolves.toEqual({ kind: 'none' });
    expect(win2.close).toHaveBeenCalledTimes(1);
  });

  it('the link opens Alpaca in a tap of its own, and the app can close it once connected', () => {
    const win = fakeWindow();
    windowOpen.mockReturnValueOnce(null).mockReturnValueOnce(win);
    expect(openSignInWindow(URL)).toBe(false); // blocked again: the link stays
    expect(openSignInWindow(URL)).toBe(true);
    expect(windowOpen).toHaveBeenLastCalledWith(URL, 'osprey-sign-in', expect.stringContaining('popup'));
    closeSignIn('web');
    expect(win.close).toHaveBeenCalledTimes(1);
  });
});
