import { Animated, StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import Svg, { Line, Path } from 'react-native-svg';

import { Card, Led, Meta, Skeleton, Tap } from '../../components/ui';
import { useReducedMotion, useTickFlash } from '../../hooks/motion';
import { usePriceHealth, type PriceHealth } from '../../hooks/prices';
import { formatPrice } from '../../lib/format';
import { usePrices } from '../../state/prices';
import { color, radius, text } from '../../theme';

// Small pieces the Trade screens share: the honest prices light, a live price that
// flashes the way it moved, preset keys, and printed readout lines.

const HEALTH_WORDS: Record<PriceHealth, string> = {
  live: 'Live prices',
  late: 'Prices late',
  offline: 'Prices offline',
  loading: 'Loading prices',
};

/** "Live prices" with a lit light that glows on each new price; late, offline or loading: an empty ring. */
export function PriceMeta() {
  const health = usePriceHealth();
  const { updatedAt } = usePrices();
  const live = health === 'live';
  return <Meta led={<Led on={live} pulseKey={live ? (updatedAt ?? undefined) : undefined} />}>{HEALTH_WORDS[health]}</Meta>;
}

/** A small filled triangle: the way the price last moved. Ink up, the loss colour down. */
function TickGlyph({ dir }: { dir: 'up' | 'down' }) {
  return (
    <Svg width={8} height={6} viewBox="0 0 8 6">
      <Path d={dir === 'up' ? 'M0 6L4 0L8 6Z' : 'M0 0L8 0L4 6Z'} fill={dir === 'up' ? color.ink : color.loss} />
    </Svg>
  );
}

/**
 * A live price. Each new price washes behind it (ink up, the loss colour down) with a
 * small ▲ or ▼ beside it, fading over about 700 ms; under reduced motion the ▲ or ▼
 * stays for the last move. While prices load, a skeleton; with none, a dash.
 */
export function PriceTag({
  price,
  loading,
  style,
  skeleton = { width: 72, height: 16 },
  glyphSide = 'left',
}: {
  price: number | undefined;
  loading: boolean;
  style: StyleProp<TextStyle>;
  skeleton?: { width: number; height: number };
  glyphSide?: 'left' | 'right';
}) {
  const reduced = useReducedMotion();
  const { dir, opacity } = useTickFlash(price);
  if (price === undefined) {
    return loading ? (
      <View style={[styles.skeletonLine, { height: skeleton.height + 4 }]}>
        <Skeleton width={skeleton.width} height={skeleton.height} />
      </View>
    ) : (
      <Text style={[style, styles.dim]}>—</Text>
    );
  }
  const glyph = dir ? (
    <Animated.View pointerEvents="none" style={{ opacity: reduced ? 1 : opacity }}>
      <TickGlyph dir={dir} />
    </Animated.View>
  ) : null;
  return (
    <View style={[styles.tag, glyphSide === 'right' && styles.tagStart]}>
      <Animated.View pointerEvents="none" style={[styles.wash, { backgroundColor: dir === 'down' ? color.lossWash : color.inkWash, opacity }]} />
      {glyphSide === 'left' ? glyph : null}
      <Text style={style} numberOfLines={1}>
        {formatPrice(price)}
      </Text>
      {glyphSide === 'right' ? glyph : null}
    </View>
  );
}

/** One preset key ("$100", "All cash"): sunk, ink while it's the chosen amount. */
export function Chip({ label, onPress, on = false, accessibilityLabel }: { label: string; onPress: () => void; on?: boolean; accessibilityLabel?: string }) {
  return (
    <Tap
      onPress={onPress}
      haptic="select"
      hoverOverlay={on ? undefined : color.inkWash}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: on }}
      style={[styles.chip, on && styles.chipOn]}
    >
      <Text style={[styles.chipText, on && styles.chipTextOn]} numberOfLines={1}>
        {label}
      </Text>
    </Tap>
  );
}

export type ReadoutLine = { label: string; value: string; strong?: boolean };

/** Printed lines: a mono label, a dotted leader, the figure. The `strong` line is the one that matters. */
export function Readout({ lines }: { lines: ReadoutLine[] }) {
  return (
    <View style={styles.readout}>
      {lines.map((l) => (
        <View key={l.label} style={styles.readoutLine} accessible accessibilityLabel={`${l.label}: ${l.value}`}>
          <Text style={[text.label, l.strong && text.labelStrong]}>{l.label}</Text>
          <View style={styles.leader}>
            <Svg width="100%" height={1}>
              <Line x1="0" y1="0.5" x2="100%" y2="0.5" stroke={color.ink2} strokeWidth={1} strokeDasharray="1 3" />
            </Svg>
          </View>
          <Text style={[styles.readoutValue, l.strong && styles.readoutStrong]} numberOfLines={1}>
            {l.value}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** While the account loads: free cash and the total, sized like the real card. */
export function MoneySkeleton() {
  return (
    <Card>
      <View style={styles.moneySkeleton} accessibilityRole="progressbar" accessibilityLabel="Loading your money" aria-busy>
        <View>
          <Skeleton width={72} height={12} />
          <Skeleton width={180} height={32} style={styles.gap8} />
        </View>
        <View style={styles.end}>
          <Skeleton width={40} height={12} />
          <Skeleton width={96} height={16} style={styles.gap8} />
        </View>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  end: { alignItems: 'flex-end' },
  dim: { color: color.ink2 },
  skeletonLine: { justifyContent: 'center' },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tagStart: { alignSelf: 'flex-start' },
  wash: { position: 'absolute', top: -2, bottom: -2, left: -6, right: -6, borderRadius: 4 },
  chip: { flex: 1, height: 44, borderRadius: radius.key, backgroundColor: color.sunk, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  chipOn: { backgroundColor: color.ink },
  chipText: { fontFamily: text.readout.fontFamily, fontSize: 13, color: color.ink, fontVariant: ['tabular-nums'] },
  chipTextOn: { color: color.onDisplay },
  readout: { gap: 8 },
  readoutLine: { flexDirection: 'row', alignItems: 'center', minHeight: 20 },
  leader: { flex: 1, height: 1, marginHorizontal: 8, opacity: 0.4 },
  readoutValue: { ...StyleSheet.flatten(text.readout), color: color.ink },
  readoutStrong: { fontSize: 16, lineHeight: 20 },
  moneySkeleton: { padding: 16, paddingBottom: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
});
