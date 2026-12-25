import { Children, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Animated, KeyboardAvoidingView, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useKeyboardShown, useLayout } from '../hooks/layout';
import { NATIVE_DRIVER, useReducedMotion } from '../hooks/motion';
import { snapHeights, snapMove, snapRelease } from '../lib/snap';
import { overlays } from '../nav/nav';
import { color, duration, ease, radius, shadow, size, text } from '../theme';
import { Icon } from './Icon';
import { useToast } from './Toast';
import { Tap, webOnly } from './ui';

// One component for every overlay. On phones it is a bottom sheet you can drag
// down; on tablet and desktop a 'panel' is a right-hand drawer and a 'confirm' is
// a small centred modal (destructive confirmations only).
//
// Toasts can't sit above an open Sheet: it lives in its own Modal layer. So while a
// sheet is on screen it holds toasts back, and any toast fired meanwhile shows once
// it has gone. Show results people need now inline in the sheet.
//
// On the web, closing gives focus back to whatever had it when the sheet opened (a
// tile, say), so a keyboard user carries on from their place, not the top of the page.
// If that can't take it back (gone, or now disabled), focus goes to returnFocusRef.

type Focusable = { focus?: () => void } | null;

const WEB = Platform.OS === 'web';

/**
 * A bottom sheet's drag, outside React's renders: how far it has slid down, and (with
 * snap points) its height and which resting height it is at.
 */
class SheetDrag {
  readonly drag = new Animated.Value(0);
  /** The sheet's height with snap points. A layout prop, so the JavaScript driver. */
  readonly height = new Animated.Value(0);
  private heights: number[] = [];
  private reduced = false;
  private level = 0;

  update(heights: number[], reduced: boolean) {
    this.heights = heights;
    this.reduced = reduced;
    this.toLevel(this.level, false);
  }

  toLevel(i: number, animate = true) {
    if (!this.heights.length) return;
    this.level = Math.max(0, Math.min(this.heights.length - 1, i));
    const h = this.heights[this.level];
    if (!animate || this.reduced) this.height.setValue(h);
    else Animated.timing(this.height, { toValue: h, duration: duration.in, easing: ease.outExpo, useNativeDriver: false }).start();
  }

  expand() {
    this.toLevel(this.heights.length - 1);
  }

  move(dy: number) {
    if (!this.heights.length) {
      this.drag.setValue(Math.max(0, dy));
      return;
    }
    const m = snapMove(this.heights, this.level, dy);
    this.height.setValue(m.height);
    this.drag.setValue(m.drop);
  }

  /** True when the sheet should close; otherwise it settles at a resting height. */
  release(dy: number, vy: number): boolean {
    const to = snapRelease(this.heights, this.level, dy, vy);
    if (to === 'close') return true;
    this.settle();
    this.toLevel(to);
    return false;
  }

  cancel() {
    this.settle();
    this.toLevel(this.level);
  }

  private settle() {
    Animated.spring(this.drag, { toValue: 0, bounciness: 0, speed: 20, useNativeDriver: NATIVE_DRIVER }).start();
  }
}

/** Web: an element on the page a keyboard user can carry on from (not the page itself, not a switched-off control). */
function canFocus(el: Element | null): el is HTMLElement {
  return el instanceof HTMLElement && el !== document.body && el.isConnected && el.getAttribute('aria-disabled') !== 'true';
}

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
  /** Pinned over the scrolling body, under the title. */
  top?: ReactNode;
  children?: ReactNode;
  /** Focused once the sheet has arrived (an amount field, say). */
  initialFocusRef?: RefObject<Focusable>;
  /** Web: focused as the sheet goes if what opened it can't take focus back (gone, or now disabled). */
  returnFocusRef?: RefObject<Focusable>;
  /**
   * Phones only: heights the sheet rests at, as fractions of the tallest it may be,
   * like [0.5, 1]. It opens at the first, drags between them, and goes to the tallest
   * when the keyboard comes up. Leave it off for short confirmations: they fit their content.
   */
  snap?: readonly number[];
};

export function Sheet({ visible, onClose, onClosed, kind, title, footer, top, children, initialFocusRef, returnFocusRef, snap }: SheetProps) {
  const layout = useLayout();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const keyboard = useKeyboardShown();
  const titleId = useId();
  const mode = layout.kind === 'phone' ? 'bottom' : kind === 'panel' ? 'drawer' : 'modal';
  const maxHeight = layout.height - insets.top - 24;

  // Resting heights in points, lowest first (bottom sheets only).
  const snapKey = mode === 'bottom' && snap ? snap.join(',') : '';
  const heights = useMemo(() => (snapKey ? snapHeights(snapKey.split(',').map(Number), maxHeight) : []), [snapKey, maxHeight]);
  const snapping = heights.length > 0;

  // Stay mounted until the exit animation has run. Written as "visible means mounted",
  // so a late clean-up can never unmount a sheet that has just reopened.
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);

  // Toasts wait while the sheet is on screen, exit included.
  const { hold } = useToast();
  useEffect(() => (mounted ? hold() : undefined), [mounted, hold]);
  // While it's up, Escape closes the sheet rather than going back a screen (nav.tsx).
  useEffect(() => {
    if (!mounted) return;
    overlays.open++;
    return () => {
      overlays.open--;
    };
  }, [mounted]);

  const [t] = useState(() => new Animated.Value(0));
  const [ctl] = useState(() => new SheetDrag());
  const drag = ctl.drag;
  const [sheetHeight, setSheetHeight] = useState(0);

  const latest = useRef({ onClose, onClosed, initialFocusRef, returnFocusRef });
  useEffect(() => {
    latest.current = { onClose, onClosed, initialFocusRef, returnFocusRef };
  });

  // Web: what had focus as the sheet opened. A layout effect, so it runs before the
  // Modal's focus trap moves focus inside (react-native-web's own restore records the
  // element after that move, so it never finds its way back).
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!WEB || !visible || opener.current || typeof document === 'undefined') return;
    const el = document.activeElement;
    opener.current = el instanceof HTMLElement && el !== document.body ? el : null;
  }, [visible]);
  // Once the Modal has gone, and only if focus went with it (onClosed may have put it somewhere on purpose).
  useEffect(() => {
    if (!WEB || mounted || typeof document === 'undefined') return;
    const el = opener.current;
    opener.current = null;
    if (canFocus(document.activeElement)) return;
    if (canFocus(el)) el.focus();
    if (!canFocus(document.activeElement)) latest.current.returnFocusRef?.current?.focus?.();
  }, [mounted]);

  useEffect(() => {
    ctl.update(heights, reduced);
  }, [ctl, heights, reduced]);
  // Each opening starts at the lowest resting height.
  useEffect(() => {
    if (visible) ctl.toLevel(0, false);
  }, [ctl, visible]);
  // Typing needs the room: go to the tallest while the keyboard is up.
  useEffect(() => {
    if (keyboard && visible) ctl.expand();
  }, [ctl, keyboard, visible]);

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

  // Drag the handle or header: down to close, or between resting heights. The body
  // keeps its own scrolling.
  const [dragClosed, setDragClosed] = useState(0);
  useEffect(() => {
    if (dragClosed) latest.current.onClose();
  }, [dragClosed]);
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 4 && Math.abs(g.dy) > Math.abs(g.dx),
        onPanResponderMove: (_, g) => ctl.move(g.dy),
        onPanResponderRelease: (_, g) => {
          if (ctl.release(g.dy, g.vy)) setDragClosed((n) => n + 1);
        },
        onPanResponderTerminate: () => ctl.cancel(),
      }),
    [ctl],
  );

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

  // On the web, react-native-web's Modal is already the dialog: it gets the name, and
  // the panel inside stays a plain box. Phones only need VoiceOver kept inside.
  const dialog = WEB ? {} : { accessibilityViewIsModal: true };

  let panel: ReactNode;
  if (mode === 'bottom') {
    // With snap points the height changes under a drag, so slide by the tallest it can be.
    const travel = snapping ? maxHeight : sheetHeight || layout.height;
    const enter = t.interpolate({ inputRange: [0, 1], outputRange: [travel, 0] });
    // The home indicator sits behind the keyboard while it is up.
    const bottomPad = 16 + (keyboard ? 0 : insets.bottom);
    panel = (
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.bottomWrap} pointerEvents="box-none">
        <Animated.View
          {...dialog}
          onLayout={snapping ? undefined : (e) => setSheetHeight(e.nativeEvent.layout.height)}
          style={[
            styles.sheet,
            // Never wider than the app's frame (a phone column on a wide screen).
            { maxHeight, maxWidth: layout.width },
            reduced ? { opacity: t, transform: [{ translateY: drag }] } : { transform: [{ translateY: Animated.add(enter, drag) }] },
          ]}
        >
          <Animated.View style={[styles.sheetInner, snapping && { height: ctl.height }]}>
            <View {...pan.panHandlers} style={styles.grip}>
              <View style={styles.handle} />
              {header}
            </View>
            {top ? <View style={styles.top}>{top}</View> : null}
            {/* With snap points the body fills the height, so the footer rests on the sheet's bottom edge. */}
            <ScrollView
              style={snapping ? styles.bodyFill : styles.body}
              contentContainerStyle={[styles.bodyPad, !footer && { paddingBottom: bottomPad }]}
              keyboardShouldPersistTaps="handled"
            >
              {children}
            </ScrollView>
            {footer ? <View style={[styles.footer, { paddingBottom: bottomPad }]}>{footer}</View> : null}
          </Animated.View>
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
        {top ? <View style={styles.wideTop}>{top}</View> : null}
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
          {top ? <View style={styles.wideTop}>{top}</View> : null}
          <ScrollView style={styles.body} contentContainerStyle={styles.widePad} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
          {footer ? <View style={styles.wideFooter}>{footer}</View> : null}
        </Animated.View>
      </View>
    );
  }

  return (
    <Modal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onClose}
      {...webOnly({ 'aria-labelledby': titleId })}
    >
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
    width: '100%',
    alignSelf: 'center',
    // Shrinks (and its body scrolls) when the keyboard takes the room, instead of
    // pushing the handle, the title and Close off the top.
    flexShrink: 1,
    backgroundColor: color.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    overflow: 'hidden',
  },
  sheetInner: { flexShrink: 1 },
  // Dragging the header moves the sheet; on the web it shouldn't select the title too.
  grip: { paddingTop: 8, paddingHorizontal: 16, userSelect: 'none' },
  handle: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: color.ink2, opacity: 0.4 },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 56, gap: 8 },
  title: { flex: 1 },
  close: { width: 44, height: 44, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center', marginRight: -10 },
  body: { flexGrow: 0, flexShrink: 1 },
  bodyFill: { flex: 1 },
  bodyPad: { paddingHorizontal: 16, paddingBottom: 16 },
  footer: { paddingHorizontal: 16, paddingTop: 8 },
  top: { paddingHorizontal: 16 },
  wideTop: { paddingHorizontal: 24 },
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
