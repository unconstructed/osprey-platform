import type { AccountMode } from '@osprey/shared';
import { useState } from 'react';
import { Animated, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';

import { useFadeIn, useTweenedNumber } from '../hooks/motion';
import { formatSignedPct, formatSignedUsd, formatUsd, splitUsd } from '../lib/format';
import type { Period } from '../hooks/useValueHistory';
import { color, font, radius, shadow, text } from '../theme';
import { ChartChange, DotChart } from './DotChart';
import { Hint } from './Hint';
import { Label, Led, Meta, Skeleton } from './ui';

// The dark balance display. Its proportions follow the golden ratio:
// 358 x 221, split 137 (text) over 84 (chart).

const CHART_HEIGHT = 84;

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
  const demo = mode === 'demo';
  const label = demo ? 'Demo' : mode === 'real' ? 'Real money' : 'Live';
  // A Live/Demo switch crossfades the numbers instead of counting from one to the other.
  const modeFade = useFadeIn(mode);
  // Pulsing shapes while it loads; a status (nothing to load) shows a dim dash instead.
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
          <View style={styles.labelRow}>
            <Label n="01" title="Balance" dark />
            <Hint id="balance" dark />
          </View>
          <Meta dark led={<Led on tint={demo ? color.mustard : mode === 'real' ? color.danger : color.accent} />}>
            {label}
          </Meta>
        </View>
        <Animated.View style={{ opacity: modeFade }}>
          <View style={styles.balance}>
            {balanceUsd === null && !status ? (
              <View style={styles.digitsSkeleton}>
                <Skeleton width={160} height={40} radius={radius.inner} dark />
              </View>
            ) : (
              <Hero key={mode} value={balanceUsd} />
            )}
          </View>
          <View style={styles.delta}>
            {period ? (
              <ChartChange
                sign={Math.abs(period.changeUsd) < 0.005 ? 0 : Math.sign(period.changeUsd)}
                figures={[formatSignedUsd(period.changeUsd), formatSignedPct(period.changePct, 2)]}
                when={period.when}
              />
            ) : status ? (
              <Text style={styles.when}>{status}</Text>
            ) : (
              <Skeleton width={140} height={12} dark />
            )}
          </View>
        </Animated.View>
      </View>
      {width > 0 ? <DotChart values={period?.values ?? FLAT} width={width} height={CHART_HEIGHT} still={still || !period} style={styles.chart} /> : null}
    </View>
  );
}

/** The big number: tabular digits that glide to each new value. */
function Hero({ value }: { value: number | null }) {
  const shown = useTweenedNumber(value);
  if (shown === null) {
    return (
      <>
        <Text style={styles.currency}>$</Text>
        <Text style={[styles.whole, styles.dim]}>—</Text>
      </>
    );
  }
  const { whole, cents } = splitUsd(shown);
  return (
    <>
      <Text style={styles.currency}>$</Text>
      <Text style={styles.whole}>
        {whole}
        <Text style={styles.cents}>{cents}</Text>
      </Text>
    </>
  );
}

const styles = StyleSheet.create({
  display: {
    height: 221,
    marginTop: 40,
    borderRadius: radius.card,
    backgroundColor: color.display,
    overflow: 'hidden',
    // A lit top edge in onDisplay, never pure white.
    boxShadow: shadow.displayEdge,
  },
  top: { paddingHorizontal: 16, paddingTop: 16 },
  head: { height: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  labelRow: { flexDirection: 'row', alignItems: 'center' },
  balance: { height: 56, marginTop: 12, flexDirection: 'row', alignItems: 'baseline' },
  digitsSkeleton: { height: 56, justifyContent: 'center' },
  currency: { alignSelf: 'flex-start', marginTop: 8, marginRight: 4, fontFamily: font.light, fontSize: 25, lineHeight: 28, color: color.onDisplay2, fontVariant: ['tabular-nums'] },
  whole: text.hero,
  dim: { color: color.onDisplay2 },
  cents: { fontFamily: font.light, fontSize: 25, letterSpacing: -0.75, color: color.onDisplay2, fontVariant: ['tabular-nums'] },
  delta: { height: 16, marginTop: 4, flexDirection: 'row', alignItems: 'center', gap: 8 },
  when: { flexShrink: 1, fontFamily: font.mono, fontSize: 11, lineHeight: 16, letterSpacing: 0.88, textTransform: 'uppercase', color: color.onDisplay2 },
  chart: { position: 'absolute', left: 0, bottom: 0 },
});
