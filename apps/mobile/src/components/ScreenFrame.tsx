import type { AccountMode } from '@osprey/shared';
import { Children, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Animated, KeyboardAvoidingView, Platform, RefreshControl, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useKeyboardShown, useLayout } from '../hooks/layout';
import { NATIVE_DRIVER, useReducedMotion } from '../hooks/motion';
import { pricesDown, usePriceHealth } from '../hooks/prices';
import { useSession } from '../state/session';
import { color, duration, ease, size, text, z } from '../theme';
import { AppBar, PageHeader, useHeaderHeight } from './AppBar';
import { Footer } from './Footer';
import { PaperGrid, PaperMoon } from './PaperGrid';
import { barGlass, TAB_BAR_HEIGHT } from './TabBar';

export { PageHeader, useHeaderHeight } from './AppBar';

// The frame every plain screen sits in. Phones: the app bar and the title scroll
// with the content, and a pinned bar keeps the main action in the thumb zone above
// the tab bar. Tablet and desktop: a fixed header with the title and the main action
// top right, and the content in a centred column up to 1280 wide.

/**
 * The shell's prices pill (App.tsx): how far below the bar it sits (the app bar on
 * phones, the fixed header from tablet up) and how tall it is. The offline message
 * takes two lines on phones and one from tablet up; "Prices are late" has a 44 pt Try again.
 */
const PILL = { below: { phone: 0, wide: 8 }, late: 46, offline: { phone: 50, wide: 36 } } as const;
/** Clear space between the pill and whatever comes after it. */
const PILL_CLEAR = 16;

/**
 * A gap that opens (and closes) under the bar while the shell's prices pill shows there,
 * so it never covers the top of the page at any width. `gap` is the space the page
 * already leaves between the bar and its first content. Height can't use the native driver.
 */
export function PillRoom({ gap }: { gap: number }) {
  const reduced = useReducedMotion();
  const health = usePriceHealth();
  const phone = useLayout().kind === 'phone';
  const open = pricesDown(health);
  // Rounded up to the 8 pt grid.
  const roomFor = (h: 'late' | 'offline') => {
    const pill = h === 'late' ? PILL.late : phone ? PILL.offline.phone : PILL.offline.wide;
    return Math.max(0, Math.ceil(((phone ? PILL.below.phone : PILL.below.wide) + pill + PILL_CLEAR - gap) / 8) * 8);
  };
  // The last size stays while it closes, so it folds from where it was.
  const [room, setRoom] = useState<number>(() => roomFor(health === 'offline' ? 'offline' : 'late'));
  const want = health === 'offline' || health === 'late' ? roomFor(health) : room;
  if (want !== room) setRoom(want);
  const [t] = useState(() => new Animated.Value(open ? 1 : 0));
  useEffect(() => {
    const a = Animated.timing(t, {
      toValue: open ? 1 : 0,
      duration: reduced ? duration.reduced : open ? duration.in : duration.out,
      easing: open ? ease.outExpo : ease.inSnappy,
      useNativeDriver: false,
    });
    a.start();
    return () => a.stop();
  }, [open, reduced, t]);
  return <Animated.View style={{ height: t.interpolate({ inputRange: [0, 1], outputRange: [0, room] }) }} />;
}

export type Refresh = { refreshing: boolean; onRefresh: () => void };

/**
 * Pull to refresh on phones and tablets, in the palette. None on the web: there it would
 * wrap the scroll view in another box, and the prices pill already offers Try again.
 */
export function refreshControl(refresh: Refresh | undefined, offset: number) {
  if (!refresh || Platform.OS === 'web') return undefined;
  return (
    <RefreshControl
      refreshing={refresh.refreshing}
      onRefresh={refresh.onRefresh}
      tintColor={color.ink2}
      colors={[color.ink]}
      progressBackgroundColor={color.surface}
      progressViewOffset={offset}
    />
  );
}

/** The space ScreenFrame leaves between the bar and its first content: the phone title's margin, or the wide top padding. */
const TOP_GAP = { phone: 16, wide: 24 } as const;

type Props = {
  /** Short name, for the footer tag and the default title. */
  name: string;
  title?: string;
  mode: AccountMode;
  onModeChange: (mode: AccountMode) => void;
  /** Tablet and desktop: the screen's main action, top right in the header. */
  action?: ReactNode;
  /** Phones: the screen's main action, pinned above the tab bar. */
  pinned?: ReactNode;
  /** Pull to refresh (phones and tablets), for screens with something to fetch again. */
  refresh?: Refresh;
  children: ReactNode;
};

export function ScreenFrame({ name, title, mode, onModeChange, action, pinned, refresh, children }: Props) {
  const layout = useLayout();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const keyboard = useKeyboardShown() && Platform.OS !== 'web';
  const { scrollRef } = useSession();
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [scrollY] = useState(() => new Animated.Value(0));
  const onScroll = useMemo(
    () => Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: NATIVE_DRIVER }),
    [scrollY],
  );
  const [pinnedHeight, setPinnedHeight] = useState(0);
  const phone = layout.kind === 'phone';
  const heading = title ?? name;

  const measure = (e: { nativeEvent: { layout: { width: number; height: number } } }) => {
    const { width, height } = e.nativeEvent.layout;
    setBox((b) => (b.width === width && b.height === height ? b : { width, height }));
  };

  // One tree at every width (only styles and the bars around it change), so the
  // screen's own state, typed amounts included, survives crossing a breakpoint.
  const pinnedPad = phone && pinned ? pinnedHeight : 0;
  return (
    <View style={styles.fill}>
      <PaperGrid width={box.width} scrollY={scrollY} />
      {/* First in the tree, though drawn on top: keyboard focus and screen readers meet
          the title, Live/Demo, the bell and the header action before the content. */}
      {phone ? null : <PageHeader title={heading} mode={mode} onModeChange={onModeChange} action={action} />}
      <Animated.ScrollView
        ref={scrollRef}
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.fill}
        contentContainerStyle={styles.grow}
        showsVerticalScrollIndicator={!phone}
        automaticallyAdjustKeyboardInsets={phone}
        keyboardDismissMode={phone ? 'interactive' : 'none'}
        keyboardShouldPersistTaps="handled"
        refreshControl={refreshControl(refresh, insets.top + 8)}
      >
        <View
          onLayout={measure}
          style={[
            styles.grow,
            phone
              ? { paddingTop: insets.top + 8, paddingBottom: layout.bottomPad + pinnedPad, paddingHorizontal: layout.gutter }
              : { paddingTop: headerHeight + TOP_GAP.wide, paddingBottom: layout.bottomPad },
          ]}
        >
          {phone ? null : <PaperMoon width={box.width} height={box.height} />}
          {phone ? <AppBar mode={mode} onModeChange={onModeChange} /> : null}
          <PillRoom gap={phone ? TOP_GAP.phone : TOP_GAP.wide} />
          {phone ? (
            <Text style={[text.title, styles.title]} accessibilityRole="header">
              {heading}
            </Text>
          ) : null}
          <Container column={!phone}>
            {children}
            <Footer screen={name} />
          </Container>
        </View>
      </Animated.ScrollView>
      {phone && pinned ? (
        // Rests on the tab bar; with the keyboard up (the tab bar hides) it rides above the keyboard.
        <KeyboardAvoidingView
          behavior="padding"
          onLayout={(e) => setPinnedHeight(e.nativeEvent.layout.height)}
          style={[styles.pinned, barGlass, { bottom: keyboard ? 0 : TAB_BAR_HEIGHT + insets.bottom, paddingHorizontal: layout.gutter }]}
        >
          <View style={styles.pinnedInner}>{pinned}</View>
        </KeyboardAvoidingView>
      ) : null}
    </View>
  );
}

/**
 * The content column: up to 1280 wide, centred, inside the gutters. With `column`
 * false (phones) it's a plain wrapper, so a screen can keep one tree at every width.
 */
export function Container({ children, style, column = true }: { children: ReactNode; style?: StyleProp<ViewStyle>; column?: boolean }) {
  const { gutter } = useLayout();
  return <View style={column ? [styles.container, { paddingHorizontal: gutter }, style] : style}>{children}</View>;
}

/**
 * Side by side once the content is at least `minWidth` wide (each child takes
 * `ratios[i]` shares, 1 by default), stacked as they are below that. Start each
 * column's first Section with `flush`.
 */
export function Columns({
  children,
  ratios,
  minWidth = 600,
  align = 'flex-start',
}: {
  children: ReactNode;
  ratios?: readonly number[];
  minWidth?: number;
  align?: ViewStyle['alignItems'];
}) {
  const { contentWidth, cardGap } = useLayout();
  const items = Children.toArray(children);
  if (contentWidth < minWidth) return <>{items}</>;
  return (
    <View style={[styles.columns, { columnGap: cardGap, alignItems: align }]}>
      {items.map((child, i) => (
        <View key={i} style={{ flex: ratios?.[i] ?? 1, minWidth: 0 }}>
          {child}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flexGrow: 1 },
  title: { marginTop: TOP_GAP.phone },
  pinned: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: z.nav,
    borderTopWidth: 1,
    borderTopColor: color.line,
  },
  pinnedInner: { paddingVertical: 16 },
  container: { width: '100%', maxWidth: size.container, alignSelf: 'center' },
  columns: { flexDirection: 'row' },
});
