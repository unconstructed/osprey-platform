import { type Coin, type Holding } from '@osprey/shared';
import { useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';

import { coinName } from '../state/coins';
import { useFadeIn } from '../hooks/motion';
import { formatUsd } from '../lib/format';
import { haptics } from '../lib/haptics';
import type { CashLine, PoolLine } from '../screens/home/summary';
import { color, font, poolTint, radius, text } from '../theme';
import { Icon } from './Icon';
import { Card, MoneyText, Segmented, Tap } from './ui';

/** Each holding with its share of the total, from 0 to 1. */
export function withShares(holdings: Holding[]) {
  const total = holdings.reduce((sum, h) => sum + h.valueUsd, 0);
  return holdings.map((h) => ({ ...h, share: total > 0 ? h.valueUsd / total : 0 }));
}

export const holdingsMeta = (holdings: Holding[]) => `${holdings.length} ${holdings.length === 1 ? 'asset' : 'assets'}`;

const pct = (share: number) => `${(share * 100).toFixed(1)}%`;

/** Cash is called cash everywhere (it is held as USDC). */
export const holdingName = (coin: Coin) => (coin === 'USDC' ? 'Cash' : coinName(coin));

export type HoldingsView = 'crypto' | 'cash';
const VIEWS: readonly { value: HoldingsView; label: string }[] = [
  { value: 'crypto', label: 'Crypto' },
  { value: 'cash', label: 'Cash' },
];
const NAME: Record<HoldingsView, string> = { crypto: 'Crypto', cash: 'Cash' };
const EMPTY: Record<HoldingsView, string> = {
  crypto: 'No coins yet. Buy one in Trade, or start a strategy.',
  cash: 'No cash right now: everything is in coins.',
};

/** One part of the picture: a coin (Crypto) or one pool's cash (Cash). */
type Slice = { key: string; name: string; symbol?: string; valueUsd: number; tint: string };

/**
 * What is held, as crypto or as cash: a switch picks which one the picture shows, and the other's total sits in a
 * bubble (tap it to switch). Crypto: a bar and a line per coin. Cash: the cash in each pool. Then where it all sits:
 * the free pool and each strategy's share.
 */
export function HoldingsCard({
  holdings,
  tints,
  cash,
  totals,
  pools = [],
  onOpenPool,
}: {
  /** Every pool combined, cash as USDC. */
  holdings: Holding[];
  tints: Partial<Record<Coin, string>>;
  /** The cash in each pool, the free pool first. */
  cash: CashLine[];
  /** Everything in coins (null while a coin has no price) and everything in cash. */
  totals: { cryptoUsd: number | null; cashUsd: number };
  pools?: PoolLine[];
  onOpenPool?: (subscriptionId: string) => void;
}) {
  const coins: Slice[] = holdings
    .filter((h) => h.coin !== 'USDC')
    .map((h) => ({ key: h.coin, name: coinName(h.coin), symbol: h.coin, valueUsd: h.valueUsd, tint: tints[h.coin] ?? color.ink2 }));
  const pots: Slice[] = cash
    .map((p, i) => ({ key: p.key, name: p.label, valueUsd: p.valueUsd, tint: poolTint(i) }))
    .filter((p) => p.valueUsd >= 0.01);
  const [picked, setPicked] = useState<HoldingsView | null>(null);
  // Until one is picked: crypto when there is any, else cash.
  const view = picked ?? (coins.length > 0 ? 'crypto' : 'cash');
  const other: HoldingsView = view === 'crypto' ? 'cash' : 'crypto';
  const total = { crypto: totals.cryptoUsd, cash: totals.cashUsd };
  const shown = view === 'crypto' ? coins : pots;
  const sum = shown.reduce((s, p) => s + p.valueUsd, 0);
  const slices = shown.map((p) => ({ ...p, share: sum > 0 ? p.valueUsd / sum : 0 }));
  // Switching crossfades the picture instead of jumping.
  const fade = useFadeIn(view);

  if (holdings.length === 0) {
    return (
      <Card padded>
        <Text style={text.body}>Nothing held yet.</Text>
      </Card>
    );
  }
  const otherTotal = total[other];
  return (
    <Card padded>
      <Segmented options={VIEWS} value={view} onChange={setPicked} accessibilityLabel="Show crypto or cash" shape="key" />
      <Animated.View style={{ opacity: fade }}>
        <View style={styles.head}>
          <Text style={[text.label, styles.grow]} numberOfLines={1}>{`In ${view}`}</Text>
          <Tap
            onPress={() => {
              haptics.select();
              setPicked(other);
            }}
            hoverOverlay={color.inkWash}
            hitSlop={{ top: 6, bottom: 6 }}
            accessibilityRole="button"
            accessibilityLabel={`${NAME[other]} ${otherTotal === null ? 'not known yet' : formatUsd(otherTotal)}. Shows your ${other === 'crypto' ? 'coins' : 'cash'}.`}
            style={styles.bubble}
          >
            <Text style={text.small}>{NAME[other]}</Text>
            <Text style={styles.bubbleValue} numberOfLines={1}>
              {otherTotal === null ? '—' : formatUsd(otherTotal)}
            </Text>
            <Icon name="trade" color={color.ink2} size={14} />
          </Tap>
        </View>
        <MoneyText key={view} value={total[view]} format={(n) => formatUsd(n)} style={[text.cash, styles.figure]} numberOfLines={1} />
        {slices.length === 0 ? (
          <>
            <View style={[styles.bar, styles.emptyBar]} />
            <Text style={[text.fine, styles.gap12]}>{EMPTY[view]}</Text>
          </>
        ) : (
          <>
            <View
              style={styles.bar}
              accessible
              accessibilityLabel={`${NAME[view]}: ${slices.map((p) => `${p.name} ${pct(p.share)}`).join(', ')}`}
            >
              {slices.map((p, i) => (
                <View
                  key={p.key}
                  style={[
                    styles.segment,
                    { flex: p.share, backgroundColor: p.tint },
                    i === 0 && styles.first,
                    i === slices.length - 1 && styles.last,
                  ]}
                />
              ))}
            </View>
            <View style={styles.legend}>
              {slices.map((p) => (
                <View key={p.key} style={styles.item}>
                  <View style={[styles.swatch, { backgroundColor: p.tint }]} />
                  <Text style={styles.name} numberOfLines={1}>
                    {p.name}
                    {p.symbol ? <Text style={styles.symbol}>{`  ${p.symbol}`}</Text> : null}
                  </Text>
                  <Text style={styles.pct}>{pct(p.share)}</Text>
                  <Text style={[text.number, styles.value]}>{formatUsd(p.valueUsd)}</Text>
                </View>
              ))}
            </View>
          </>
        )}
      </Animated.View>
      {pools.length > 1 ? (
        <View style={styles.pools}>
          <Text style={text.label}>Where it sits</Text>
          {pools.map((p) => {
            const open = p.subscriptionId && onOpenPool ? () => onOpenPool(p.subscriptionId as string) : undefined;
            const body = (
              <>
                <View style={styles.poolText}>
                  <Text style={text.name} numberOfLines={1}>
                    {p.label}
                  </Text>
                  <Text style={[text.fine, styles.gap2]} numberOfLines={2}>
                    {p.detail}
                  </Text>
                </View>
                <Text style={text.number}>{p.valueUsd === null ? '—' : formatUsd(p.valueUsd)}</Text>
                {open ? <Icon name="chevron" color={color.ink2} size={16} /> : <View style={styles.noChevron} />}
              </>
            );
            return open ? (
              <Tap key={p.key} onPress={open} feedback="highlight" accessibilityRole="button" style={[styles.pool, styles.poolTap]}>
                {body}
              </Tap>
            ) : (
              <View key={p.key} style={styles.pool}>
                {body}
              </View>
            );
          })}
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { marginTop: 16, flexDirection: 'row', alignItems: 'center', gap: 12 },
  grow: { flex: 1, minWidth: 0 },
  figure: { marginTop: 4, marginBottom: 12 },
  // The other side's total: a small pill on the paper that switches the picture.
  bubble: {
    height: 36,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: radius.full,
    backgroundColor: color.sunk,
    overflow: 'hidden',
  },
  bubbleValue: { fontFamily: font.monoMedium, fontSize: 13, lineHeight: 16, color: color.ink, fontVariant: ['tabular-nums'] },
  bar: { flexDirection: 'row', gap: 2, height: 16 },
  emptyBar: { borderRadius: 4, backgroundColor: color.sunk },
  segment: { borderRadius: 2 },
  first: { borderTopLeftRadius: 4, borderBottomLeftRadius: 4 },
  last: { borderTopRightRadius: 4, borderBottomRightRadius: 4 },
  legend: { marginTop: 16 },
  item: { height: 32, flexDirection: 'row', alignItems: 'center', gap: 8 },
  swatch: { width: 10, height: 10, borderRadius: 2 },
  name: { flex: 1, fontFamily: font.regular, fontSize: 16, lineHeight: 20, color: color.ink },
  symbol: { fontFamily: font.mono, fontSize: 11, letterSpacing: 0.66, color: color.ink2 },
  pct: { width: 48, textAlign: 'right', fontFamily: font.mono, fontSize: 13, lineHeight: 16, color: color.ink2 },
  value: { width: 88, textAlign: 'right' },
  pools: { marginTop: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: color.line },
  pool: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8 },
  // Reaches 8 into the card's padding so the pressed wash has room around the text.
  poolTap: { marginHorizontal: -8, paddingHorizontal: 8, borderRadius: radius.sm },
  poolText: { flex: 1, minWidth: 0 },
  gap2: { marginTop: 2 },
  gap12: { marginTop: 12 },
  noChevron: { width: 16 },
});
