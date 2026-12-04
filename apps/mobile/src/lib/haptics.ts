import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

// Small taps you can feel. Call them only from something the person did (a tap, a
// finished task), never from timers or price ticks. They never throw: a phone without
// haptics, a browser without vibration, or a test run simply gets nothing.

const web = Platform.OS === 'web';

function fire(run: () => unknown) {
  try {
    const p = run();
    if (p && typeof (p as Promise<unknown>).catch === 'function') (p as Promise<unknown>).catch(() => undefined);
  } catch {
    // Nothing to feel here.
  }
}

type WebNavigator = Navigator & { vibrate?: (ms: number) => boolean; userActivation?: { hasBeenActive: boolean } };

function vibrate(ms: number) {
  const nav = (typeof navigator === 'undefined' ? undefined : navigator) as WebNavigator | undefined;
  // Browsers refuse (and complain) before the first tap on the page.
  if (nav?.userActivation && !nav.userActivation.hasBeenActive) return;
  nav?.vibrate?.(ms);
}

export const haptics = {
  /** A choice changed: a segment, a key, a tab. */
  select: () => {
    if (!web) fire(() => Haptics.selectionAsync());
  },
  /** Something finished well: a trade filled, a step done. */
  success: () => fire(() => (web ? vibrate(10) : Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light))),
  /** About to do something that can't be undone. */
  warn: () => {
    if (!web) fire(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning));
  },
};
