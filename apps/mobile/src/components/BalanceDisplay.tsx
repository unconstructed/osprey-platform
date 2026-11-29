import type { AccountMode } from '@osprey/shared';
import { useMemo, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Svg, { Circle, ClipPath, Defs, Path, Pattern, Rect } from 'react-native-svg';

import { useLoop } from '../hooks/motion';
import { chartPaths } from '../lib/chart';
import { formatSignedPct, formatSignedUsd, formatUsd, splitUsd } from '../lib/format';
import type { Period } from '../hooks/useValueHistory';
import { color, font, radius } from '../theme';
import { Label, Led, Meta } from './ui';

// The dark balance display. Its proportions follow the golden ratio:
// 358 x 221, split 137 (text) over 84 (chart).

const CHART_HEIGHT = 84;
const PING_EASING = Easing.out(Easing.quad);

/** A flat line while the history loads. */
const FLAT = [1, 1];

export function BalanceDisplay({
  mode,
  balanceUsd,
  period,
  status,
  still,
  onLayout,
}: {
  mode: AccountMode;
  /** Null while prices load. */
  balanceUsd: number | null;
  /** Null while the history loads. */
  period: Period | null;
  /** Shown while there's no period, instead of "Loading prices". */
  status?: string;
  still: boolean;
  onLayout?: (e: LayoutChangeEvent) => void;
}) {
  const [width, setWidth] = useState(0);
  const { whole, cents } = balanceUsd === null ? { whole: '—', cents: '' } : splitUsd(balanceUsd);
  const demo = mode === 'demo';
  const falling = (period?.changeUsd ?? 0) < 0;
  const label = demo ? 'Demo' : 'Live';
  const summary =
    balanceUsd === null
      ? `${label} balance: ${status ?? 'loading'}`
      : `${label} balance ${formatUsd(balanceUsd)}.${period ? ` ${period.when}: ${formatSignedUsd(period.changeUsd)}, ${formatSignedPct(period.changePct, 2)}` : ''}`;

  return (
    <View
      style={styles.display}
      onLayout={(e) => {
        setWidth(e.nativeEvent.layout.width);
        onLayout?.(e);
      }}
      accessible
      accessibilityLabel={summary}
    >
      <View style={styles.top}>
        <View style={styles.head}>
          <Label n="01" title="Balance" dark />
          <Meta dark led={<Led on tint={demo ? color.mustard : color.accent} />}>
            {label}
          </Meta>
        </View>
        <View style={styles.balance}>
          <Text style={styles.currency}>$</Text>
          <Text style={styles.whole}>{whole}</Text>
          <Text style={styles.cents}>{cents}</Text>
        </View>
        <View style={styles.delta}>
          {period ? (
            <>
              <Svg width={8} height={7} viewBox="0 0 8 7" style={falling ? styles.flip : undefined}>
                <Path d="M4 0 8 7H0z" fill={color.accent} />
              </Svg>
              <Text style={styles.deltaText}>{formatSignedUsd(period.changeUsd)}</Text>
              <Text style={styles.deltaText}>{formatSignedPct(period.changePct, 2)}</Text>
              <Text style={styles.when}>{period.when}</Text>
            </>
          ) : (
            <Text style={styles.when}>{status ?? 'Loading prices'}</Text>
          )}
        </View>
      </View>
      {width > 0 ? <Chart values={period?.values ?? FLAT} width={width} still={still || !period} /> : null}
    </View>
  );
}

/** Dot-matrix chart: dim dots everywhere, lit dots under the line, a live dot at the end. */
function Chart({ values, width, still }: { values: number[]; width: number; still: boolean }) {
  // A move of under half a percent stays small on the chart.
  const p = useMemo(() => chartPaths(values, width, CHART_HEIGHT, undefined, undefined, undefined, Math.max(...values) * 0.005), [values, width]);
  return (
    <View style={[styles.chart, { width }]}>
      <Svg width={width} height={CHART_HEIGHT}>
        <Defs>
          <Pattern id="dotDim" width={6} height={6} patternUnits="userSpaceOnUse">
            <Circle cx={3} cy={3} r={0.8} fill={color.chartDim} fillOpacity={0.25} />
          </Pattern>
          <Pattern id="dotLit" width={6} height={6} patternUnits="userSpaceOnUse">
            <Circle cx={3} cy={3} r={1.1} fill={color.chartLit} />
          </Pattern>
          <ClipPath id="areaClip">
            <Path d={p.area} />
          </ClipPath>
        </Defs>
        <Rect width={width} height={CHART_HEIGHT} fill="url(#dotDim)" />
        <Rect width={width} height={CHART_HEIGHT} fill="url(#dotLit)" clipPath="url(#areaClip)" opacity={0.6} />
        <Path
          d={`M0 ${p.openY.toFixed(1)} H${width}`}
          stroke={color.onDisplay2}
          strokeOpacity={0.5}
          strokeWidth={1}
          strokeDasharray="2 4"
          fill="none"
        />
        <Path d={p.line} stroke={color.chartLine} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" fill="none" />
        <Circle cx={p.last.x} cy={p.last.y} r={3.5} fill={color.accent} />
      </Svg>
      {still ? null : <Ping x={p.last.x} y={p.last.y} />}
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

const styles = StyleSheet.create({
  display: {
    height: 221,
    marginTop: 40,
    borderRadius: radius.card,
    backgroundColor: color.display,
    overflow: 'hidden',
    boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.05)',
  },
  top: { paddingHorizontal: 16, paddingTop: 16 },
  head: { height: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  balance: { height: 48, marginTop: 20, flexDirection: 'row', alignItems: 'baseline' },
  currency: { alignSelf: 'flex-start', marginTop: 6, marginRight: 4, fontFamily: font.light, fontSize: 25, lineHeight: 25, color: color.onDisplay2 },
  whole: { fontFamily: font.light, fontSize: 49, lineHeight: 48, letterSpacing: -1.47, color: color.onDisplay },
  cents: { fontFamily: font.light, fontSize: 25, lineHeight: 25, letterSpacing: -0.75, color: color.onDisplay2 },
  delta: { height: 16, marginTop: 4, flexDirection: 'row', alignItems: 'center', gap: 8 },
  flip: { transform: [{ rotate: '180deg' }] },
  deltaText: { fontFamily: font.mono, fontSize: 13, lineHeight: 16, color: color.onDisplay },
  when: { fontFamily: font.mono, fontSize: 10, letterSpacing: 0.8, textTransform: 'uppercase', color: color.onDisplay2 },
  chart: { position: 'absolute', left: 0, bottom: 0, height: CHART_HEIGHT },
  ping: { position: 'absolute', width: 14, height: 14, borderRadius: 7, borderWidth: 1.5, borderColor: color.accent },
});
