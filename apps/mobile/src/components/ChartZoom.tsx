import { useEffect, useRef, type ReactNode } from 'react';
import { Modal, ScrollView, StyleSheet, Text, View, useWindowDimensions, type GestureResponderEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { overlays } from '../nav/nav';
import { color, radius, text } from '../theme';
import { Icon } from './Icon';
import { Tap, webOnly } from './ui';

// A chart, enlarged: tap a chart to open it full screen, where a finger reads it the same way. Close, Escape or
// Android back closes it.

/** A press that moves less than this is a tap (it opens the big chart); more is a drag (it reads the chart). */
const TAP_SLOP = 8;

/** Wraps a chart's touch handlers so a tap, not a drag, calls onTap. */
export function useTap(onTap: (() => void) | undefined) {
  const start = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  return {
    grant: (e: GestureResponderEvent) => {
      start.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY, moved: false };
    },
    move: (e: GestureResponderEvent) => {
      const s = start.current;
      if (s && (Math.abs(e.nativeEvent.pageX - s.x) > TAP_SLOP || Math.abs(e.nativeEvent.pageY - s.y) > TAP_SLOP)) s.moved = true;
    },
    release: () => {
      const s = start.current;
      start.current = null;
      if (s && !s.moved) onTap?.();
    },
    cancel: () => {
      start.current = null;
    },
  };
}

/** The small enlarge button in a chart's corner, for anyone who doesn't think to tap the chart. */
export function ZoomButton({ onPress, dark = false }: { onPress: () => void; dark?: boolean }) {
  return (
    <Tap onPress={onPress} feedback="highlight" dark={dark} hitSlop={10} accessibilityRole="button" accessibilityLabel="Enlarge chart" style={styles.zoom}>
      <Icon name="expand" color={dark ? color.onDisplay2 : color.ink2} size={18} />
    </Tap>
  );
}

/** How tall the enlarged chart's plot is: most of the screen, less room for what sits above and below it. */
export function useZoomHeight(around: number) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  return Math.max(200, height - insets.top - insets.bottom - around);
}

export function ChartZoom({ visible, title, onClose, children }: { visible: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  // While it's up, Escape closes it rather than going back a screen (nav.tsx).
  useEffect(() => {
    if (!visible) return;
    overlays.open++;
    return () => {
      overlays.open--;
    };
  }, [visible]);

  return (
    <Modal visible={visible} animationType="fade" onRequestClose={onClose} statusBarTranslucent {...webOnly({ 'aria-label': title })}>
      <View style={[styles.fill, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={styles.header}>
          <Text style={[text.heading, styles.title]} accessibilityRole="header" numberOfLines={1}>
            {title}
          </Text>
          <Tap onPress={onClose} feedback="highlight" hitSlop={2} accessibilityRole="button" accessibilityLabel="Close" style={styles.close}>
            <Icon name="close" color={color.ink} size={24} />
          </Tap>
        </View>
        <ScrollView contentContainerStyle={styles.body}>{children}</ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: color.canvas },
  header: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 16, paddingVertical: 8, gap: 8 },
  title: { flex: 1 },
  close: { width: 44, height: 44, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center', marginRight: -10 },
  body: { paddingHorizontal: 16, paddingBottom: 24 },
  zoom: { width: 32, height: 32, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
});
