import { CASH, COIN_NAMES, type Coin, type Holding } from '@osprey/shared';
import { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useReducedMotion } from '../hooks/motion';
import { formatSignedUsd, formatUsd } from '../lib/format';
import type { Change } from '../lib/insights';
import { color, duration, ease, font, text } from '../theme';
import { EmptyState, Notice } from './StateView';
import { Card, Skeleton } from './ui';

// What is held: a bar sized by share, then one row per coin. A coin whose price is
// late still gets its row (with a dash), so nothing held ever looks missing; while
// any price is late, no shares are shown, because they would leave that coin out.

/** Each holding with its share of the total, from 0 to 1. */
export function withShares(holdings: Holding[]) {
  const total = holdings.reduce((sum, h) => sum + h.valueUsd, 0);
  return holdings.map((h) => ({ ...h, share: total > 0 ? h.valueUsd / total : 0 }));
}

/** "3 assets" (priced or not), or "…" while loading. */
export function holdingsMeta(holdings: Holding[], pending: readonly Coin[] = [], loading = false): string {
  if (loading) return '…';
  const n = holdings.length + pending.length;
  return `${n} ${n === 1 ? 'asset' : 'assets'}`;
}

/** "Prices for BTC are late, …": names up to three coins, then just counts them. */
export function lateText(pending: readonly Coin[]): string {
  const names =
    pending.length > 3
      ? `${pending.length} coins`
      : pending.length > 1
        ? `${pending.slice(0, -1).join(', ')} and ${pending[pending.length - 1]}`
        : pending[0];
  return `Prices for ${names} are late, so the mix is hidden.`;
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
  compact = false,
  onRetry,
  retrying = false,
  onRetryPrices,
  fetchingPrices = false,
  onGetTestMoney,
  style,
}: {
  state: HoldingsState;
  /** Priced holdings, biggest first. */
  holdings: Holding[];
  /** Held coins whose price is late (loading is the 'loading' state, not this). */
  pending?: readonly Coin[];
  tints: Partial<Record<Coin, string>>;
  /** Demo calls its cash "Cash", and shows each coin's change since it was bought. */
  demo: boolean;
  changes?: Partial<Record<Coin, Change | null>>;
  /** A narrow column: each coin's symbol goes under its name, so the name is never cut. */
  compact?: boolean;
  onRetry?: () => void;
  /** A Try again is reading the wallet: its button spins and ignores presses. */
  retrying?: boolean;
  /** Fetch prices again, offered while a price is late. */
  onRetryPrices?: () => void;
  /** A price fetch is running: that Try again spins and ignores presses. */
  fetchingPrices?: boolean;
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
      compact={compact}
      onRetryPrices={onRetryPrices}
      fetchingPrices={fetchingPrices}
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
  compact,
  onRetryPrices,
  fetchingPrices,
  style,
}: {
  holdings: Holding[];
  pending: readonly Coin[];
  tints: Partial<Record<Coin, string>>;
  demo: boolean;
  changes?: Partial<Record<Coin, Change | null>>;
  compact: boolean;
  onRetryPrices?: () => void;
  fetchingPrices: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const shares = withShares(holdings);
  // Coins here on the first draw start at their size; coins bought later grow in.
  const [initial] = useState(() => new Set(shares.map((h) => h.coin)));
  // A late price would make every share wrong (Cash at 100%, say): say so instead.
  const late = pending.length > 0;
  const onlyCash = !late && shares.length === 1 && shares[0].coin === CASH;
  return (
    <Card padded style={style}>
      {late ? (
        <Notice
          tone="info"
          body={lateText(pending)}
          action={onRetryPrices ? { label: 'Try again', onPress: onRetryPrices, loading: fetchingPrices } : undefined}
        />
      ) : (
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
      )}
      {onlyCash && demo ? (
        <Text style={[text.fine, styles.hint]} numberOfLines={2}>
          All cash for now. Coins you buy show here.
        </Text>
      ) : null}
      <View style={styles.legend}>
        {shares.map((h) => (
          <Row
            key={h.coin}
            coin={h.coin}
            demo={demo}
            compact={compact}
            tint={tints[h.coin] ?? color.ink2}
            share={late ? null : h.share}
            valueUsd={h.valueUsd}
            change={demo && h.coin !== CASH ? (changes?.[h.coin] ?? null) : null}
          />
        ))}
        {pending.map((c) => (
          <Row key={c} coin={c} demo={demo} compact={compact} tint={tints[c] ?? color.ink2} share={null} valueUsd={null} change={null} />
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
  compact,
  tint,
  share,
  valueUsd,
  change,
}: {
  coin: Coin;
  demo: boolean;
  compact: boolean;
  tint: string;
  /** Null while any price is late: a dash. */
  share: number | null;
  /** Null when this coin's price is late. */
  valueUsd: number | null;
  change: Change | null;
}) {
  const shown = share === null ? null : pct(share);
  const flash = useFlash(shown);
  const name = nameOf(coin, demo);
  const symbol = symbolOf(coin, demo);
  const label =
    valueUsd === null
      ? `${name}, price late`
      : `${name}, ${shown ? `${shown}, ` : ''}${formatUsd(valueUsd)}${change ? `, ${formatSignedUsd(change.changeUsd)} since bought` : ''}`;
  return (
    <View style={styles.item} accessible accessibilityLabel={label}>
      <View style={[styles.swatch, { backgroundColor: tint }]} />
      {compact ? (
        <View style={styles.nameCol}>
          <Text style={styles.name} numberOfLines={1}>
            {name}
          </Text>
          <Text style={text.small} numberOfLines={1}>
            {symbol}
          </Text>
        </View>
      ) : (
        <Text style={[styles.name, styles.nameCol]} numberOfLines={1}>
          {name}
          <Text style={styles.symbol}>{`  ${symbol}`}</Text>
        </Text>
      )}
      <Animated.Text style={[styles.pct, { backgroundColor: flash }]}>{shown ?? '—'}</Animated.Text>
      <View style={styles.valueCol}>
        {valueUsd === null ? (
          // A dim dash, like the balance's when a price fails: never a skeleton that pulses on.
          <>
            <Text style={[text.number, styles.value, styles.dim]}>—</Text>
            <Text style={text.small} numberOfLines={1}>
              Price late
            </Text>
          </>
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
    </View>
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
  bar: { flexDirection: 'row', gap: 4, height: 16 },
  segment: { borderRadius: 2 },
  first: { borderTopLeftRadius: 4, borderBottomLeftRadius: 4 },
  last: { borderTopRightRadius: 4, borderBottomRightRadius: 4 },
  hint: { marginTop: 12 },
  legend: { marginTop: 8 },
  item: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8 },
  skeletonRow: { height: 48, justifyContent: 'center' },
  swatch: { width: 12, height: 12, borderRadius: 2 },
  nameCol: { flex: 1, minWidth: 0 },
  name: { fontFamily: font.regular, fontSize: 16, lineHeight: 20, color: color.ink },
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
  dim: { color: color.ink2 },
  change: { fontFamily: font.mono, fontSize: 11, lineHeight: 16, color: color.ink2, fontVariant: ['tabular-nums'] },
  loss: { color: color.loss },
});
