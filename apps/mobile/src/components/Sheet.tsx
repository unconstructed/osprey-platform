import { Children, useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Animated, KeyboardAvoidingView, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useLayout } from '../hooks/layout';
import { NATIVE_DRIVER, useReducedMotion } from '../hooks/motion';
import { color, duration, ease, radius, shadow, size, text } from '../theme';
import { Icon } from './Icon';
import { Tap } from './ui';

// One component for every overlay. On phones it is a bottom sheet you can drag
// down; on tablet and desktop a 'panel' is a right-hand drawer and a 'confirm' is
// a small centred modal (destructive confirmations only).
//
// Toasts can't sit above an open Sheet: it lives in its own Modal layer. While a
// sheet is open, show results inline in it, and fire any toast from onClosed.

type Focusable = { focus?: () => void } | null;

export type SheetProps = {
  visible: boolean;
  /** Close asked for: the close button, the scrim, a drag down, Escape or Android back. */
  onClose: () => void;
  /** After the exit animation has finished. */
  onClosed?: () => void;
  kind: 'panel' | 'confirm';
  title: string;
  /** Pinned under the scrolling body, above the keyboard and the home indicator. */
  footer?: ReactNode;
  children?: ReactNode;
  /** Focused once the sheet has arrived (an amount field, say). */
  initialFocusRef?: RefObject<Focusable>;
};

export function Sheet({ visible, onClose, onClosed, kind, title, footer, children, initialFocusRef }: SheetProps) {
  const layout = useLayout();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const titleId = useId();
  const mode = layout.kind === 'phone' ? 'bottom' : kind === 'panel' ? 'drawer' : 'modal';

  // Stay mounted until the exit animation has run. Written as "visible means mounted",
  // so a late clean-up can never unmount a sheet that has just reopened.
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);

  const [t] = useState(() => new Animated.Value(0));
  const [drag] = useState(() => new Animated.Value(0));
  const [sheetHeight, setSheetHeight] = useState(0);

  const latest = useRef({ onClose, onClosed, initialFocusRef });
  useEffect(() => {
    latest.current = { onClose, onClosed, initialFocusRef };
  });

  useEffect(() => {
    if (!mounted) return;
    if (visible) {
      drag.setValue(0);
      const a = Animated.timing(t, {
        toValue: 1,
        duration: reduced ? duration.reduced : duration.in,
        easing: ease.outExpo,
        useNativeDriver: NATIVE_DRIVER,
      });
      a.start(({ finished }) => {
        if (finished) latest.current.initialFocusRef?.current?.focus?.();
      });
      return () => a.stop();
    }
    const a = Animated.timing(t, {
      toValue: 0,
      duration: reduced ? duration.reduced : duration.out,
      easing: ease.inSnappy,
      useNativeDriver: NATIVE_DRIVER,
    });
    a.start(({ finished }) => {
      if (!finished) return;
      setMounted(false);
      latest.current.onClosed?.();
    });
    return () => a.stop();
  }, [visible, mounted, reduced, t, drag]);

  // Drag the handle or header down to close; the body keeps its own scrolling.
  const [dragClosed, setDragClosed] = useState(0);
  useEffect(() => {
    if (dragClosed) latest.current.onClose();
  }, [dragClosed]);
  const pan = useMemo(() => {
    const settle = () => Animated.spring(drag, { toValue: 0, bounciness: 0, speed: 20, useNativeDriver: NATIVE_DRIVER }).start();
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => g.dy > 4 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderMove: (_, g) => drag.setValue(Math.max(0, g.dy)),
      onPanResponderRelease: (_, g) => {
        if (g.dy > 80 || g.vy > 0.5) setDragClosed((n) => n + 1);
        else settle();
      },
      onPanResponderTerminate: settle,
    });
  }, [drag]);

  if (!mounted) return null;

  const header = (
    <View style={styles.header}>
      <Text nativeID={titleId} style={[text.heading, styles.title]} accessibilityRole="header" numberOfLines={2}>
        {title}
      </Text>
      <Tap
        onPress={onClose}
        feedback="highlight"
        hitSlop={2}
        accessibilityRole="button"
        accessibilityLabel="Close"
        style={styles.close}
      >
        <Icon name="close" color={color.ink} size={24} />
      </Tap>
    </View>
  );

  const dialog = {
    accessibilityViewIsModal: true,
    role: 'dialog' as const,
    'aria-modal': true,
    'aria-labelledby': titleId,
  };

  let panel: ReactNode;
  if (mode === 'bottom') {
    const enter = t.interpolate({ inputRange: [0, 1], outputRange: [sheetHeight || layout.height, 0] });
    panel = (
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.bottomWrap} pointerEvents="box-none">
        <Animated.View
          {...dialog}
          onLayout={(e) => setSheetHeight(e.nativeEvent.layout.height)}
          style={[
            styles.sheet,
            { maxHeight: layout.height - insets.top - 24 },
            reduced ? { opacity: t, transform: [{ translateY: drag }] } : { transform: [{ translateY: Animated.add(enter, drag) }] },
          ]}
        >
          <View {...pan.panHandlers} style={styles.grip}>
            <View style={styles.handle} />
            {header}
          </View>
          <ScrollView
            style={styles.body}
            contentContainerStyle={[styles.bodyPad, !footer && { paddingBottom: 16 + insets.bottom }]}
            keyboardShouldPersistTaps="handled"
          >
            {children}
          </ScrollView>
          {footer ? <View style={[styles.footer, { paddingBottom: 16 + insets.bottom }]}>{footer}</View> : null}
        </Animated.View>
      </KeyboardAvoidingView>
    );
  } else if (mode === 'drawer') {
    const width = Math.min(size.drawer, layout.width - 64);
    panel = (
      <Animated.View
        {...dialog}
        style={[
          styles.drawer,
          { width, paddingTop: insets.top },
          reduced ? { opacity: t } : { transform: [{ translateX: t.interpolate({ inputRange: [0, 1], outputRange: [width, 0] }) }] },
        ]}
      >
        <View style={styles.wideHeader}>{header}</View>
        <ScrollView style={styles.drawerBody} contentContainerStyle={styles.widePad} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
        {footer ? <View style={[styles.wideFooter, { paddingBottom: 24 + insets.bottom }]}>{footer}</View> : null}
      </Animated.View>
    );
  } else {
    panel = (
      <View style={styles.center} pointerEvents="box-none">
        <Animated.View
          {...dialog}
          style={[
            styles.modal,
            { width: Math.min(size.modal, layout.width - 48), maxHeight: layout.height - 48, opacity: t },
            !reduced && { transform: [{ scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }] },
          ]}
        >
          <View style={styles.wideHeader}>{header}</View>
          <ScrollView style={styles.body} contentContainerStyle={styles.widePad} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
          {footer ? <View style={styles.wideFooter}>{footer}</View> : null}
        </Animated.View>
      </View>
    );
  }

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
      <View style={styles.fill}>
        <Animated.View style={[styles.fill, styles.scrim, { opacity: t }]}>
          {/* The close button is the accessible way out; the scrim is for pointers only. */}
          <Pressable
            style={styles.fill}
            onPress={onClose}
            focusable={false}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            aria-hidden
          />
        </Animated.View>
        {panel}
      </View>
    </Modal>
  );
}

/** The buttons at the foot of a sheet: stacked full width on phones, side by side from tablet up. */
export function SheetActions({ children }: { children: ReactNode }) {
  const { kind } = useLayout();
  const wide = kind !== 'phone';
  return (
    <View style={wide ? styles.actionsRow : styles.actionsStack}>
      {Children.map(children, (child) => (child ? <View style={wide ? styles.actionWide : null}>{child}</View> : null))}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  scrim: { backgroundColor: color.scrim },
  bottomWrap: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: color.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    overflow: 'hidden',
  },
  grip: { paddingTop: 8, paddingHorizontal: 16 },
  handle: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: color.ink2, opacity: 0.4 },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 56, gap: 8 },
  title: { flex: 1 },
  close: { width: 44, height: 44, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center', marginRight: -10 },
  body: { flexGrow: 0, flexShrink: 1 },
  bodyPad: { paddingHorizontal: 16, paddingBottom: 16 },
  footer: { paddingHorizontal: 16, paddingTop: 8 },
  drawer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    backgroundColor: color.surface,
    borderLeftWidth: 1,
    borderLeftColor: color.line,
    boxShadow: shadow.drawer,
  },
  drawerBody: { flex: 1 },
  wideHeader: { paddingHorizontal: 24, paddingTop: 12 },
  widePad: { paddingHorizontal: 24, paddingBottom: 24 },
  wideFooter: { paddingHorizontal: 24, paddingTop: 8, paddingBottom: 24 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  modal: { backgroundColor: color.surface, borderRadius: radius.card, overflow: 'hidden', boxShadow: shadow.modal },
  actionsRow: { flexDirection: 'row', gap: 16 },
  actionWide: { flex: 1 },
  actionsStack: { gap: 16 },
});
