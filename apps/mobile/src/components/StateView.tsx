import { useEffect, useState, useSyncExternalStore, type Ref } from 'react';
import { Animated, StyleSheet, Text, View, type StyleProp, type ViewInstance, type ViewStyle } from 'react-native';

import { invalidateAll } from '../api/hooks';
import { useLayout } from '../hooks/layout';
import { NATIVE_DRIVER } from '../hooks/motion';
import { useBrowserOffline, usePriceHealth } from '../hooks/prices';
import { color, duration, ease, radius, size, text } from '../theme';
import { Icon, type IconName } from './Icon';
import { Button, Led, TextButton, type ButtonVariant } from './ui';

// The states around the happy path: nothing here yet, something went wrong, and
// prices that are late or offline. Plain words, and always a way forward.

/** First use: a quiet icon, what this place is for, and one thing to do. */
export function EmptyState({
  icon,
  title,
  body,
  action,
  actionRef,
  secondary,
  style,
}: {
  icon: IconName;
  title: string;
  body: string;
  action?: { label: string; onPress: () => void; variant?: ButtonVariant };
  /** The action's button itself, to focus it. */
  actionRef?: Ref<ViewInstance>;
  secondary?: { label: string; onPress: () => void };
  style?: StyleProp<ViewStyle>;
}) {
  const { kind } = useLayout();
  return (
    <View style={[styles.empty, style]}>
      <View style={styles.emptyIcon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
        <Icon name={icon} size={48} strokeWidth={1} color={color.ink2} />
      </View>
      <Text style={[text.heading, styles.centre]} accessibilityRole="header">
        {title}
      </Text>
      <Text style={[text.body, styles.centre, styles.emptyBody]} numberOfLines={2}>
        {body}
      </Text>
      {action ? (
        <Button
          ref={actionRef}
          label={action.label}
          variant={action.variant ?? 'primary'}
          onPress={action.onPress}
          fit
          style={[styles.emptyAction, { alignSelf: kind === 'phone' ? 'stretch' : 'center' }]}
        />
      ) : null}
      {secondary ? <TextButton label={secondary.label} onPress={secondary.onPress} style={styles.emptySecondary} /> : null}
    </View>
  );
}

/**
 * An inline banner on a sunk panel: what happened, in plain words, and a way forward.
 * 'error' has the loss-colour alert, 'warn' a mustard light (something is blocked until
 * you act), 'info' an ink2 alert.
 */
export function Notice({
  tone,
  title,
  body,
  action,
  live,
  style,
}: {
  tone: 'error' | 'warn' | 'info';
  title?: string;
  body: string;
  action?: { label: string; onPress: () => void; loading?: boolean };
  /** Read out when it changes. Default: errors are. Off when the screen announces it itself. */
  live?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const error = tone === 'error';
  const polite = live ?? error;
  return (
    <View
      style={[styles.notice, style]}
      aria-live={polite ? 'polite' : undefined}
      accessibilityLiveRegion={polite ? 'polite' : 'none'}
    >
      <View style={styles.noticeRow}>
        {/* As tall as the first line, so the icon sits centred on it. */}
        <View style={[styles.noticeIcon, { height: title ? 20 : 24 }]}>
          {tone === 'warn' ? (
            <View style={styles.noticeLed}>
              <Led on tint={color.mustard} size={8} still />
            </View>
          ) : (
            <Icon name="alert" color={error ? color.loss : color.ink2} />
          )}
        </View>
        <View style={styles.noticeText}>
          {title ? <Text style={text.name}>{title}</Text> : null}
          <Text style={text.body}>{body}</Text>
        </View>
      </View>
      {action ? (
        <Button label={action.label} variant="secondary" onPress={action.onPress} loading={action.loading} fit style={styles.noticeAction} />
      ) : null}
    </View>
  );
}

// The pill's height while it shows (0 when it doesn't), measured by the shell, so each
// screen can open room for it under its bar (ScreenFrame's PillRoom).
let pillHeight = 0;
const pillListeners = new Set<() => void>();

/** The shell reports the pill's measured height here. */
export function setPillHeight(h: number) {
  const next = Math.round(h);
  if (next === pillHeight) return;
  pillHeight = next;
  pillListeners.forEach((l) => l());
}

/** How tall the shell's pill is right now (0: not showing). */
export function usePillHeight(): number {
  return useSyncExternalStore(
    (l) => {
      pillListeners.add(l);
      return () => {
        pillListeners.delete(l);
      };
    },
    () => pillHeight,
    () => pillHeight,
  );
}

type PillMessage = 'offline' | 'unreachable' | 'late';

const PILL_TEXT: Record<PillMessage, string> = {
  offline: "You're offline. Prices will update when you're back.",
  unreachable: "Can't reach Osprey. What you see may be out of date.",
  late: 'Prices are late.',
};

/**
 * A slim pill when what's on screen can't be trusted: the browser is offline, Osprey
 * can't be reached, or the prices are late (refused, or older than 90 seconds).
 * Nothing at all otherwise. Try again refetches everything shown. Its parent decides
 * where it sits.
 */
export function OfflinePill({ style }: { style?: StyleProp<ViewStyle> }) {
  const health = usePriceHealth();
  const browserOffline = useBrowserOffline();
  const [fetching, setFetching] = useState(false);
  const retry = () => {
    setFetching(true);
    void invalidateAll().finally(() => setFetching(false));
  };
  const message: PillMessage | null =
    health === 'offline' ? (browserOffline ? 'offline' : 'unreachable') : health === 'late' ? 'late' : null;

  // The last message stays while the pill fades out; the current one always wins.
  const [last, setLast] = useState<PillMessage | null>(message);
  if (message && message !== last) setLast(message);
  const shown = message ?? last;

  const [t] = useState(() => new Animated.Value(message ? 1 : 0));
  useEffect(() => {
    const a = Animated.timing(t, {
      toValue: message ? 1 : 0,
      duration: message ? duration.in : duration.out,
      easing: message ? ease.outExpo : ease.inSnappy,
      useNativeDriver: NATIVE_DRIVER,
    });
    a.start(({ finished }) => {
      if (finished && !message) setLast(null);
    });
    return () => a.stop();
  }, [message, t]);

  if (!shown) return null;
  return (
    <Animated.View role="status" aria-live="polite" accessibilityLiveRegion="polite" style={[styles.pill, { opacity: t }, style]}>
      <Icon name="offline" size={16} color={color.ink2} />
      <Text style={[text.readout, styles.pillText]} numberOfLines={2}>
        {PILL_TEXT[shown]}
      </Text>
      {shown !== 'offline' ? <TextButton label="Try again" onPress={retry} loading={fetching} icon="refresh" style={styles.pillAction} /> : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  empty: { alignItems: 'center', paddingVertical: 32, paddingHorizontal: 16 },
  emptyIcon: { opacity: 0.6, marginBottom: 16 },
  centre: { textAlign: 'center' },
  emptyBody: { marginTop: 8, maxWidth: size.prose },
  emptyAction: { marginTop: 24 },
  // 12, so at least 8 stays clear between the two tap areas once hitSlop is counted.
  emptySecondary: { marginTop: 12, alignSelf: 'center', marginHorizontal: 0 },
  notice: { backgroundColor: color.sunk, borderRadius: radius.md, paddingVertical: 12, paddingHorizontal: 16 },
  noticeRow: { flexDirection: 'row', gap: 12 },
  noticeIcon: { justifyContent: 'center' },
  noticeLed: { width: 20, alignItems: 'center' },
  noticeText: { flex: 1, gap: 4 },
  // Lined up with the text, clear of the icon.
  noticeAction: { marginTop: 12, marginLeft: 32 },
  pill: {
    minHeight: 36,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
    paddingLeft: 12,
    paddingRight: 16,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.borderStrong,
    backgroundColor: color.surface,
  },
  pillText: { flexShrink: 1, color: color.ink },
  // The 44 pt target overlaps the pill's own padding, so the pill stays slim.
  pillAction: { marginVertical: -8, marginRight: -8 },
});
