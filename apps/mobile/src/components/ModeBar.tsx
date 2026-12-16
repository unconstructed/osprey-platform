import { useState } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { haptics } from '../lib/haptics';
import { color, radius, shadow, text } from '../theme';
import { Tap } from './ui';

type Mode = 'auto' | 'approve';

const OPTIONS: readonly { value: Mode; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'approve', label: 'Approve' },
];

/**
 * A thin strip under a running strategy, mix or rule: how it trades now, and a small Auto / Approve switch that changes
 * it on the spot (crypto and stocks alike). `onChange` sends the change; while it runs, the new choice shows. The API
 * may refuse Auto-trade (no auto-trading permission): the caller's toast says why and the old choice comes back.
 */
export function ModeBar({
  mode,
  onChange,
  name,
  style,
}: {
  mode: Mode;
  onChange: (mode: Mode) => Promise<unknown>;
  name: string;
  /** Inside a card: its own padding instead of a row's. */
  style?: StyleProp<ViewStyle>;
}) {
  const [sending, setSending] = useState<Mode | null>(null);
  const shown = sending ?? mode;
  const pick = async (m: Mode) => {
    if (m === shown || sending) return;
    haptics.select();
    setSending(m);
    try {
      await onChange(m);
    } finally {
      setSending(null);
    }
  };
  return (
    <View style={[styles.bar, style]}>
      <Text style={[text.small, styles.grow]} numberOfLines={1}>
        {shown === 'auto' ? 'Trades on its own' : 'Asks before each trade'}
      </Text>
      <View style={styles.track} accessibilityRole="radiogroup" accessibilityLabel={`How ${name} trades`}>
        {OPTIONS.map((o) => {
          const on = o.value === shown;
          return (
            <Tap
              key={o.value}
              onPress={() => void pick(o.value)}
              disabled={!!sending}
              feedback="none"
              hitSlop={{ top: 8, bottom: 8 }}
              accessibilityRole="radio"
              accessibilityState={{ checked: on, busy: !!sending }}
              accessibilityLabel={o.value === 'auto' ? 'Auto-trade' : 'Approve each trade'}
              style={[styles.chip, on && styles.chipOn]}
            >
              <Text style={[text.small, styles.chipText, on && styles.chipTextOn]}>{o.label}</Text>
            </Tap>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Lines up with the row's name, after its light.
  bar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingRight: 16, paddingBottom: 12, paddingLeft: 36 },
  grow: { flex: 1 },
  track: { flexDirection: 'row', padding: 2, borderRadius: radius.full, backgroundColor: color.sunk, boxShadow: shadow.inset },
  chip: { height: 28, minWidth: 64, paddingHorizontal: 10, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  chipOn: { backgroundColor: color.ink },
  chipText: { color: color.ink2 },
  chipTextOn: { color: color.onDisplay },
});
