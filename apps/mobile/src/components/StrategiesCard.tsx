import { Pressable, StyleSheet, Text, View } from 'react-native';

import { formatSignedPct } from '../lib/format';
import { STRATEGIES } from '../mock';
import { color, text } from '../theme';
import { Card, Led } from './ui';

export function strategiesMeta(paused: boolean): string {
  return paused ? 'All paused' : `${STRATEGIES.filter((s) => s.on).length} of ${STRATEGIES.length} running`;
}

export function StrategiesCard({ paused }: { paused: boolean }) {
  return (
    <Card style={styles.list}>
      {STRATEGIES.map((s, i) => {
        const status = s.on ? (paused ? 'Paused' : 'Running') : 'Paused by you';
        return (
          <Pressable
            key={s.name}
            accessibilityRole="button"
            style={({ pressed }) => [styles.row, i > 0 && styles.divider, pressed && styles.rowPressed]}
          >
            <Led on={s.on && !paused} size={8} />
            <View style={styles.main}>
              <Text style={text.name} numberOfLines={1}>
                {s.name}
              </Text>
              <Text style={text.small} numberOfLines={1}>
                {status} · max drop {formatSignedPct(s.maxDropPct)}
              </Text>
            </View>
            <View style={styles.value}>
              <Text style={[text.number, s.return30dPct < 0 && styles.loss]}>{formatSignedPct(s.return30dPct)}</Text>
              <Text style={text.small}>30D</Text>
            </View>
          </Pressable>
        );
      })}
    </Card>
  );
}

const styles = StyleSheet.create({
  list: { overflow: 'hidden' },
  row: { height: 64, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 16 },
  divider: { borderTopWidth: 1, borderTopColor: color.line },
  rowPressed: { backgroundColor: color.sunk },
  main: { flex: 1, minWidth: 0, gap: 4 },
  value: { alignItems: 'flex-end', gap: 4 },
  loss: { color: color.loss },
});
