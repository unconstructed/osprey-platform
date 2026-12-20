import * as WebBrowser from 'expo-web-browser';

import { closeSignIn, openSignIn } from '../signInSheet';

jest.mock('expo-web-browser', () => ({
  openBrowserAsync: jest.fn(() => Promise.resolve({ type: 'opened' })),
  dismissBrowser: jest.fn(() => Promise.resolve({ type: 'dismiss' })),
  WebBrowserPresentationStyle: { PAGE_SHEET: 'pageSheet' },
}));

const URL = 'https://app.alpaca.markets/oauth/authorize?state=x';
const open = WebBrowser.openBrowserAsync as jest.Mock;
const dismiss = WebBrowser.dismissBrowser as jest.Mock;

afterEach(() => jest.clearAllMocks());

describe('the sign-in page over the app', () => {
  it('opens as a sheet on the phone, never leaving the app', () => {
    openSignIn(URL, 'ios');
    openSignIn(URL, 'android');
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledWith(URL, { presentationStyle: 'pageSheet', dismissButtonStyle: 'done' });
  });

  it('closes the iPhone sheet once connected; Android leaves its tab to the person', () => {
    closeSignIn('ios');
    expect(dismiss).toHaveBeenCalledTimes(1);
    closeSignIn('android');
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it('never throws when the phone has no sheet to show or close', async () => {
    open.mockReturnValueOnce(Promise.reject(new Error('no browser')));
    dismiss.mockReturnValueOnce(Promise.reject(new Error('nothing open')));
    expect(() => openSignIn(URL, 'ios')).not.toThrow();
    expect(() => closeSignIn('ios')).not.toThrow();
    await Promise.resolve();
  });

  it('opens a small window on the web and closes that same window', () => {
    const win = { close: jest.fn() };
    // The native test runner's window has no open(): give it one for this test.
    const w = window as unknown as { open?: unknown };
    const before = w.open;
    const spy = jest.fn(() => win);
    w.open = spy;
    openSignIn(URL, 'web');
    expect(spy).toHaveBeenCalledWith(URL, 'osprey-sign-in', expect.stringContaining('popup'));
    expect(open).not.toHaveBeenCalled();
    closeSignIn('web');
    expect(win.close).toHaveBeenCalledTimes(1);
    closeSignIn('web'); // already closed: nothing left to close
    expect(win.close).toHaveBeenCalledTimes(1);
    w.open = before;
  });
});
