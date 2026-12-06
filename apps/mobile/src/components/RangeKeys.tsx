import { StyleSheet, Text, View } from 'react-native';

import { useLayout } from '../hooks/layout';
import { haptics } from '../lib/haptics';
import { color, font, radius, shadow } from '../theme';
import { Tap } from './ui';

/**
 * Keyboard-style keys under a chart: 1D, 1W, 1M, ALL under the balance, 1D to 1Y under a coin's price. Picking one
 * is a filter, not an action, so the chosen key is ink, never orange.
 */
export function RangeKeys<T extends string>({ options, value, onChange }: { options: readonly T[]; value: T; onChange: (range: T) => void }) {
  const { kind } = useLayout();
  const wide = kind !== 'phone';
  return (
    <View style={styles.keys} accessibilityRole="radiogroup" accessibilityLabel="Chart range">
      {options.map((r) => {
        const on = r === value;
        return (
          <Tap
            key={r}
            onPress={() => {
              if (on) return;
              haptics.select();
              onChange(r);
            }}
            // A mouse over a key it could pick washes it sunk (over 150 ms); the chosen one stays ink.
            hoverOverlay={on ? undefined : color.sunk}
            accessibilityRole="radio"
            accessibilityLabel={r}
            accessibilityState={{ checked: on, selected: on }}
            aria-checked={on}
            style={[styles.key, wide && styles.keyWide, on ? styles.keyOn : styles.keyOff]}
          >
            <Text style={[styles.keyText, on && styles.keyTextOn]}>{r}</Text>
          </Tap>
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
    borderRadius: radius.key,
    alignItems: 'center',
    justifyContent: 'center',
    // Keeps the hover wash inside the rounded key.
    overflow: 'hidden',
  },
  keyWide: { maxWidth: 96 },
  // 3:1 against the paper, so each key reads as something to press.
  keyOff: { backgroundColor: color.surface, borderColor: color.borderStrong, boxShadow: shadow.key },
  keyOn: { backgroundColor: color.ink, borderColor: color.ink },
  keyText: { fontFamily: font.monoMedium, fontSize: 13, lineHeight: 16, color: color.ink },
  keyTextOn: { color: color.onDisplay },
});
