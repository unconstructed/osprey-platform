import { useEffect, useState } from 'react';
import { Animated, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useLayout } from '../hooks/layout';
import { NATIVE_DRIVER } from '../hooks/motion';
import { STALE_MS, usePrices } from '../state/prices';
import { color, duration, ease, radius, size, text } from '../theme';
import { Icon, type IconName } from './Icon';
import { Button, TextButton, type ButtonVariant } from './ui';

// The states around the happy path: nothing here yet, something went wrong, and
// prices that are late or offline. Plain words, and always a way forward.

/** First use: a quiet icon, what this place is for, and one thing to do. */
export function EmptyState({
  icon,
  title,
  body,
  action,
  secondary,
  style,
}: {
  icon: IconName;
  title: string;
  body: string;
  action?: { label: string; onPress: () => void; variant?: ButtonVariant };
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

/** An inline banner: what happened, in plain words, and a way to try again. */
export function Notice({
  tone,
  title,
  body,
  action,
  style,
}: {
  tone: 'error' | 'info';
  title?: string;
  body: string;
  action?: { label: string; onPress: () => void; loading?: boolean };
  style?: StyleProp<ViewStyle>;
}) {
  const error = tone === 'error';
  return (
    <View
      style={[styles.notice, style]}
      aria-live={error ? 'polite' : undefined}
      accessibilityLiveRegion={error ? 'polite' : 'none'}
    >
      <View style={styles.noticeRow}>
        {/* As tall as the first line, so the icon sits centred on it. */}
        <View style={[styles.noticeIcon, { height: title ? 20 : 24 }]}>
          <Icon name="alert" color={error ? color.loss : color.ink2} />
        </View>
        <View style={styles.noticeText}>
          {title ? <Text style={text.name}>{title}</Text> : null}
          <Text style={text.body}>{body}</Text>
        </View>
      </View>
      {action ? (
        <Button label={action.label} variant="ghost" onPress={action.onPress} loading={action.loading} fit style={styles.noticeAction} />
      ) : null}
    </View>
  );
}

type PillMessage = 'offline' | 'late';

/**
 * A slim pill when prices can't be trusted: the browser is offline, or every fetch
 * failed, or the last prices are older than 90 seconds. Nothing at all otherwise.
 * Its parent decides where it sits.
 */
export function OfflinePill({ style }: { style?: StyleProp<ViewStyle> }) {
  const { browserOffline, offline, updatedAt, retry, fetching } = usePrices();
  // Staleness can arrive with no new data, so look again every 10 seconds.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(id);
  }, []);

  const late = offline || (updatedAt !== null && now - updatedAt > STALE_MS);
  const message: PillMessage | null = browserOffline ? 'offline' : late ? 'late' : null;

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
        {shown === 'offline' ? "You're offline. Prices will update when you're back." : 'Prices are late.'}
      </Text>
      {shown === 'late' ? <TextButton label="Try again" onPress={retry} loading={fetching} icon="refresh" style={styles.pillAction} /> : null}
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
