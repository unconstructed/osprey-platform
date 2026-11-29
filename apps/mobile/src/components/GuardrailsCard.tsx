import { StyleSheet, Text, View } from 'react-native';

import { formatUsd } from '../lib/format';
import { GUARDRAILS } from '../mock';
import { color, font, text } from '../theme';
import { Button, Card } from './ui';

export function GuardrailsCard({ paused, onTogglePause }: { paused: boolean; onTogglePause: () => void }) {
  const used = GUARDRAILS.lostTodayUsd / GUARDRAILS.dailyLossLimitUsd;
  const lit = Math.round(used * 10);
  return (
    <Card padded>
      <View style={styles.row}>
        <Text style={styles.key}>Daily loss limit</Text>
        <Text style={styles.val}>
          {formatUsd(GUARDRAILS.lostTodayUsd, 0)} / {formatUsd(GUARDRAILS.dailyLossLimitUsd, 0)}
        </Text>
      </View>
      <View style={styles.meter} accessible accessibilityLabel={`Daily loss limit: ${Math.round(used * 100)} percent used`}>
        {Array.from({ length: 10 }, (_, i) => (
          <View key={i} style={[styles.segment, i < lit && styles.segmentLit]} />
        ))}
      </View>
      <View style={[styles.row, styles.gap]}>
        <Text style={styles.key}>Max per trade</Text>
        <Text style={styles.val}>{formatUsd(GUARDRAILS.maxPerTradeUsd, 0)}</Text>
      </View>
      <Button
        label={paused ? 'Resume trading' : 'Pause all trading'}
        icon={paused ? 'play' : 'pause'}
        variant="ink"
        toggledOn={paused}
        onPress={onTogglePause}
        style={styles.gap}
      />
      <Text style={[text.fine, styles.fine]}>
        {paused ? 'Everything is paused. Holdings stay as they are.' : 'Stops every strategy and rule. Nothing is sold.'}
      </Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { height: 24, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  gap: { marginTop: 16 },
  key: { fontFamily: font.regular, fontSize: 16, lineHeight: 24, color: color.ink },
  val: { fontFamily: font.mono, fontSize: 13, lineHeight: 24, color: color.ink2 },
  meter: { flexDirection: 'row', gap: 4, height: 8, marginTop: 8 },
  segment: { flex: 1, borderRadius: 2, backgroundColor: color.sunk, boxShadow: 'inset 0 0 0 1px rgba(26,26,24,0.05)' },
  segmentLit: { backgroundColor: color.accent },
  fine: { marginTop: 8, textAlign: 'center' },
});
