import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform } from 'react-native';

/** The native animation driver doesn't exist on the web; there Animated runs in JavaScript. */
export const NATIVE_DRIVER = Platform.OS !== 'web';

/** True when the user has asked their phone to reduce motion. */
export function useReducedMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => alive && setReduce(value))
      .catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => {
      alive = false;
      subscription.remove();
    };
  }, []);
  return reduce;
}

/** A value that runs from 0 to 1 over `durationMs`, over and over, while `enabled`. */
export function useLoop(durationMs: number, enabled: boolean, easing: (t: number) => number = Easing.linear): Animated.Value {
  const [value] = useState(() => new Animated.Value(0));
  useEffect(() => {
    value.setValue(0);
    if (!enabled) return;
    const loop = Animated.loop(Animated.timing(value, { toValue: 1, duration: durationMs, easing, useNativeDriver: NATIVE_DRIVER }));
    loop.start();
    return () => loop.stop();
  }, [value, durationMs, enabled, easing]);
  return value;
}
