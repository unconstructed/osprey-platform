import { CASH, COIN_NAMES, type Coin, type Holding } from '@osprey/shared';
import { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useReducedMotion } from '../hooks/motion';
import { formatSignedUsd, formatUsd } from '../lib/format';
import type { Change } from '../lib/insights';
import { color, duration, ease, font, text } from '../theme';
import { EmptyState, Notice } from './StateView';
import { Card, Skeleton, Tap } from './ui';

// What is held: a bar sized by share, then one row per coin. Coins without a price
// yet still get their row (with a skeleton), so nothing held ever looks missing.

/** Each holding with its share of the total, from 0 to 1. */
export function withShares(holdings: Holding[]) {
  const total = holdings.reduce((sum, h) => sum + h.valueUsd, 0);
  return holdings.map((h) => ({ ...h, share: total > 0 ? h.valueUsd / total : 0 }));
}

/** "3 assets", or "…" until everything held has a price. */
export function holdingsMeta(holdings: Holding[], pending: readonly Coin[] = [], loading = false): string {
  if (loading || pending.length > 0) return '…';
  return `${holdings.length} ${holdings.length === 1 ? 'asset' : 'assets'}`;
}

const pct = (share: number) => `${(share * 100).toFixed(1)}%`;
const SEGMENT_MS = 250;
const FLASH_MS = 300;

export type HoldingsState = 'loading' | 'failed' | 'empty' | 'ready';

export function HoldingsCard({
  state,
  holdings,
  pending = [],
  tints,
  demo,
  changes,
  planets = [],
  onPressCoin,
  onRetry,
  retrying = false,
  onGetTestMoney,
  style,
}: {
  state: HoldingsState;
  /** Priced holdings, biggest first. */
  holdings: Holding[];
  /** Held coins with no price yet. */
  pending?: readonly Coin[];
  tints: Partial<Record<Coin, string>>;
  /** Demo calls its cash "Cash", and shows each coin's change since it was bought. */
  demo: boolean;
  changes?: Partial<Record<Coin, Change | null>>;
  /** Coins drawn as planets: their rows pulse them. */
  planets?: readonly Coin[];
  onPressCoin?: (coin: Coin) => void;
  onRetry?: () => void;
  /** A Try again is reading the wallet: its button spins and ignores presses. */
  retrying?: boolean;
  onGetTestMoney?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  if (state === 'loading') return <HoldingsSkeleton style={style} />;
  if (state === 'failed') {
    return (
      <Card padded style={style}>
        <Notice tone="error" body="Your wallet didn't load." action={onRetry ? { label: 'Try again', onPress: onRetry, loading: retrying } : undefined} />
      </Card>
    );
  }
  if (state === 'empty') {
    return (
      <Card style={style}>
        <EmptyState
          icon="account"
          title="Your test wallet is empty"
          body="Get free test USDC and ETH to try Live."
          action={onGetTestMoney ? { label: 'Get test money', onPress: onGetTestMoney } : undefined}
        />
      </Card>
    );
  }
  return (
    <Ready
      holdings={holdings}
      pending={pending}
      tints={tints}
      demo={demo}
      changes={changes}
      planets={planets}
      onPressCoin={onPressCoin}
      style={style}
    />
  );
}

function Ready({
  holdings,
  pending,
  tints,
  demo,
  changes,
  planets,
  onPressCoin,
  style,
}: {
  holdings: Holding[];
  pending: readonly Coin[];
  tints: Partial<Record<Coin, string>>;
  demo: boolean;
  changes?: Partial<Record<Coin, Change | null>>;
  planets: readonly Coin[];
  onPressCoin?: (coin: Coin) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const shares = withShares(holdings);
  // Coins here on the first draw start at their size; coins bought later grow in.
  const [initial] = useState(() => new Set(shares.map((h) => h.coin)));
  const onlyCash = pending.length === 0 && shares.length === 1 && shares[0].coin === CASH;
  return (
    <Card padded style={style}>
      <View
        style={styles.bar}
        accessible
        accessibilityLabel={`Allocation: ${shares.map((h) => `${nameOf(h.coin, demo)} ${pct(h.share)}`).join(', ')}`}
      >
        {shares.map((h, i) => (
          <Segment
            key={h.coin}
            share={h.share}
            tint={tints[h.coin] ?? color.ink2}
            grow={!initial.has(h.coin)}
            first={i === 0}
            last={i === shares.length - 1}
          />
        ))}
      </View>
      {onlyCash && demo ? (
        <Text style={[text.fine, styles.hint]} numberOfLines={2}>
          All cash for now. Coins you buy show here and as planets.
        </Text>
      ) : null}
      <View style={styles.legend}>
        {shares.map((h) => (
          <Row
            key={h.coin}
            coin={h.coin}
            demo={demo}
            tint={tints[h.coin] ?? color.ink2}
            share={h.share}
            valueUsd={h.valueUsd}
            change={demo && h.coin !== CASH ? (changes?.[h.coin] ?? null) : null}
            onPress={onPressCoin && planets.includes(h.coin) ? () => onPressCoin(h.coin) : undefined}
          />
        ))}
        {pending.map((c) => (
          <Row key={c} coin={c} demo={demo} tint={tints[c] ?? color.ink2} share={null} valueUsd={null} change={null} />
        ))}
      </View>
    </Card>
  );
}

const nameOf = (coin: Coin, demo: boolean) => (demo && coin === CASH ? 'Cash' : COIN_NAMES[coin]);
const symbolOf = (coin: Coin, demo: boolean) => (demo && coin === CASH ? 'USD' : coin);

/** One coin's share of the bar, gliding to each new size (250 ms). */
function Segment({ share, tint, grow, first, last }: { share: number; tint: string; grow: boolean; first: boolean; last: boolean }) {
  const reduced = useReducedMotion();
  const [flex] = useState(() => new Animated.Value(grow && !reduced ? 0 : share));
  useEffect(() => {
    if (reduced) {
      flex.setValue(share);
      return;
    }
    // Flex is a layout prop, so this runs on the JavaScript driver.
    const a = Animated.timing(flex, { toValue: share, duration: SEGMENT_MS, easing: ease.outExpo, useNativeDriver: false });
    a.start();
    return () => a.stop();
  }, [share, reduced, flex]);
  return <Animated.View style={[styles.segment, { flex, backgroundColor: tint }, first && styles.first, last && styles.last]} />;
}

function Row({
  coin,
  demo,
  tint,
  share,
  valueUsd,
  change,
  onPress,
}: {
  coin: Coin;
  demo: boolean;
  tint: string;
  /** Null while the coin has no price. */
  share: number | null;
  valueUsd: number | null;
  change: Change | null;
  /** Pulses this coin's planet. */
  onPress?: () => void;
}) {
  const shown = share === null ? null : pct(share);
  const flash = useFlash(shown);
  const name = nameOf(coin, demo);
  const label =
    share === null || valueUsd === null
      ? `${name}, price late`
      : `${name}, ${pct(share)}, ${formatUsd(valueUsd)}${change ? `, ${formatSignedUsd(change.changeUsd)} since bought` : ''}`;
  const content = (
    <>
      <View style={[styles.swatch, { backgroundColor: tint }]} />
      <Text style={styles.name} numberOfLines={1}>
        {name}
        <Text style={styles.symbol}>{`  ${symbolOf(coin, demo)}`}</Text>
      </Text>
      <Animated.Text style={[styles.pct, { backgroundColor: flash }]}>{shown ?? 'Price late'}</Animated.Text>
      <View style={styles.valueCol}>
        {valueUsd === null ? (
          <Skeleton width={72} height={16} />
        ) : (
          <Text style={[text.number, styles.value]} numberOfLines={1}>
            {formatUsd(valueUsd)}
          </Text>
        )}
        {change ? (
          <Text style={[styles.change, change.changeUsd < 0 && styles.loss]} numberOfLines={1}>
            {formatSignedUsd(change.changeUsd)}
          </Text>
        ) : null}
      </View>
    </>
  );
  if (!onPress) {
    return (
      <View style={styles.item} accessible accessibilityLabel={label}>
        {content}
      </View>
    );
  }
  return (
    <Tap
      feedback="highlight"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Pulses its planet in the sky above"
      style={styles.item}
    >
      {content}
    </Tap>
  );
}

/** A background that flashes sunk and fades to clear each time `value` changes (not on the first). */
function useFlash(value: string | null) {
  const reduced = useReducedMotion();
  const [t] = useState(() => new Animated.Value(0));
  const last = useRef(value);
  useEffect(() => {
    const before = last.current;
    last.current = value;
    if (before === null || value === null || before === value) return;
    t.setValue(1);
    const a = Animated.timing(t, { toValue: 0, duration: reduced ? duration.reduced : FLASH_MS, easing: ease.inOut, useNativeDriver: false });
    a.start();
    return () => a.stop();
  }, [value, reduced, t]);
  return t.interpolate({ inputRange: [0, 1], outputRange: [color.sunkClear, color.sunk] });
}

function HoldingsSkeleton({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <Card padded style={style}>
      <Skeleton width="100%" height={16} />
      <View style={styles.legend}>
        {[0, 1, 2].map((i) => (
          <View key={i} style={styles.skeletonRow}>
            <Skeleton width="100%" height={32} />
          </View>
        ))}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', gap: 2, height: 16 },
  segment: { borderRadius: 2 },
  first: { borderTopLeftRadius: 4, borderBottomLeftRadius: 4 },
  last: { borderTopRightRadius: 4, borderBottomRightRadius: 4 },
  hint: { marginTop: 12 },
  legend: { marginTop: 8 },
  // 48 tall: each row is a target. The highlight reaches 8 into the card's padding.
  item: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: -8, paddingHorizontal: 8, borderRadius: 8 },
  skeletonRow: { height: 48, justifyContent: 'center' },
  swatch: { width: 12, height: 12, borderRadius: 2 },
  name: { flex: 1, minWidth: 0, fontFamily: font.regular, fontSize: 16, lineHeight: 20, color: color.ink },
  symbol: { fontFamily: font.mono, fontSize: 11, letterSpacing: 0.66, color: color.ink2 },
  pct: {
    minWidth: 48,
    paddingHorizontal: 4,
    borderRadius: 4,
    textAlign: 'right',
    fontFamily: font.mono,
    fontSize: 13,
    lineHeight: 20,
    color: color.ink2,
    fontVariant: ['tabular-nums'],
  },
  valueCol: { minWidth: 80, alignItems: 'flex-end' },
  value: { textAlign: 'right' },
  change: { fontFamily: font.mono, fontSize: 11, lineHeight: 16, color: color.ink2, fontVariant: ['tabular-nums'] },
  loss: { color: color.loss },
});
