import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';

// A partner's sign-in page (Alpaca's, or another broker's) shown over the app instead of leaving it: on iPhone a sheet that slides up
// (Safari's, so the partner's page and its padlock are the real ones), on Android a Chrome tab, on the web a small
// window. The page itself never talks to the app: the screen that opened it checks the connection, then closes it.

type Os = typeof Platform.OS;

/** What happened when the person tapped Connect. */
export type SignInOutcome =
  /** The sign-in page is showing. */
  | { kind: 'opened' }
  /** Web: the browser blocked the window, or the person closed it before the page was ready. Offer a link (a new
   *  tap may open a window). */
  | { kind: 'link'; url: string }
  /** Phone: the browser didn't open. Offer a retry. */
  | { kind: 'failed'; message: string }
  /** The connect request failed; its error is shown already. */
  | { kind: 'none' };

export const cantOpen = (who: string) => `${who}'s sign-in page didn't open. Try again.`;

const NAME = 'osprey-sign-in';
const POPUP = 'popup,width=500,height=720';

type Win = {
  closed: boolean;
  close: () => void;
  location: { href: string };
  opener: unknown;
  document?: { title: string; body?: { textContent: string | null } | null };
};

/** The web window we opened, so we can close it again. */
let popup: Win | null = null;

function openWindow(url: string): Win | null {
  if (typeof window === 'undefined' || typeof window.open !== 'function') return null;
  return window.open(url, NAME, POPUP) as Win | null;
}

/** A blank window, opened during the tap itself: browsers allow a window only then, and the request for Alpaca's
 *  address comes back later. */
function reserveWindow(who: string): Win | null {
  const win = openWindow('');
  if (!win) return null;
  try {
    win.opener = null; // Alpaca's page gets no handle on the app
    if (win.document) {
      win.document.title = `Opening ${who}`;
      if (win.document.body) win.document.body.textContent = `Opening ${who}…`;
    }
  } catch {
    // A window we can't write in still works.
  }
  return win;
}

/** The whole Connect tap: ask the server for Alpaca's sign-in address (`start`, which shows its own error and
 *  returns undefined when it fails), then show the page. On the web the window is opened before the request, so call
 *  this straight from the tap. */
export async function connectWithSignIn(start: () => Promise<{ url: string } | undefined>, os: Os = Platform.OS, who = 'Alpaca'): Promise<SignInOutcome> {
  if (os === 'web') {
    const win = reserveWindow(who);
    let got: { url: string } | undefined;
    try {
      got = await start();
    } catch {
      got = undefined;
    }
    if (!got) {
      win?.close();
      return { kind: 'none' };
    }
    if (!win || win.closed) return { kind: 'link', url: got.url };
    win.location.href = got.url;
    popup = win;
    return { kind: 'opened' };
  }
  const got = await start();
  if (!got) return { kind: 'none' };
  try {
    // On iPhone this settles only when the sheet closes; it fails at once when the sheet can't open.
    await WebBrowser.openBrowserAsync(got.url, {
      presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET,
      dismissButtonStyle: 'done',
    });
    return { kind: 'opened' };
  } catch {
    return { kind: 'failed', message: cantOpen(who) };
  }
}

/** Web: the "Continue to Alpaca" link after a blocked window. It runs in a tap of its own, so the window may open now;
 *  if it is blocked again, the link stays. */
export function openSignInWindow(url: string): boolean {
  const win = openWindow(url);
  if (!win) return false;
  popup = win;
  return true;
}

/** Close the sign-in page once the connection is in. Android's Chrome tab can't be closed by the app: the person
 *  closes it (the page says to). */
export function closeSignIn(os: Os = Platform.OS): void {
  if (os === 'web') {
    popup?.close();
    popup = null;
    return;
  }
  if (os === 'ios') WebBrowser.dismissBrowser().catch(() => undefined);
}
