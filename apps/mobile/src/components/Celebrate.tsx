import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Svg, { Circle, G, Path } from 'react-native-svg';

import { NATIVE_DRIVER, useReducedMotion, useTweenedNumber } from '../hooks/motion';
import { haptics } from '../lib/haptics';
import { color, duration, ease } from '../theme';

// Small, quiet celebrations for finishing something: a trade filled, a signal
// reviewed, a setup step done. Ink and paper only, never the accent.

const GLYPHS = {
  check: { d: 'M5 12.5l4.5 4.5L19 7.5', length: 20 },
  dash: { d: 'M6 12h12', length: 12 },
} as const;

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/**
 * An ink disc whose ring draws itself in (300 ms), then the check (or dash), while the
 * whole mark pops from 0.85 to full size. A light haptic on mount. Under reduced
 * motion, or with `play` off, it simply shows finished.
 */
export function SuccessMark({
  size = 40,
  glyph = 'check',
  haptic = true,
  play = true,
}: {
  size?: number;
  glyph?: keyof typeof GLYPHS;
  haptic?: boolean;
  play?: boolean;
}) {
  const reduced = useReducedMotion();
  // Decided once, on mount: a later re-render never replays it.
  const [plan] = useState(() => ({ draw: play && !reduced, fade: play && reduced, buzz: play && haptic }));
  const [progress] = useState(() => new Animated.Value(plan.draw ? 0 : 1));
  const [scale] = useState(() => new Animated.Value(plan.draw ? 0.85 : 1));
  const [fade] = useState(() => new Animated.Value(plan.fade ? 0 : 1));
  const [p, setP] = useState(plan.draw ? 0 : 1);

  useEffect(() => {
    if (plan.buzz) haptics.success();
  }, [plan]);

  useEffect(() => {
    if (plan.fade) {
      const a = Animated.timing(fade, { toValue: 1, duration: duration.reduced, useNativeDriver: NATIVE_DRIVER });
      a.start();
      return () => a.stop();
    }
    if (!plan.draw) return;
    // The stroke offsets follow a listener, which works the same on phones and the web.
    const id = progress.addListener(({ value }) => setP(value));
    progress.setValue(0);
    scale.setValue(0.85);
    const draw = Animated.timing(progress, { toValue: 1, duration: duration.check, easing: Easing.linear, useNativeDriver: false });
    const pop = Animated.timing(scale, { toValue: 1, duration: duration.check, easing: ease.overshoot, useNativeDriver: NATIVE_DRIVER });
    draw.start();
    pop.start();
    return () => {
      draw.stop();
      pop.stop();
      progress.removeListener(id);
    };
  }, [plan, progress, scale, fade]);

  const ms = p * duration.check;
  const ring = ease.outExpo(clamp01(ms / duration.check));
  const mark = ease.outExpo(clamp01((ms - 100) / 200));
  const c = size / 2;
  const r = c - 3 - 0.75;
  const circumference = 2 * Math.PI * r;
  const g = GLYPHS[glyph];

  return (
    <Animated.View
      accessibilityRole="image"
      accessibilityLabel={glyph === 'check' ? 'Done' : 'Closed'}
      style={{ width: size, height: size, opacity: fade, transform: [{ scale }] }}
    >
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <Circle cx={c} cy={c} r={c} fill={color.ink} />
        <Circle
          cx={c}
          cy={c}
          r={r}
          fill="none"
          stroke={color.onDisplay}
          strokeWidth={1.5}
          strokeDasharray={`${circumference} ${circumference}`}
          strokeDashoffset={circumference * (1 - ring)}
          transform={`rotate(-90 ${c} ${c})`}
        />
        <G transform={`translate(${size / 4} ${size / 4}) scale(${size / 48})`}>
          <Path
            d={g.d}
            fill="none"
            stroke={color.onDisplay}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={`${g.length} ${g.length}`}
            strokeDashoffset={g.length * (1 - mark)}
          />
        </G>
      </Svg>
    </Animated.View>
  );
}

/** A thin progress ring from 12 o'clock that glides to each new value (300 ms). Children sit in the middle. */
export function ProgressRing({
  value,
  size = 40,
  stroke = 3,
  children,
  accessibilityLabel,
}: {
  /** 0 to 1. */
  value: number;
  size?: number;
  stroke?: number;
  children?: ReactNode;
  accessibilityLabel?: string;
}) {
  const v = clamp01(value);
  const shown = clamp01(useTweenedNumber(v, { duration: duration.check }) ?? v);
  const c = size / 2;
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const pct = Math.round(v * 100);
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min: 0, max: 100, now: pct }}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      style={[styles.ring, { width: size, height: size }]}
    >
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={StyleSheet.absoluteFill}>
        <Circle cx={c} cy={c} r={r} fill="none" stroke={color.line} strokeWidth={stroke} />
        {shown > 0 ? (
          <Circle
            cx={c}
            cy={c}
            r={r}
            fill="none"
            stroke={color.ink}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${circumference} ${circumference}`}
            strokeDashoffset={circumference * (1 - shown)}
            transform={`rotate(-90 ${c} ${c})`}
          />
        ) : null}
      </Svg>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  ring: { alignItems: 'center', justifyContent: 'center' },
});
