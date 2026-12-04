import { useEffect, useMemo, useState } from 'react';
import { Keyboard, Platform, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { layoutFor, type Layout } from '../lib/layout';

/**
 * The layout for the current window. It reads the window size rather than waiting for
 * onLayout, so the very first frame already has the right navigation and spacing.
 */
export function useLayout(): Layout {
  const { width, height } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  return useMemo(() => layoutFor(width, height, { top, bottom }), [width, height, top, bottom]);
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
