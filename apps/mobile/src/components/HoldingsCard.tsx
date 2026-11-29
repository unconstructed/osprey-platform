import { COIN_NAMES, type Coin, type Holding } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';

import { formatUsd } from '../lib/format';
import { color, font, text } from '../theme';
import { Card } from './ui';

/** Each holding with its share of the total, from 0 to 1. */
export function withShares(holdings: Holding[]) {
  const total = holdings.reduce((sum, h) => sum + h.valueUsd, 0);
  return holdings.map((h) => ({ ...h, share: total > 0 ? h.valueUsd / total : 0 }));
}

export const holdingsMeta = (holdings: Holding[]) => `${holdings.length} ${holdings.length === 1 ? 'asset' : 'assets'}`;

const pct = (share: number) => `${(share * 100).toFixed(1)}%`;

export function HoldingsCard({ holdings, tints }: { holdings: Holding[]; tints: Partial<Record<Coin, string>> }) {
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
        accessibilityLabel={`Allocation: ${shares.map((h) => `${COIN_NAMES[h.coin]} ${pct(h.share)}`).join(', ')}`}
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
              {COIN_NAMES[h.coin]}
              <Text style={styles.symbol}>{`  ${h.coin}`}</Text>
            </Text>
            <Text style={styles.pct}>{pct(h.share)}</Text>
            <Text style={[text.number, styles.value]}>{formatUsd(h.valueUsd)}</Text>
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
  legend: { marginTop: 16 },
  item: { height: 32, flexDirection: 'row', alignItems: 'center', gap: 8 },
  swatch: { width: 10, height: 10, borderRadius: 2 },
  name: { flex: 1, fontFamily: font.regular, fontSize: 16, lineHeight: 20, color: color.ink },
  symbol: { fontFamily: font.mono, fontSize: 10, letterSpacing: 0.6, color: color.ink2 },
  pct: { width: 48, textAlign: 'right', fontFamily: font.mono, fontSize: 13, lineHeight: 16, color: color.ink2 },
  value: { width: 88, textAlign: 'right' },
});
