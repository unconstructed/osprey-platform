import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, KeyboardAvoidingView, Platform, RefreshControl, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useKeyboardShown, useLayout } from '../hooks/layout';
import { NATIVE_DRIVER, useReducedMotion } from '../hooks/motion';
import { useScrollToTop } from '../hooks/scrollTop';
import { useNav } from '../nav/nav';
import { ScreenHeader } from '../nav/ScreenHeader';
import { color, duration, ease, size, text, z } from '../theme';
import { AppBar } from './AppBar';
import { Footer } from './Footer';
import { FocusBand, GlassFill, GlassTop } from './Glass';
import { PaperGrid } from './PaperGrid';
import { usePillHeight } from './StateView';
import { TAB_BAR_HEIGHT } from './TabBar';

/** Clear space between the shell's pill and whatever comes after it. */
const PILL_CLEAR = 16;
/** The glass top bar reaches this far below the app bar; the pill sits under it. */
const SKIRT = size.glassTop - 8 - size.appBar;

/**
 * A gap that opens (and closes) under the bar while the shell's pill (offline, prices
 * late) shows there, so it never covers the top of the page. `gap` is the space the page
 * already leaves between the bar and its first content. Height can't use the native driver.
 */
export function PillRoom({ gap }: { gap: number }) {
  const reduced = useReducedMotion();
  const pill = usePillHeight();
  const open = pill > 0;
  // The last size stays while it closes, so it folds from where it was. Rounded up to the 8 pt grid.
  const [room, setRoom] = useState(0);
  const want = open ? Math.max(0, Math.ceil((pill + SKIRT + PILL_CLEAR - gap) / 8) * 8) : room;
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
 * Pull to refresh on phones, in the palette. None on the web: there it would wrap the
 * scroll view in another box, and the shell's pill already offers Try again.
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

/** The space between the bar and the first content (the title's margin, or the first section's). */
const TOP_GAP = 16;

/**
 * A plain screen that scrolls, on the printed paper (column lines and a ruler that
 * slides with the page). A tab's first screen gets the app bar and `title` big under
 * it; a pushed one gets a back arrow and `title`. Then its sections and the footer.
 * `pinned` keeps the screen's main action above the tab bar, in the thumb zone (and
 * above the keyboard while typing). Home has its own frame, with the orrery.
 */
export function ScreenFrame({
  title,
  children,
  headerRight,
  footer = true,
  pinned,
  refresh,
}: {
  title: string;
  children: ReactNode;
  /** Something on the right of a pushed screen's header. */
  headerRight?: ReactNode;
  footer?: boolean;
  /** The screen's main action, pinned above the tab bar. */
  pinned?: ReactNode;
  /** Pull to refresh (phones), for screens with something to fetch again. */
  refresh?: Refresh;
}) {
  const layout = useLayout();
  const insets = useSafeAreaInsets();
  const { canGoBack, route } = useNav();
  const keyboard = useKeyboardShown() && Platform.OS !== 'web';
  const scrollRef = useRef<ScrollViewInstance>(null);
  useScrollToTop(route.name, scrollRef, !canGoBack);

  const [width, setWidth] = useState(0);
  const [scrollY] = useState(() => new Animated.Value(0));
  const onScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: NATIVE_DRIVER }), [scrollY]);
  const [pinnedHeight, setPinnedHeight] = useState(0);
  // The bottom band sits on the topmost bar: the pinned action, or the tab bar.
  const barTop = TAB_BAR_HEIGHT + insets.bottom + (pinned ? pinnedHeight : 0);

  return (
    <View style={styles.fill}>
      <PaperGrid width={width} scrollY={scrollY} />
      <Animated.ScrollView
        ref={scrollRef}
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.fill}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        automaticallyAdjustKeyboardInsets
        showsVerticalScrollIndicator={false}
        refreshControl={refreshControl(refresh, insets.top + size.glassTop)}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        contentContainerStyle={[
          styles.content,
          {
            paddingHorizontal: layout.gutter,
            // Content starts at the app bar's bottom edge and scrolls up under the glass.
            paddingTop: insets.top + 8 + size.appBar,
            // At the end, the last content rests above the bottom band, in focus.
            paddingBottom: TAB_BAR_HEIGHT + insets.bottom + size.focusBottom + (pinned ? pinnedHeight : 0),
          },
        ]}
      >
        <PillRoom gap={TOP_GAP} />
        {canGoBack ? null : (
          <Text style={[text.title, styles.title]} accessibilityRole="header" numberOfLines={2}>
            {title}
          </Text>
        )}
        {children}
        {footer ? <Footer screen={title} /> : null}
      </Animated.ScrollView>
      <GlassTop scrollY={scrollY}>{canGoBack ? <ScreenHeader title={title} right={headerRight} /> : <AppBar />}</GlassTop>
      {keyboard ? null : <FocusBand edge="bottom" offset={barTop} />}
      {pinned ? (
        // Rests on the tab bar; with the keyboard up (the tab bar hides) it rides above the keyboard.
        <KeyboardAvoidingView
          behavior="padding"
          onLayout={(e) => setPinnedHeight(e.nativeEvent.layout.height)}
          style={[styles.pinned, { bottom: keyboard ? 0 : TAB_BAR_HEIGHT + insets.bottom, paddingHorizontal: layout.gutter }]}
        >
          <GlassFill />
          <View style={styles.pinnedInner}>{pinned}</View>
        </KeyboardAvoidingView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { flexGrow: 1 },
  title: { marginTop: TOP_GAP },
  pinned: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: z.nav,
    borderTopWidth: 1,
    borderTopColor: color.line,
  },
  pinnedInner: { paddingVertical: 16 },
});
