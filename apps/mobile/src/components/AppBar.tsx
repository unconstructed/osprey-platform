import type { AccountMode } from '@osprey/shared';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { color, font } from '../theme';
import { Icon } from './Icon';

const MODES: { mode: AccountMode; label: string }[] = [
  { mode: 'live', label: 'Live' },
  { mode: 'demo', label: 'Demo' },
];

export function AppBar({ mode, onModeChange, unread }: { mode: AccountMode; onModeChange: (mode: AccountMode) => void; unread: boolean }) {
  return (
    <View style={styles.bar}>
      <View style={styles.wordmark} accessibilityRole="header" accessibilityLabel="Osprey">
        <View style={styles.mark} />
        <Text style={styles.wordmarkText}>osprey</Text>
      </View>
      <View style={styles.right}>
        <View style={styles.mode} accessibilityRole="radiogroup" accessibilityLabel="Account mode">
          {MODES.map(({ mode: m, label }) => {
            const selected = m === mode;
            return (
              <Pressable
                key={m}
                onPress={() => onModeChange(m)}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                style={[styles.modeButton, selected && styles.modeSelected]}
              >
                <Text style={[styles.modeText, selected && styles.modeTextSelected]}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
        <Pressable style={styles.iconButton} accessibilityRole="button" accessibilityLabel={unread ? 'Notifications, 1 new' : 'Notifications'}>
          <Icon name="bell" color={color.ink} />
          {unread ? <View style={styles.badge} /> : null}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { height: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  wordmark: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  mark: { width: 10, height: 10, borderRadius: 5, backgroundColor: color.accent, boxShadow: `0 0 0 1.5px ${color.ink}` },
  wordmarkText: { fontFamily: font.monoMedium, fontSize: 16, letterSpacing: -0.32, color: color.ink },
  right: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  mode: { flexDirection: 'row', borderRadius: 999, backgroundColor: color.sunk, boxShadow: 'inset 0 0 0 1px rgba(26,26,24,0.06)' },
  modeButton: { height: 44, minWidth: 60, paddingHorizontal: 16, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  modeSelected: { backgroundColor: color.ink },
  modeText: { fontFamily: font.monoMedium, fontSize: 10, letterSpacing: 0.8, textTransform: 'uppercase', color: color.ink2 },
  modeTextSelected: { color: color.onDisplay },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    position: 'absolute',
    top: 10,
    right: 11,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: color.accent,
    boxShadow: `0 0 0 2px ${color.surface}`,
  },
});
