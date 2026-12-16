import { StyleSheet, Text, View } from 'react-native';

import { useInbox, useRealBookWaiting } from '../api/hooks';
import { modeOptions, REAL_BAR, REAL_BAR_DETAIL, realWaitingText } from '../lib/realMoney';
import { useNav } from '../nav/nav';
import { useSession } from '../state/session';
import { color, font, radius, size } from '../theme';
import { Icon } from './Icon';
import { Segmented, Tap } from './ui';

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

/** Live or Demo (the owner: Real, in red, or Demo): an ink thumb that slides, with a tick you can feel. While Demo
 * shows, a red dot on Real says something waits there (an unread message or a trade to approve). */
export function ModeSwitch() {
  const { mode, setMode, owner } = useSession();
  const waiting = realWaitingText(useRealBookWaiting(owner && mode !== 'real'));
  return (
    <View>
      <Segmented
        options={modeOptions(owner, true)}
        value={mode}
        onChange={setMode}
        accessibilityLabel={waiting ? `Account mode. Real money needs you: ${waiting}` : 'Account mode'}
        shape="pill"
        tint={owner ? { value: 'real', color: color.danger } : undefined}
        style={styles.mode}
      />
      {waiting ? <View testID="real-waiting-dot" style={styles.realDot} /> : null}
    </View>
  );
}

/** Under the top bar of every screen in REAL MONEY mode: a red bar that says so, unmistakably. */
export function RealBar() {
  const { mode } = useSession();
  if (mode !== 'real') return null;
  return (
    <View style={styles.real} accessibilityRole="header" accessibilityLabel="Real money mode: your own wallet on Base">
      <Text style={styles.realText}>{REAL_BAR}</Text>
      <Text style={styles.realDetail} numberOfLines={1}>
        {REAL_BAR_DETAIL}
      </Text>
    </View>
  );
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
  real: {
    marginTop: 4,
    minHeight: 32,
    paddingHorizontal: 12,
    borderRadius: radius.sm,
    backgroundColor: color.danger,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  realText: { fontFamily: font.monoMedium, fontSize: 12, lineHeight: 16, letterSpacing: 0.96, textTransform: 'uppercase', color: color.onDanger },
  realDetail: { flexShrink: 1, fontFamily: font.mono, fontSize: 11, lineHeight: 16, color: color.onDanger },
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
  realDot: {
    position: 'absolute',
    top: 2,
    left: 10,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: color.danger,
    boxShadow: `0 0 0 2px ${color.surface}`,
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
