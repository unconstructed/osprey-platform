import type { AccountMode } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';

import { useInbox } from '../api/hooks';
import { useNav } from '../nav/nav';
import { useSession } from '../state/session';
import { color, font, radius, size } from '../theme';
import { Icon } from './Icon';
import { Segmented, Tap } from './ui';

const MODES: readonly { value: AccountMode; label: string }[] = [
  { value: 'live', label: 'Live' },
  { value: 'demo', label: 'Demo' },
];

/** The orange mark: a dot in a thin ink ring (the logo, the one decorative orange). */
export function Mark({ size: d = 12 }: { size?: number }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={[styles.mark, { width: d, height: d, borderRadius: d / 2 }]}
    />
  );
}

/** The mark and "osprey". */
export function Wordmark() {
  return (
    <View style={styles.wordmark} accessibilityRole="header" accessibilityLabel="Osprey">
      <Mark />
      <Text style={styles.wordmarkText}>osprey</Text>
    </View>
  );
}

/** Live or Demo: an ink thumb that slides, with a tick you can feel. */
export function ModeSwitch() {
  const { mode, setMode } = useSession();
  return <Segmented options={MODES} value={mode} onChange={setMode} accessibilityLabel="Account mode" shape="pill" style={styles.mode} />;
}

/** The inbox bell. Its ink dot shows while something is unread (a notice, so ink, not orange). */
export function Bell() {
  const { push } = useNav();
  const inbox = useInbox();
  const unread = inbox.data?.filter((m) => !m.read).length ?? 0;
  return (
    <Tap
      onPress={() => push({ name: 'inbox' })}
      hitSlop={2}
      accessibilityRole="button"
      accessibilityLabel={unread > 0 ? `Inbox, ${unread} unread` : 'Inbox'}
      hoverOverlay={color.hoverWash}
      style={styles.bell}
    >
      <Icon name="bell" color={color.ink} />
      {unread > 0 ? <View style={styles.badge} /> : null}
    </Tap>
  );
}

/** The top bar of every first screen: wordmark, Live/Demo, and the inbox bell with its unread dot. */
export function AppBar() {
  return (
    <View style={styles.bar}>
      <Wordmark />
      <View style={styles.right}>
        <ModeSwitch />
        <Bell />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { height: size.appBar, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  wordmark: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  mark: { backgroundColor: color.accent, boxShadow: `0 0 0 1.5px ${color.ink}` },
  wordmarkText: { fontFamily: font.monoMedium, fontSize: 16, lineHeight: 20, letterSpacing: -0.32, color: color.ink },
  right: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  mode: { width: 136 },
  bell: {
    width: 44,
    height: 44,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
    // Keeps the hover wash inside the circle.
    overflow: 'hidden',
  },
  badge: {
    position: 'absolute',
    top: 12,
    right: 12,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: color.ink,
    boxShadow: `0 0 0 2px ${color.surface}`,
  },
});
