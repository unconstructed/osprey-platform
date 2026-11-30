import type { AccountMode } from '@osprey/shared';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useInbox } from '../api/hooks';
import { useNav } from '../nav/nav';
import { useSession } from '../state/session';
import { color, font } from '../theme';
import { Icon } from './Icon';

const MODES: { mode: AccountMode; label: string }[] = [
  { mode: 'live', label: 'Live' },
  { mode: 'demo', label: 'Demo' },
];

/** The top bar of every first screen: wordmark, Demo/Live, and the inbox bell with its unread light. */
export function AppBar() {
  const { mode, setMode } = useSession();
  const { push } = useNav();
  const inbox = useInbox();
  const unread = inbox.data?.filter((m) => !m.read).length ?? 0;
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
                onPress={() => setMode(m)}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                style={[styles.modeButton, selected && styles.modeSelected]}
              >
                <Text style={[styles.modeText, selected && styles.modeTextSelected]}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
        <Pressable
          onPress={() => push({ name: 'inbox' })}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel={unread > 0 ? `Inbox, ${unread} unread` : 'Inbox'}
        >
          <Icon name="bell" color={color.ink} />
          {unread > 0 ? <View style={styles.badge} /> : null}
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
