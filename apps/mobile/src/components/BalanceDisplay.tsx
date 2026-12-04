import type { AccountMode } from '@osprey/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type PointerEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Svg, { Circle, ClipPath, Defs, Line, Path, Pattern, Rect } from 'react-native-svg';

import { useLayout } from '../hooks/layout';
import { NATIVE_DRIVER, useFadeIn, useLoop, useTweenedNumber } from '../hooks/motion';
import type { Period } from '../hooks/useValueHistory';
import { chartPaths, nearestIndex, type ChartPaths } from '../lib/chart';
import { formatDay, formatSignedPct, formatSignedUsd, formatUsd, formatWhen, splitUsd } from '../lib/format';
import { haptics } from '../lib/haptics';
import type { RangeKey } from '../lib/ranges';
import { color, duration, ease, font, radius, text } from '../theme';
import { Label, Led, Meta, Skeleton, TextButton } from './ui';

// The dark balance display: a 136-tall text block (144 from tablet up, where cards
// pad 24) over a dot-matrix chart (64, 84 or 120 tall, by screen). Orange only for the
// live dot and its ping; nothing orange stands in for something still loading.

/** The text block's height with phone padding (16). Wider padding adds what it adds. */
export const DISPLAY_TEXT_HEIGHT = 136;
const PHONE_PAD = 16;

/** The text block's height with this card padding. */
export const displayTextHeight = (cardPad: number) => DISPLAY_TEXT_HEIGHT + cardPad - PHONE_PAD;
const PING_EASING = Easing.out(Easing.quad);
const REVEAL_MS = 400;
/** How far a finger moves sideways before a drag on the chart counts as a scrub. */
const SCRUB_SLOP = 6;

/** In place of the change row: something went wrong (with a way to try again), or there's nothing to show. */
export type BalanceNote = { text: string; onRetry?: () => void; busy?: boolean };

export function BalanceDisplay({
  mode,
  balanceUsd,
  period,
  range,
  note,
  status,
  zeroText = 'No change yet',
  chartHeight,
  still,
  style,
}: {
  mode: AccountMode;
  /** Null while it loads (or when there's nothing to show; see `status`). */
  balanceUsd: number | null;
  /** Null while the history loads. */
  period: Period | null;
  range: RangeKey;
  /** Replaces the change row: an error and its Try again. */
  note?: BalanceNote | null;
  /** Nothing to load here (logged out, say): a dash for the number and this in the change row. */
  status?: string;
  /** What a period without any change says. */
  zeroText?: string;
  chartHeight: number;
  still: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const [width, setWidth] = useState(0);
  const [scrub, setScrub] = useState<number | null>(null);
  // Inset like every other card: 16 on phones, 24 from tablet up.
  const { cardPad } = useLayout();
  const textHeight = displayTextHeight(cardPad);
  const demo = mode === 'demo';
  const label = demo ? 'Demo' : 'Live';
  // A Live/Demo switch crossfades the numbers instead of counting from one to the other.
  const modeFade = useFadeIn(mode);

  const points = period?.values.length ?? 0;
  const scrubIndex = scrub !== null && scrub < points ? scrub : null;
  const scrubValue = scrubIndex !== null && period ? period.values[scrubIndex] : null;
  // A failure (a note) shows the dim dash, never a skeleton that keeps pulsing.
  const loading = balanceUsd === null && !status && !note;

  const summary =
    balanceUsd === null
      ? `${label} balance: ${note?.text ?? status ?? 'loading'}`
      : `${label} balance ${formatUsd(balanceUsd)}.${period ? ` ${period.when}: ${formatSignedUsd(period.changeUsd)}, ${formatSignedPct(period.changePct, 2)}` : ''}`;

  let delta;
  if (note) {
    delta = (
      <>
        <Text style={[styles.when, styles.noteText]} numberOfLines={1}>
          {note.text}
        </Text>
        {note.onRetry ? (
          <TextButton label="Try again" tone="onDisplay" onPress={note.onRetry} loading={note.busy} style={styles.retry} />
        ) : null}
      </>
    );
  } else if (status) {
    delta = <Text style={styles.when}>{status}</Text>;
  } else if (balanceUsd === null || !period) {
    delta = <Skeleton width={140} height={12} dark />;
  } else if (scrubIndex !== null && scrubValue !== null) {
    const change = scrubValue - period.values[0];
    const base = period.values[0];
    delta = (
      <Change
        changeUsd={change}
        changePct={base ? (change / base) * 100 : 0}
        when={pointLabel(period.times[scrubIndex], range)}
      />
    );
  } else if (Math.abs(period.changeUsd) < 0.005) {
    delta = (
      <>
        <View style={styles.flat} />
        <Text style={styles.when}>{zeroText}</Text>
      </>
    );
  } else {
    delta = <Change changeUsd={period.changeUsd} changePct={period.changePct} when={period.when} />;
  }

  return (
    <View
      style={[styles.display, { height: textHeight + chartHeight }, style]}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      // A Try again inside has to stay reachable, so the summary only groups the rest.
      accessible={!note?.onRetry}
      accessibilityLabel={note?.onRetry ? undefined : summary}
    >
      <View style={{ height: textHeight, paddingHorizontal: cardPad, paddingTop: cardPad }}>
        <View style={styles.head}>
          <Label n="01" title="Balance" dark />
          <Meta dark led={<Led on tint={demo ? color.mustard : color.accent} />}>
            {label}
          </Meta>
        </View>
        <Animated.View style={{ opacity: modeFade }}>
          <View style={styles.balance}>
            {loading ? (
              <View style={styles.digitsSkeleton}>
                <Skeleton width={160} height={40} radius={radius.inner} dark />
              </View>
            ) : (
              <Hero key={mode} value={scrubValue ?? balanceUsd} scrubbing={scrubValue !== null} />
            )}
          </View>
          <View style={styles.delta}>{delta}</View>
        </Animated.View>
      </View>
      {width > 0 ? (
        <Chart
          period={period}
          range={range}
          width={width}
          height={chartHeight}
          still={still}
          loading={!period && !note && !status}
          scrub={scrubIndex}
          onScrub={setScrub}
        />
      ) : null}
    </View>
  );
}

/** "14:05" over a day or a week, "28 Nov" over longer ranges. */
function pointLabel(unixSec: number | undefined, range: RangeKey): string {
  if (unixSec === undefined) return '';
  const iso = new Date(unixSec * 1000).toISOString();
  return range === '1D' || range === '1W' ? formatWhen(iso) : formatDay(iso);
}

/** The big number: tabular digits that glide to each new value, or follow a scrub exactly. */
function Hero({ value, scrubbing }: { value: number | null; scrubbing: boolean }) {
  const shown = useTweenedNumber(value, { enabled: !scrubbing });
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
      <Text style={styles.whole} testID="balance-hero">
        {whole}
        <Text style={styles.cents}>{cents}</Text>
      </Text>
    </>
  );
}

/** The change row: a triangle that points the way it moved (a flat bar for no change), the change and when. */
function Change({ changeUsd, changePct, when }: { changeUsd: number; changePct: number; when: string }) {
  return (
    <>
      {Math.abs(changeUsd) < 0.005 ? (
        <View style={styles.flat} />
      ) : (
        <Svg width={8} height={7} viewBox="0 0 8 7" style={changeUsd < 0 ? styles.flip : undefined}>
          <Path d="M4 0 8 7H0z" fill={color.onDisplay} />
        </Svg>
      )}
      <Text style={styles.deltaText}>{formatSignedUsd(changeUsd)}</Text>
      <Text style={styles.deltaText}>{formatSignedPct(changePct, 2)}</Text>
      <Text style={styles.when} numberOfLines={1}>
        {when}
      </Text>
    </>
  );
}

/** The chart's drag, outside React's renders: what it reads is set after each render. */
class Scrubber {
  private count = 0;
  private width = 0;
  private onScrub: (i: number | null) => void = () => undefined;

  update(count: number, width: number, onScrub: (i: number | null) => void) {
    this.count = count;
    this.width = width;
    this.onScrub = onScrub;
  }

  private at(x: number) {
    if (this.count > 1) this.onScrub(nearestIndex(x, this.count, this.width));
  }

  // A finger landing takes nothing: a page scroll that starts on the chart never ticks
  // or flashes a past value. Only a sideways drag past the slop starts the scrub (and its tick).
  readonly pan = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_, g) => this.count > 1 && Math.abs(g.dx) > SCRUB_SLOP && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderGrant: (e: GestureResponderEvent) => {
      haptics.select();
      this.at(e.nativeEvent.locationX);
    },
    onPanResponderMove: (e: GestureResponderEvent) => this.at(e.nativeEvent.locationX),
    onPanResponderRelease: () => this.onScrub(null),
    onPanResponderTerminate: () => this.onScrub(null),
    // A vertical swipe is the page scrolling: let it.
    onPanResponderTerminationRequest: () => true,
  });
}

type ChartProps = {
  period: Period | null;
  range: RangeKey;
  width: number;
  height: number;
  still: boolean;
  /** Nothing to draw yet: the dots pulse. */
  loading: boolean;
  scrub: number | null;
  onScrub: (i: number | null) => void;
};

/**
 * Dot-matrix chart: dim dots everywhere, lit dots under the line, a live dot at the end.
 * Drag (or move a mouse) across it to read any point.
 */
function Chart({ period, range, width, height, still, loading, scrub, onScrub }: ChartProps) {
  const values = period?.values;
  // A move of under half a percent stays small on the chart.
  const p = useMemo(
    () => (values ? chartPaths(values, width, height, undefined, undefined, undefined, Math.max(...values) * 0.005) : null),
    [values, width, height],
  );
  const pulse = useLoop(duration.pulse, loading);
  const dimOpacity = loading && !still ? pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.5, 1, 0.5], easing: ease.inOut }) : 1;
  // A new range crossfades in.
  const rangeFade = useFadeIn(range);

  // The line draws itself left to right when it arrives (a fade under reduced motion).
  const has = p !== null;
  const [reveal] = useState(() => new Animated.Value(has ? 1 : 0));
  useEffect(() => {
    if (!has) {
      reveal.setValue(0);
      return;
    }
    const a = Animated.timing(reveal, {
      toValue: 1,
      duration: still ? duration.reduced : REVEAL_MS,
      easing: ease.outExpo,
      useNativeDriver: false,
    });
    a.start();
    return () => a.stop();
  }, [has, still, reveal]);

  // Scrubbing: a finger drag (or a mouse drag), and on the web a mouse simply moving over it.
  const [scrubber] = useState(() => new Scrubber());
  useEffect(() => {
    scrubber.update(values?.length ?? 0, width, onScrub);
  });
  const pan = scrubber.pan;
  const onPointerMove = (e: PointerEvent) => {
    const n = e.nativeEvent as PointerEvent['nativeEvent'] & { offsetX?: number };
    if (n.pointerType !== 'mouse' || typeof n.offsetX !== 'number') return;
    const count = values?.length ?? 0;
    if (count > 1) onScrub(nearestIndex(n.offsetX, count, width));
  };
  const onPointerLeave = () => onScrub(null);

  const sp = p && scrub !== null ? p.points[scrub] : null;
  const clipWidth = reveal.interpolate({ inputRange: [0, 1], outputRange: [0, width] });

  return (
    <View style={[styles.chart, { width, height }]} testID="balance-chart">
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: dimOpacity }]}>
        <Svg width={width} height={height}>
          <Defs>
            <Pattern id="dotDim" width={6} height={6} patternUnits="userSpaceOnUse">
              <Circle cx={3} cy={3} r={0.8} fill={color.chartDim} fillOpacity={0.25} />
            </Pattern>
          </Defs>
          <Rect width={width} height={height} fill="url(#dotDim)" />
        </Svg>
      </Animated.View>
      {p ? (
        <Animated.View style={[StyleSheet.absoluteFill, { opacity: rangeFade }]}>
          <Animated.View style={[styles.reveal, still ? { width, opacity: reveal } : { width: clipWidth }]}>
            <Lines p={p} width={width} height={height} />
            {still ? null : <Ping x={p.last.x} y={p.last.y} />}
            {still ? null : <PingOnce x={p.last.x} y={p.last.y} value={values?.[values.length - 1]} />}
          </Animated.View>
        </Animated.View>
      ) : null}
      {sp ? (
        <Svg width={width} height={height} style={StyleSheet.absoluteFill} pointerEvents="none">
          <Line x1={sp.x} y1={0} x2={sp.x} y2={height} stroke={color.onDisplay2} strokeWidth={1} />
          <Circle cx={sp.x} cy={sp.y} r={4} fill={color.onDisplay} stroke={color.display} strokeWidth={1.5} />
        </Svg>
      ) : null}
      {/* Empty on purpose: touches land here, so their x is measured from the chart's left edge. */}
      <View
        style={StyleSheet.absoluteFill}
        {...pan.panHandlers}
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
    </View>
  );
}

function Lines({ p, width, height }: { p: ChartPaths; width: number; height: number }) {
  return (
    <Svg width={width} height={height}>
      <Defs>
        <Pattern id="dotLit" width={6} height={6} patternUnits="userSpaceOnUse">
          <Circle cx={3} cy={3} r={1.1} fill={color.chartLit} />
        </Pattern>
        <ClipPath id="areaClip">
          <Path d={p.area} />
        </ClipPath>
      </Defs>
      <Rect width={width} height={height} fill="url(#dotLit)" clipPath="url(#areaClip)" opacity={0.6} />
      <Path d={`M0 ${p.openY.toFixed(1)} H${width}`} stroke={color.onDisplay2} strokeOpacity={0.5} strokeWidth={1} strokeDasharray="2 4" fill="none" />
      <Path d={p.line} stroke={color.chartLine} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" fill="none" />
      <Circle cx={p.last.x} cy={p.last.y} r={3.5} fill={color.accent} />
    </Svg>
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

/** One wider ring each time the live value changes (never for the first value). */
function PingOnce({ x, y, value }: { x: number; y: number; value: number | undefined }) {
  const [t] = useState(() => new Animated.Value(1));
  const last = useRef(value);
  useEffect(() => {
    const before = last.current;
    last.current = value;
    if (before === undefined || value === undefined || before === value) return;
    t.setValue(0);
    const a = Animated.timing(t, { toValue: 1, duration: 900, easing: PING_EASING, useNativeDriver: NATIVE_DRIVER });
    a.start();
    return () => a.stop();
  }, [value, t]);
  return (
    <Animated.View
      style={[
        styles.ping,
        {
          left: x - 7,
          top: y - 7,
          opacity: t.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
          transform: [{ scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.6, 2.4] }) }],
        },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  display: {
    borderRadius: radius.card,
    backgroundColor: color.display,
    overflow: 'hidden',
    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.08)',
  },
  head: { height: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  balance: { height: 56, marginTop: 12, flexDirection: 'row', alignItems: 'baseline' },
  digitsSkeleton: { height: 56, justifyContent: 'center' },
  currency: { alignSelf: 'flex-start', marginTop: 8, marginRight: 4, fontFamily: font.light, fontSize: 25, lineHeight: 28, color: color.onDisplay2, fontVariant: ['tabular-nums'] },
  whole: text.hero,
  dim: { color: color.onDisplay2 },
  cents: { fontFamily: font.light, fontSize: 25, letterSpacing: -0.75, color: color.onDisplay2, fontVariant: ['tabular-nums'] },
  delta: { height: 16, marginTop: 4, flexDirection: 'row', alignItems: 'center', gap: 8 },
  flip: { transform: [{ rotate: '180deg' }] },
  flat: { width: 8, height: 2, backgroundColor: color.onDisplay2 },
  deltaText: { fontFamily: font.mono, fontSize: 13, lineHeight: 16, color: color.onDisplay, fontVariant: ['tabular-nums'] },
  when: { flexShrink: 1, fontFamily: font.mono, fontSize: 11, lineHeight: 16, letterSpacing: 0.88, textTransform: 'uppercase', color: color.onDisplay2 },
  noteText: { color: color.onDisplay },
  // 44 tall, centred on the 16-tall row.
  retry: { marginVertical: -14, marginLeft: 0 },
  chart: { position: 'absolute', left: 0, bottom: 0 },
  reveal: { position: 'absolute', left: 0, top: 0, bottom: 0, overflow: 'hidden' },
  ping: { position: 'absolute', width: 14, height: 14, borderRadius: 7, borderWidth: 1.5, borderColor: color.accent },
});
