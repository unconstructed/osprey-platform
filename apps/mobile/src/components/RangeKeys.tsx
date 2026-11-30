import { Pressable, StyleSheet, Text, View } from 'react-native';

import { RANGES, type RangeKey } from '../hooks/useValueHistory';
import { color, font, radius } from '../theme';

/** Keyboard-style keys under the balance: 1D, 1W, 1M, ALL. */
export function RangeKeys({ value, onChange }: { value: RangeKey; onChange: (range: RangeKey) => void }) {
  return (
    <View style={styles.keys} accessibilityRole="radiogroup" accessibilityLabel="Chart range">
      {RANGES.map((r) => {
        const on = r === value;
        return (
          <Pressable
            key={r}
            onPress={() => onChange(r)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            style={({ pressed }) => [styles.key, on && styles.keyOn, pressed && styles.pressed]}
          >
            <Text style={[styles.keyText, on && styles.keyTextOn]}>{r}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  keys: { flexDirection: 'row', gap: 8, marginTop: 8 },
  key: {
    flex: 1,
    height: 48,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.key,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0 1px 0 rgba(26,26,24,0.08)',
  },
  keyOn: { backgroundColor: color.accent, borderColor: color.accent },
  pressed: { transform: [{ translateY: 1 }] },
  keyText: { fontFamily: font.monoMedium, fontSize: 13, color: color.ink },
  keyTextOn: { color: color.accentInk },
});
