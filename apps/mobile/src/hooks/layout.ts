import { useMemo } from 'react';
import { useWindowDimensions } from 'react-native';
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

/** Card padding: 16 on phones, 24 from tablet width up. */
export function useCardPad(): number {
  return useLayout().cardPad;
}
