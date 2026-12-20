import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';

// A partner's sign-in page (Alpaca's) shown over the app instead of leaving it: on iPhone a sheet that slides up
// (Safari's, so the partner's page and its padlock are the real ones), on Android a Chrome tab, on the web a small
// window. The page itself never talks to the app: the screen that opened it checks the connection, then closes it.

type Os = typeof Platform.OS;

/** The web window we opened, so we can close it again. */
let popup: { close: () => void } | null = null;

const POPUP = 'popup,width=500,height=720';

/** Show the sign-in page over the app. Never waits for the person to finish. */
export function openSignIn(url: string, os: Os = Platform.OS): void {
  if (os === 'web') {
    popup = typeof window === 'undefined' ? null : window.open(url, 'osprey-sign-in', POPUP);
    return;
  }
  // On iPhone this promise settles only when the sheet closes; nothing here needs to wait for it.
  WebBrowser.openBrowserAsync(url, {
    presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET,
    dismissButtonStyle: 'done',
  }).catch(() => undefined);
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
