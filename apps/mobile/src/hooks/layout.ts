import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { Keyboard, Platform, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { layoutFor, type Layout } from '../lib/layout';

/**
 * The widest the app is drawn, when the shell keeps it narrower than the window (a
 * centred phone column on wide screens). Null: the app fills the window. Shared
 * components size themselves to this, not to the window, so a phone column never
 * gets tablet spacing or a desktop drawer.
 */
const FrameWidth = createContext<number | null>(null);
export const FrameWidthProvider = FrameWidth.Provider;

/**
 * The layout for the current window (or the app's frame, if narrower). It reads the
 * window size rather than waiting for onLayout, so the very first frame already has
 * the right navigation and spacing.
 */
export function useLayout(): Layout {
  const { width: windowWidth, height } = useWindowDimensions();
  const frame = useContext(FrameWidth);
  const width = frame === null ? windowWidth : Math.min(frame, windowWidth);
  const { top, bottom } = useSafeAreaInsets();
  return useMemo(() => layoutFor(width, height, { top, bottom }), [width, height, top, bottom]);
}

/** Card padding: 16 on phones, 24 from tablet width up. */
export function useCardPad(): number {
  return useLayout().cardPad;
}

/** True while the on-screen keyboard is up. Always false on the web, which can't tell. */
export function useKeyboardShown(): boolean {
  const [shown, setShown] = useState(() => Keyboard.isVisible?.() ?? false);
  useEffect(() => {
    // iOS says before it moves, so things can move with it; Android only after.
    const ios = Platform.OS === 'ios';
    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', () => setShown(true));
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setShown(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return shown;
}
