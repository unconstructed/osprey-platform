import { DMMono_400Regular, DMMono_500Medium } from '@expo-google-fonts/dm-mono';
import { InterTight_300Light, InterTight_400Regular, InterTight_500Medium } from '@expo-google-fonts/inter-tight';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

import { Container } from './src/components/ScreenFrame';
import { SideNav } from './src/components/SideNav';
import { OfflinePill } from './src/components/StateView';
import { barGlass, LATER, TabBar, type Tab } from './src/components/TabBar';
import { ToastProvider, useToast } from './src/components/Toast';
import { Skeleton } from './src/components/ui';
import { useKeyboardShown, useLayout } from './src/hooks/layout';
import { useReducedMotion } from './src/hooks/motion';
import { haptics } from './src/lib/haptics';
import { AccountScreen } from './src/screens/AccountScreen';
import { ActivityScreen } from './src/screens/ActivityScreen';
import { HomeScreen } from './src/screens/HomeScreen';
import { TradeScreen } from './src/screens/TradeScreen';
import { DemoProvider, useDemo } from './src/state/demo';
import { PricesProvider } from './src/state/prices';
import { SessionProvider, useSession } from './src/state/session';
import { color, radius, size, z } from './src/theme';
import { WalletProvider } from './src/wallet/WalletProvider';

const WEB = Platform.OS === 'web';

/** The active screen and the navigation for this width: a tab bar, a rail or a sidebar. Demo first: it works without logging in. */
function Shell() {
  const layout = useLayout();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const toast = useToast();
  const { tab, navigate, mode, setMode, scrollRef, seenFillCount, setSeenFillCount } = useSession();
  const { account, saveFailed, loadFailed, saveFailures, loadFailures, retrySave, retryLoad } = useDemo();
  // The tab bar would ride up on the keyboard: hide it while typing (phones only; the web can't tell).
  const keyboard = useKeyboardShown() && !WEB;

  // Activity's "new" dot: Demo trades since Activity was last open. While it's open
  // everything counts as seen; after a Demo reset the count starts again.
  const fills = account ? account.fills.length : null;
  useEffect(() => {
    if (fills === null) return;
    if (seenFillCount === null || fills < seenFillCount || (tab === 'activity' && fills !== seenFillCount)) setSeenFillCount(fills);
  }, [fills, seenFillCount, tab, setSeenFillCount]);
  const unseen = tab !== 'activity' && fills !== null && seenFillCount !== null && fills > seenFillCount;

  // The device didn't keep the Demo account: say so every time, with a way to try
  // again, and confirm when a retry works. Keyed on each failure, not on the flag, so
  // a retry that fails again (or a later trade that isn't saved) is never silent.
  const retrying = useRef<'save' | 'load' | null>(null);
  const toldSave = useRef(0);
  const toldLoad = useRef(0);
  useEffect(() => {
    if (saveFailures <= toldSave.current) return;
    toldSave.current = saveFailures;
    const again = retrying.current === 'save';
    retrying.current = null;
    // No trades yet: what wasn't kept is a Demo reset (or a first open), not a trade.
    const first = fills ? 'Trade done, but not saved on this device.' : 'Demo account not saved on this device.';
    toast.show({
      text: again ? 'Still not saved on this device.' : first,
      tone: 'error',
      action: {
        label: 'Try again',
        onPress: () => {
          retrying.current = 'save';
          retrySave();
        },
      },
    });
  }, [saveFailures, fills, retrySave, toast]);
  useEffect(() => {
    if (loadFailures <= toldLoad.current) return;
    toldLoad.current = loadFailures;
    // The first failure is the one at start-up; any later one came from a Try again (here, Activity or Account).
    const again = loadFailures > 1 || retrying.current === 'load';
    retrying.current = null;
    toast.show({
      text: again ? "Your Demo account still didn't open." : "Your Demo account didn't open.",
      tone: 'error',
      action: {
        label: 'Try again',
        onPress: () => {
          retrying.current = 'load';
          retryLoad();
        },
      },
    });
  }, [loadFailures, retryLoad, toast]);
  useEffect(() => {
    if (saveFailed || retrying.current !== 'save') return;
    retrying.current = null;
    toast.show({ text: 'Saved on this device.', tone: 'success' });
  }, [saveFailed, toast]);
  useEffect(() => {
    if (loadFailed || retrying.current !== 'load') return;
    retrying.current = null;
    toast.show({ text: 'Your Demo account is open.', tone: 'success' });
  }, [loadFailed, toast]);

  // One handler for the tab bar, the rail and the sidebar. The open tab again: back to the top.
  const onSelect = useCallback(
    (t: Tab) => {
      if (LATER.includes(t)) {
        toast.show({ text: 'Strategies come later.', tone: 'info' });
        return;
      }
      if (t === tab) {
        scrollRef.current?.scrollTo({ y: 0, animated: !reduced });
        return;
      }
      haptics.select();
      navigate(t);
    },
    [tab, navigate, scrollRef, reduced, toast],
  );

  const props = { mode, onModeChange: setMode };
  const screen =
    tab === 'trade' ? (
      <TradeScreen {...props} />
    ) : tab === 'activity' ? (
      <ActivityScreen {...props} />
    ) : tab === 'account' ? (
      <AccountScreen {...props} />
    ) : (
      <HomeScreen {...props} />
    );

  // One tree at every width: only the bars around the screen come and go. Crossing a
  // breakpoint (a window resized, iPad Split View) keeps the screen where it is in the
  // tree, so what's open or typed in it stays.
  const phone = layout.kind === 'phone';
  return (
    <View style={styles.row}>
      {phone ? null : <SideNav collapsed={layout.kind === 'tablet'} current={tab} onSelect={onSelect} unseenActivity={unseen} />}
      <View style={styles.main}>
        {screen}
        {/* Phones: content scrolling under the status bar fades behind this. */}
        {phone ? <View style={[styles.scrim, { height: insets.top }]} /> : null}
        <View style={[styles.pill, { top: insets.top + (phone ? 56 : size.header + 8) }]}>
          <OfflinePill />
        </View>
        {phone && !keyboard ? <TabBar current={tab} onSelect={onSelect} unseenActivity={unseen} bottomInset={insets.bottom} /> : null}
      </View>
    </View>
  );
}

/** While the fonts load: Home's outline in pulsing shapes, never a blank screen. */
function BootSkeleton() {
  const layout = useLayout();
  const insets = useSafeAreaInsets();
  const blocks = (
    <View style={{ gap: layout.cardGap }}>
      <Skeleton width="100%" height={221} radius={radius.card} style={styles.bootDisplay} />
      <Skeleton width="100%" height={48} radius={radius.key} />
      <Skeleton width="100%" height={120} radius={radius.card} style={styles.bootSection} />
      <Skeleton width="100%" height={120} radius={radius.card} />
    </View>
  );

  if (layout.kind === 'phone') {
    return (
      <View style={styles.main}>
        <View style={{ paddingTop: insets.top + 8, paddingHorizontal: layout.gutter }}>
          <View style={styles.bootBar}>
            <View style={styles.bootMark} />
          </View>
          {blocks}
        </View>
        <View style={[styles.bootTabs, barGlass, { height: size.tabBar + insets.bottom }]} />
      </View>
    );
  }

  const rail = layout.kind === 'tablet';
  return (
    <View style={styles.row}>
      <View style={[rail ? styles.bootRail : styles.bootSidebar, { paddingTop: insets.top + (rail ? 16 : 0) }]}>
        <View style={rail ? styles.bootMarkBoxRail : styles.bootMarkBoxSide}>
          <View style={styles.bootMark} />
        </View>
      </View>
      <View style={styles.main}>
        <View style={[styles.bootHeader, { height: size.header + insets.top }]} />
        <Container style={styles.bootContent}>{blocks}</Container>
      </View>
    </View>
  );
}

export default function App() {
  const [loaded, error] = useFonts({
    InterTight_300Light,
    InterTight_400Regular,
    InterTight_500Medium,
    DMMono_400Regular,
    DMMono_500Medium,
  });

  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <WalletProvider>
        <PricesProvider>
          <DemoProvider>
            <SessionProvider>
              <ToastProvider>
                {/* If the fonts fail to load, show the app in the system font rather than nothing. */}
                <View style={styles.page}>{loaded || error ? <Shell /> : <BootSkeleton />}</View>
              </ToastProvider>
            </SessionProvider>
          </DemoProvider>
        </PricesProvider>
      </WalletProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.paper },
  row: { flex: 1, flexDirection: 'row' },
  main: { flex: 1, backgroundColor: color.paper, overflow: 'hidden' },
  scrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: z.nav,
    pointerEvents: 'none',
    backgroundColor: color.tabBar,
    ...(WEB ? barGlass : null),
  },
  pill: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: z.popover, pointerEvents: 'box-none', paddingHorizontal: 16 },
  bootBar: { height: size.appBar, justifyContent: 'center' },
  bootMark: { width: 12, height: 12, borderRadius: 6, backgroundColor: color.accent, boxShadow: `0 0 0 1.5px ${color.ink}` },
  // Where Home's balance display sits (40 below the bar), in its own dark colour.
  bootDisplay: { marginTop: 40, backgroundColor: color.display },
  bootSection: { marginTop: 20 },
  bootTabs: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopWidth: 1, borderTopColor: color.line },
  bootRail: { width: size.rail, height: '100%', borderRightWidth: 1, borderRightColor: color.line, ...barGlass },
  bootSidebar: { width: size.sidebar, height: '100%', borderRightWidth: 1, borderRightColor: color.line, backgroundColor: color.surface },
  bootMarkBoxRail: { width: size.rail, height: 48, alignItems: 'center', justifyContent: 'center' },
  bootMarkBoxSide: { height: size.header, justifyContent: 'center', paddingHorizontal: 24 },
  bootHeader: { borderBottomWidth: 1, borderBottomColor: color.line },
  bootContent: { paddingTop: 24 },
});
