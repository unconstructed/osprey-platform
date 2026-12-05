import { useId, useMemo } from 'react';
import { Animated, Easing, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle, ClipPath, Defs, Path, Pattern, Rect } from 'react-native-svg';

import { useLoop } from '../hooks/motion';
import { chartPaths } from '../lib/chart';
import { color, font } from '../theme';

// Pieces of the dark display's charts (the balance on Home, a coin's price on its page).

const PING_EASING = Easing.out(Easing.quad);

/**
 * Dot-matrix chart: dim dots everywhere, lit dots under the line, a dashed line where the range opened, and a live dot
 * at the end that keeps rippling unless `still`. `marker`: the index of a value to mark (a finger on the chart).
 */
export function DotChart({
  values,
  width,
  height,
  still,
  marker = null,
  style,
}: {
  values: number[];
  width: number;
  height: number;
  still: boolean;
  marker?: number | null;
  style?: StyleProp<ViewStyle>;
}) {
  // Its own ids: on the web every chart shares one page, and a pattern or clip path is found by its id.
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  // A move of under half a percent stays small on the chart.
  const p = useMemo(() => chartPaths(values, width, height, undefined, undefined, undefined, Math.max(...values) * 0.005), [values, width, height]);
  const m = marker === null ? undefined : p.points[marker];
  return (
    <View style={[{ width, height }, style]} pointerEvents="none">
      <Svg width={width} height={height}>
        <Defs>
          <Pattern id={`dim${id}`} width={6} height={6} patternUnits="userSpaceOnUse">
            <Circle cx={3} cy={3} r={0.8} fill={color.chartDim} fillOpacity={0.25} />
          </Pattern>
          <Pattern id={`lit${id}`} width={6} height={6} patternUnits="userSpaceOnUse">
            <Circle cx={3} cy={3} r={1.1} fill={color.chartLit} />
          </Pattern>
          <ClipPath id={`area${id}`}>
            <Path d={p.area} />
          </ClipPath>
        </Defs>
        <Rect width={width} height={height} fill={`url(#dim${id})`} />
        <Rect width={width} height={height} fill={`url(#lit${id})`} clipPath={`url(#area${id})`} opacity={0.6} />
        <Path d={`M0 ${p.openY.toFixed(1)} H${width}`} stroke={color.onDisplay2} strokeOpacity={0.5} strokeWidth={1} strokeDasharray="2 4" fill="none" />
        <Path d={p.line} stroke={color.chartLine} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" fill="none" />
        {m ? <Path d={`M${m.x.toFixed(1)} 0 V${height}`} stroke={color.onDisplay} strokeOpacity={0.5} strokeWidth={1} /> : null}
        <Circle cx={p.last.x} cy={p.last.y} r={3.5} fill={color.accent} />
        {m ? <Circle cx={m.x} cy={m.y} r={4.5} fill={color.onDisplay} stroke={color.display} strokeWidth={2} /> : null}
      </Svg>
      {still || m ? null : <Ping x={p.last.x} y={p.last.y} />}
    </View>
  );
}

/** A ring that keeps rippling out from the live dot. */
function Ping({ x, y }: { x: number; y: number }) {
  const t = useLoop(2400, true, PING_EASING);
  return (
    <Animated.View
      style={[
        styles.ping,
        {
          left: x - 7,
          top: y - 7,
          opacity: t.interpolate({ inputRange: [0, 1], outputRange: [0.9, 0] }),
          transform: [{ scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1.6] }) }],
        },
      ]}
    />
  );
}

/** A change on the display: an arrow (or a flat bar) and signed figures, so it never rests on colour alone. */
export function ChartChange({ sign, figures, when }: { sign: number; figures: string[]; when: string }) {
  return (
    <>
      {sign === 0 ? (
        <View style={styles.flat} />
      ) : (
        <Svg width={8} height={7} viewBox="0 0 8 7" style={sign < 0 ? styles.flip : undefined}>
          <Path d="M4 0 8 7H0z" fill={color.onDisplay} />
        </Svg>
      )}
      {figures.map((f) => (
        <Text key={f} style={styles.deltaText}>
          {f}
        </Text>
      ))}
      <Text style={styles.when} numberOfLines={1}>
        {when}
      </Text>
    </>
  );
}

const styles = StyleSheet.create({
  ping: { position: 'absolute', width: 14, height: 14, borderRadius: 7, borderWidth: 1.5, borderColor: color.accent },
  flip: { transform: [{ rotate: '180deg' }] },
  flat: { width: 8, height: 2, backgroundColor: color.onDisplay2 },
  deltaText: { fontFamily: font.mono, fontSize: 13, lineHeight: 16, color: color.onDisplay, fontVariant: ['tabular-nums'] },
  when: { flexShrink: 1, fontFamily: font.mono, fontSize: 11, lineHeight: 16, letterSpacing: 0.88, textTransform: 'uppercase', color: color.onDisplay2 },
});
