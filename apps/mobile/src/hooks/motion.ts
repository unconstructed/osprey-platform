import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform } from 'react-native';

import { duration, ease } from '../theme';

// Motion helpers. Every one respects "reduce motion": transforms go, and what is
// left is a short opacity fade (or nothing). Use the native driver only for
// opacity and transform; colours, layout and SVG props run in JavaScript.

/** The native animation driver doesn't exist on the web; there Animated runs in JavaScript. */
export const NATIVE_DRIVER = Platform.OS !== 'web';

// One answer for the whole app, however many components ask. Entrances decide their
// plan on their first render, so the answer has to be in before anything draws: on
// the web it is read at once from prefers-reduced-motion; on phones it is asked for as
// this file loads and comes back while the fonts are still loading.
let reduceMotion = webPrefersReducedMotion();
const listeners = new Set<() => void>();

function webPrefersReducedMotion(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function setReduceMotion(value: boolean) {
  if (value === reduceMotion) return;
  reduceMotion = value;
  listeners.forEach((l) => l());
}

try {
  // On the web, react-native-web answers (and follows changes) from prefers-reduced-motion.
  AccessibilityInfo.isReduceMotionEnabled()
    .then((v) => setReduceMotion(!!v))
    .catch(() => undefined);
  AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => setReduceMotion(!!v));
} catch {
  // No accessibility info here (tests): keep what we have.
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const readReduceMotion = () => reduceMotion;

/** The reduce-motion setting right now, for code outside React. Components use useReducedMotion. */
export const isReducedMotion = readReduceMotion;

/** True when the user has asked their phone (or browser) to reduce motion. Cheap: one shared subscription. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, readReduceMotion, readReduceMotion);
}

/** A value that runs from 0 to 1 over `durationMs`, over and over, while `enabled`. Still under reduced motion. */
export function useLoop(durationMs: number, enabled: boolean, easing: (t: number) => number = Easing.linear): Animated.Value {
  const reduced = useReducedMotion();
  const run = enabled && !reduced;
  const [value] = useState(() => new Animated.Value(0));
  useEffect(() => {
    value.setValue(0);
    if (!run) return;
    const loop = Animated.loop(Animated.timing(value, { toValue: 1, duration: durationMs, easing, useNativeDriver: NATIVE_DRIVER }));
    loop.start();
    return () => loop.stop();
  }, [value, durationMs, run, easing]);
  return value;
}

/** Delay before list item `i` appears: 25 ms apart, never more than 250 ms. */
export function staggerDelay(i: number): number {
  return Math.min(Math.max(0, i) * duration.staggerStep, duration.staggerMax);
}

/** Press feedback: scale to 0.97 in 60 ms, back in 150 ms. Under reduced motion it dims instead. */
export function usePressScale() {
  const reduced = useReducedMotion();
  const [value] = useState(() => new Animated.Value(1));
  const to = useCallback(
    (toValue: number, ms: number) =>
      Animated.timing(value, { toValue, duration: ms, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE_DRIVER }).start(),
    [value],
  );
  const onPressIn = useCallback(() => to(reduced ? 0.7 : 0.97, duration.press), [to, reduced]);
  const onPressOut = useCallback(() => to(1, duration.release), [to]);
  const style = useMemo(() => (reduced ? { opacity: value } : { transform: [{ scale: value }] }), [reduced, value]);
  /** `value` is the raw scale (or opacity, when reduced), for components that build their own transform. */
  return { style, onPressIn, onPressOut, value, reduced };
}

/**
 * Entrance for list item `index`: fades up 8 pt over 250 ms, 25 ms after the one before.
 * Runs once, on mount, so price refreshes never replay it.
 */
export function useAppear(index = 0) {
  const reduced = useReducedMotion();
  const [value] = useState(() => new Animated.Value(0));
  // What the first render saw, so a later change never replays the entrance.
  const [plan] = useState(() => ({ reduced, delay: staggerDelay(index) }));
  useEffect(() => {
    const anim = Animated.timing(value, {
      toValue: 1,
      duration: plan.reduced ? duration.reduced : duration.in,
      delay: plan.reduced ? 0 : plan.delay,
      easing: ease.outExpo,
      useNativeDriver: NATIVE_DRIVER,
    });
    anim.start();
    return () => anim.stop();
  }, [value, plan]);
  return useMemo(
    () =>
      plan.reduced
        ? { opacity: value }
        : { opacity: value, transform: [{ translateY: value.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] },
    [plan, value],
  );
}

/**
 * A number that glides to each new value over 600 ms instead of jumping. No glide for
 * the first value, under reduced motion, or when `enabled` is false.
 */
export function useTweenedNumber(value: number | null, opts: { duration?: number; enabled?: boolean } = {}): number | null {
  const reduced = useReducedMotion();
  const tween = (opts.enabled ?? true) && !reduced;
  const ms = opts.duration ?? duration.tween;
  const [anim] = useState(() => new Animated.Value(value ?? 0));
  const [shown, setShown] = useState<number | null>(value);
  const [prev, setPrev] = useState<number | null>(value);
  // A first value (or one after a gap) shows at once; only changes between numbers glide.
  if (prev !== value) {
    setPrev(value);
    if (value === null || prev === null) setShown(value);
  }
  const last = useRef<number | null>(null);

  useEffect(() => {
    const id = anim.addListener(({ value: x }) => setShown(x));
    return () => anim.removeListener(id);
  }, [anim]);

  useEffect(() => {
    const from = last.current;
    last.current = value;
    if (value === null) return;
    if (from === null || !tween) {
      anim.setValue(value);
      return;
    }
    const a = Animated.timing(anim, { toValue: value, duration: ms, easing: ease.outExpo, useNativeDriver: false });
    a.start();
    return () => a.stop();
  }, [anim, value, tween, ms]);

  if (value === null) return null;
  if (!tween) return value;
  return shown ?? value;
}

export type TickDir = 'up' | 'down' | null;

/**
 * Which way a price last moved, and an opacity that flashes 0 → 1 → 0 over about 700 ms
 * on each change after the first. Under reduced motion only the direction is given.
 */
export function useTickFlash(value: number | undefined): { dir: TickDir; opacity: Animated.Value } {
  const reduced = useReducedMotion();
  const [opacity] = useState(() => new Animated.Value(0));
  const [seen, setSeen] = useState<{ last: number | undefined; dir: TickDir }>({ last: value, dir: null });
  if (seen.last !== value) {
    const dir = seen.last === undefined || value === undefined || value === seen.last ? seen.dir : value > seen.last ? 'up' : 'down';
    setSeen({ last: value, dir });
  }
  const last = useRef(value);

  useEffect(() => {
    const before = last.current;
    last.current = value;
    if (reduced || before === undefined || value === undefined || before === value) return;
    opacity.setValue(0);
    const a = Animated.sequence([
      Animated.timing(opacity, { toValue: 1, duration: 150, easing: ease.outExpo, useNativeDriver: NATIVE_DRIVER }),
      Animated.timing(opacity, { toValue: 0, duration: duration.flash - 150, easing: ease.inOut, useNativeDriver: NATIVE_DRIVER }),
    ]);
    a.start();
    return () => {
      a.stop();
      opacity.setValue(0);
    };
  }, [value, reduced, opacity]);

  return { dir: seen.dir, opacity };
}

/** An opacity that fades 0 → 1 over 150 ms (100 ms when reduced) each time `key` changes. For crossfades. */
export function useFadeIn(key: unknown): Animated.Value {
  const reduced = useReducedMotion();
  const [opacity] = useState(() => new Animated.Value(1));
  const last = useRef(key);
  // Before paint, so the new content never flashes at full strength first.
  useLayoutEffect(() => {
    if (Object.is(last.current, key)) return;
    last.current = key;
    opacity.setValue(0);
    const a = Animated.timing(opacity, {
      toValue: 1,
      duration: reduced ? duration.reduced : duration.toggle,
      easing: ease.outExpo,
      useNativeDriver: NATIVE_DRIVER,
    });
    a.start();
    return () => {
      a.stop();
      opacity.setValue(1);
    };
  }, [key, reduced, opacity]);
  return opacity;
}
