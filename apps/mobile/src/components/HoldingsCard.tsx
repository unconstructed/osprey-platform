import { COIN_NAMES, type Coin, type Holding } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';

import { formatUsd } from '../lib/format';
import type { PoolLine } from '../screens/home/summary';
import { color, font, radius, text } from '../theme';
import { Icon } from './Icon';
import { Card, Tap } from './ui';

/** Each holding with its share of the total, from 0 to 1. */
export function withShares(holdings: Holding[]) {
  const total = holdings.reduce((sum, h) => sum + h.valueUsd, 0);
  return holdings.map((h) => ({ ...h, share: total > 0 ? h.valueUsd / total : 0 }));
}

export const holdingsMeta = (holdings: Holding[]) => `${holdings.length} ${holdings.length === 1 ? 'asset' : 'assets'}`;

const pct = (share: number) => `${(share * 100).toFixed(1)}%`;

/** Cash is called cash everywhere (it is held as USDC). */
export const holdingName = (coin: Coin) => (coin === 'USDC' ? 'Cash' : COIN_NAMES[coin]);

/** Every pool combined (the bar and legend), then where it sits: the free pool and each strategy's share. */
export function HoldingsCard({
  holdings,
  tints,
  pools = [],
  onOpenPool,
}: {
  holdings: Holding[];
  tints: Partial<Record<Coin, string>>;
  pools?: PoolLine[];
  onOpenPool?: (subscriptionId: string) => void;
}) {
  const shares = withShares(holdings);
  if (shares.length === 0) {
    return (
      <Card padded>
        <Text style={text.body}>Nothing held yet.</Text>
      </Card>
    );
  }
  return (
    <Card padded>
      <View
        style={styles.bar}
        accessible
        accessibilityLabel={`Allocation: ${shares.map((h) => `${holdingName(h.coin)} ${pct(h.share)}`).join(', ')}`}
      >
        {shares.map((h, i) => (
          <View
            key={h.coin}
            style={[
              styles.segment,
              { flex: h.share, backgroundColor: tints[h.coin] },
              i === 0 && styles.first,
              i === shares.length - 1 && styles.last,
            ]}
          />
        ))}
      </View>
      <View style={styles.legend}>
        {shares.map((h) => (
          <View key={h.coin} style={styles.item}>
            <View style={[styles.swatch, { backgroundColor: tints[h.coin] }]} />
            <Text style={styles.name} numberOfLines={1}>
              {holdingName(h.coin)}
              <Text style={styles.symbol}>{`  ${h.coin}`}</Text>
            </Text>
            <Text style={styles.pct}>{pct(h.share)}</Text>
            <Text style={[text.number, styles.value]}>{formatUsd(h.valueUsd)}</Text>
          </View>
        ))}
      </View>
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
  bar: { flexDirection: 'row', gap: 2, height: 16 },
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
  noChevron: { width: 16 },
});
