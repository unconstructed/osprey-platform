import type { Coin } from '@osprey/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { NATIVE_DRIVER, useLoop } from '../hooks/motion';
import { fadeBefore, halftonePath } from '../lib/halftone';
import { color, ease } from '../theme';

// The printed background: a halftone sun behind the balance, with the user's
// holdings as planets on orbits that step out by about the square root of phi.
// Each planet's area matches its share, and periods follow Kepler (T ~ r^1.5).
// Ornament stays behind the cards or in the gutters, never under a label.

export type Box = { x: number; y: number; width: number; height: number };
export type Planet = { coin: Coin; orbit: number; radius: number; tint: string; startDeg: number };
/** A planet to pulse once: a new `nonce` pulses it again. */
export type PlanetPulse = { coin: Coin; nonce: number };

const ORBITS = [168, 214, 272, 346];
const INNER_PERIOD_MS = 48_000;
/** The design is drawn around a 358-wide display. Wider displays grow it up to 430's worth, never more. */
const DESIGN_DISPLAY = 358;
const MAX_DISPLAY = 430;
const r1 = (n: number) => Math.round(n * 10) / 10;

export function OrreryBackground({
  width,
  height,
  display,
  guardrails,
  scrollY,
  still,
  planets,
  pulse = null,
  skyWidth = null,
  planetsTop = 0,
}: {
  /** The whole page's content, which the boxes below are measured against. */
  width: number;
  height: number;
  /** Where the balance display sits: the sun rises from its top right corner. */
  display: Box | null;
  /** Where the guardrails card sits: a small sage moon rides its right edge. */
  guardrails: Box | null;
  scrollY: Animated.Value;
  /** Reduced motion: no orbits turning, no parallax. */
  still: boolean;
  planets: Planet[];
  /** Pulse one planet (a Holdings row was pressed). */
  pulse?: PlanetPulse | null;
  /** Wide screens: the sky stops here, at the balance column's edge, so it never reaches the signal. Null: full width. */
  skyWidth?: number | null;
  /** Phones: planets stay below this line (the app bar's bottom), clear of the wordmark. */
  planetsTop?: number;
}) {
  // Sized by the display, not the window, so a wide screen doesn't flood with sun.
  const k = display ? Math.min(display.width, MAX_DISPLAY) / DESIGN_DISPLAY : 1;
  const layerWidth = Math.min(width, skyWidth ?? width);
  const cut = layerWidth < width;

  const sky = useMemo(() => {
    if (!display || layerWidth <= 0 || height === 0) return null;
    const cx = display.x + display.width - 56 * k;
    const cy = display.y - 12;
    const right = display.x + display.width;
    const bottom = display.y + display.height;
    const underDisplay = (x: number, y: number) => x > display.x + 3 && x < right - 3 && y > display.y + 3 && y < bottom - 3;
    const box = { width: layerWidth, height };
    const radii = ORBITS.map((r) => r * k);
    const r0 = radii[0];
    let ticks = '';
    for (let a = 0; a < 360; a += 6) {
      const rad = (a * Math.PI) / 180;
      const len = a % 30 === 0 ? 9 : 4;
      ticks += `M${r1(cx + r0 * Math.cos(rad))} ${r1(cy + r0 * Math.sin(rad))}L${r1(cx + (r0 + len) * Math.cos(rad))} ${r1(cy + (r0 + len) * Math.sin(rad))}`;
    }
    return {
      cx,
      cy,
      radii,
      ticks,
      // Where the sky is cut (wide screens), the dots shrink away over 48 pt instead of stopping dead.
      sun: halftonePath(cx, cy, 150 * k, 6, 2.8, 0.6, box, underDisplay, cut ? fadeBefore(layerWidth, 48) : undefined),
      glow: halftonePath(cx + 2, cy - 2, 104 * k, 6, 1.3, 0.9, box, underDisplay, cut ? fadeBefore(layerWidth, 48) : undefined),
      layerHeight: Math.min(height, Math.max(0, cy + radii[3] + 12)),
    };
  }, [display, layerWidth, cut, height, k]);

  // The moon: on the guardrails card's right edge (on phones, that's the screen's edge).
  const moon = useMemo(() => {
    if (!guardrails || width === 0 || height === 0) return null;
    const x = Math.min(width - 8 * k, guardrails.x + guardrails.width);
    const y = guardrails.y + 110;
    return { x, y, dots: halftonePath(x, y, 116 * k, 7, 2.6, 0.75, { width, height }), rings: [132 * k, 170 * k] };
  }, [guardrails, width, height, k]);

  // The orrery drifts slower than the page as you scroll.
  const drift = useMemo(
    () => scrollY.interpolate({ inputRange: [0, 1], outputRange: [0, 0.22], extrapolateLeft: 'clamp' }),
    [scrollY],
  );
  const driftStyle = still ? null : { transform: [{ translateY: drift }] };

  return (
    <View style={styles.fill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      {moon ? (
        <Svg width={width} height={height} style={styles.layer}>
          <Path d={moon.dots} fill={color.sage} />
          {moon.rings.map((r) => (
            <Circle key={r} cx={moon.x} cy={moon.y} r={r} fill="none" stroke={color.ink} strokeOpacity={0.14} strokeWidth={0.75} />
          ))}
        </Svg>
      ) : null}
      {sky ? (
        // Cut at the balance column on wide screens.
        <View style={[styles.clip, { width: layerWidth, height: sky.layerHeight }]}>
          <Animated.View style={[styles.layer, { width: layerWidth, height: sky.layerHeight }, driftStyle]}>
            <Svg width={layerWidth} height={sky.layerHeight}>
              <Path d={sky.sun} fill={color.accent} />
              <Path d={sky.glow} fill={color.mustard} />
              {sky.radii.map((r, i) => (
                <Circle
                  key={r}
                  cx={sky.cx}
                  cy={sky.cy}
                  r={r}
                  fill="none"
                  stroke={color.ink}
                  strokeOpacity={i === 0 ? 0.28 : 0.18}
                  strokeWidth={0.75}
                  strokeDasharray={i === 3 ? '2 4' : undefined}
                />
              ))}
              <Path d={sky.ticks} stroke={color.ink} strokeOpacity={0.42} strokeWidth={0.75} fill="none" />
              <Path d={`M${r1(sky.cx - 7)} ${r1(sky.cy)}h14M${r1(sky.cx)} ${r1(sky.cy - 7)}v14`} stroke={color.ink} strokeWidth={1} />
            </Svg>
          </Animated.View>
          {/* Planets: cut below the app bar on phones. The window stays put while the planets drift. */}
          <View style={[styles.clip, { top: planetsTop, width: layerWidth, height: Math.max(0, sky.layerHeight - planetsTop) }]}>
            <Animated.View style={[styles.layer, { top: -planetsTop, width: layerWidth, height: sky.layerHeight }, driftStyle]}>
              {planets.map((p) => (
                <Orbiter
                  key={p.orbit}
                  cx={sky.cx}
                  cy={sky.cy}
                  orbitRadius={sky.radii[p.orbit]}
                  innerRadius={sky.radii[0]}
                  planet={p}
                  still={still}
                  pulse={pulse && pulse.coin === p.coin ? pulse.nonce : null}
                />
              ))}
            </Animated.View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** One planet. The whole orbit-sized square turns on the native driver, so nothing is redrawn. */
function Orbiter({
  cx,
  cy,
  orbitRadius,
  innerRadius,
  planet,
  still,
  pulse,
}: {
  cx: number;
  cy: number;
  orbitRadius: number;
  innerRadius: number;
  planet: Planet;
  still: boolean;
  /** Changes each time this planet should pulse. */
  pulse: number | null;
}) {
  // Grows to 1.6 and settles back over 600 ms when its Holdings row is pressed. Not under reduced motion.
  const [scale] = useState(() => new Animated.Value(1));
  const lastPulse = useRef(pulse);
  useEffect(() => {
    if (Object.is(lastPulse.current, pulse)) return;
    lastPulse.current = pulse;
    if (pulse === null || still) return;
    scale.setValue(1);
    const a = Animated.sequence([
      Animated.timing(scale, { toValue: 1.6, duration: 200, easing: ease.outExpo, useNativeDriver: NATIVE_DRIVER }),
      Animated.timing(scale, { toValue: 1, duration: 400, easing: ease.inOut, useNativeDriver: NATIVE_DRIVER }),
    ]);
    a.start();
    return () => a.stop();
  }, [pulse, still, scale]);
  const spin = useLoop(INNER_PERIOD_MS * Math.pow(orbitRadius / innerRadius, 1.5), !still);
  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: [`${planet.startDeg}deg`, `${planet.startDeg + 360}deg`] });
  const size = orbitRadius * 2;
  return (
    <Animated.View style={[styles.orbit, { left: cx - orbitRadius, top: cy - orbitRadius, width: size, height: size, transform: [{ rotate }] }]}>
      <Animated.View
        style={[
          styles.planet,
          {
            transform: [{ scale }],
            left: size - planet.radius,
            top: orbitRadius - planet.radius,
            width: planet.radius * 2,
            height: planet.radius * 2,
            borderRadius: planet.radius,
            backgroundColor: planet.tint,
          },
        ]}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, overflow: 'hidden', pointerEvents: 'none' },
  layer: { position: 'absolute', left: 0, top: 0 },
  clip: { position: 'absolute', left: 0, top: 0, overflow: 'hidden' },
  orbit: { position: 'absolute' },
  planet: { position: 'absolute', borderWidth: 1, borderColor: color.ink },
});
