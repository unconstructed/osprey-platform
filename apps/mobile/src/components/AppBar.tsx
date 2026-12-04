import type { AccountMode } from '@osprey/shared';
import { useState, type ReactNode } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useLayout } from '../hooks/layout';
import { useSession } from '../state/session';
import { color, font, radius, size, z } from '../theme';
import { Icon } from './Icon';
import { NotificationsSheet } from './NotificationsSheet';
import { barGlass } from './TabBar';
import { Segmented, Tap } from './ui';

const MODES: readonly { value: AccountMode; label: string }[] = [
  { value: 'live', label: 'Live' },
  { value: 'demo', label: 'Demo' },
];

const WEB = Platform.OS === 'web';

/** The orange mark: a dot in a thin ink ring. */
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
    <View style={styles.wordmark} accessibilityRole="image" accessibilityLabel="Osprey">
      <Mark />
      <Text style={styles.wordmarkText}>osprey</Text>
    </View>
  );
}

/** Live or Demo: an ink thumb that slides, with a tick you can feel. */
export function ModeSwitch({ mode, onModeChange }: { mode: AccountMode; onModeChange: (mode: AccountMode) => void }) {
  return <Segmented options={MODES} value={mode} onChange={onModeChange} accessibilityLabel="Account mode" shape="pill" style={styles.mode} />;
}

/** The bell. Its dot shows while a signal is waiting; it opens Notifications. */
export function Bell() {
  const { unread } = useSession();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tap
        onPress={() => setOpen(true)}
        hitSlop={2}
        accessibilityRole="button"
        accessibilityLabel={unread ? 'Notifications, 1 new' : 'Notifications'}
        aria-expanded={open}
        style={styles.bell}
      >
        <Icon name="bell" color={color.ink} />
        {unread ? <View style={styles.badge} /> : null}
      </Tap>
      <NotificationsSheet visible={open} onClose={() => setOpen(false)} />
    </>
  );
}

/**
 * Phones: the wordmark, Live/Demo and the bell, at the top of each screen's scroll.
 * `unread` is no longer used: the bell reads the session itself.
 */
export function AppBar({
  mode,
  onModeChange,
}: {
  mode: AccountMode;
  onModeChange: (mode: AccountMode) => void;
  /** @deprecated The bell reads the session. */
  unread?: boolean;
}) {
  return (
    <View style={styles.bar}>
      <Wordmark />
      <View style={styles.right}>
        <ModeSwitch mode={mode} onModeChange={onModeChange} />
        <Bell />
      </View>
    </View>
  );
}

/**
 * Tablet and desktop: a fixed 64-tall row with the screen's title on the left and
 * Live/Demo, the bell and the screen's main action on the right. Place it over the
 * top of the scroll and start the content `useHeaderHeight()` down. The wordmark
 * lives in the sidebar on these screens.
 */
export function PageHeader({
  title,
  mode,
  onModeChange,
  action,
}: {
  title: string;
  mode: AccountMode;
  onModeChange: (mode: AccountMode) => void;
  action?: ReactNode;
}) {
  const layout = useLayout();
  const insets = useSafeAreaInsets();
  const big = layout.kind === 'desktop';
  return (
    <View style={[styles.header, WEB ? barGlass : styles.headerSolid, { paddingTop: insets.top, height: size.header + insets.top }]}>
      <View style={[styles.headerRow, { paddingHorizontal: layout.gutter }]}>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={[styles.title, big ? { fontSize: 31, lineHeight: 40, letterSpacing: -0.62 } : { fontSize: 25, lineHeight: 32, letterSpacing: -0.5 }]}
        >
          {title}
        </Text>
        <View style={styles.right}>
          <ModeSwitch mode={mode} onModeChange={onModeChange} />
          <Bell />
          {action}
        </View>
      </View>
    </View>
  );
}

/** How far down a wide screen's content starts, to clear the PageHeader. */
export function useHeaderHeight(): number {
  return size.header + useSafeAreaInsets().top;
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
  },
  badge: {
    position: 'absolute',
    top: 12,
    right: 12,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: color.accent,
    boxShadow: `0 0 0 2px ${color.surface}`,
  },
  header: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: z.sticky,
    borderBottomWidth: 1,
    borderBottomColor: color.line,
  },
  headerSolid: { backgroundColor: color.paper },
  headerRow: {
    flex: 1,
    width: '100%',
    maxWidth: size.container,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
  },
  title: { flexShrink: 1, fontFamily: font.medium, color: color.ink },
});
