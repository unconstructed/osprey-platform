import { useEffect, useMemo, useState } from 'react';
import { Keyboard, Platform, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { layoutFor, type Layout } from '../lib/layout';
import { size } from '../theme';

/**
 * The layout for the app's column. It reads the window size rather than waiting for
 * onLayout, so the very first frame already has the right spacing. The app stays a
 * phone-width column (at most size.appColumn) on wide screens, so for now this is
 * always the phone layout there too; the tablet and desktop values wait for later.
 */
export function useLayout(): Layout {
  const { width, height } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const column = Math.min(width, size.appColumn);
  return useMemo(() => layoutFor(column, height, { top, bottom }), [column, height, top, bottom]);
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
