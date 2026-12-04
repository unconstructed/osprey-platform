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
import { SECTION_HEAD, Skeleton } from './src/components/ui';
import { useKeyboardShown, useLayout } from './src/hooks/layout';
import { useReducedMotion } from './src/hooks/motion';
import { haptics } from './src/lib/haptics';
import { AccountScreen } from './src/screens/AccountScreen';
import { ActivityScreen } from './src/screens/ActivityScreen';
import { HomeScreen, homeShape } from './src/screens/HomeScreen';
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
  const { account, saveFailed, loadFailed, saveFailures, loadFailures, reopened, retrySave, retryLoad } = useDemo();
  // The tab bar would ride up on the keyboard: hide it while typing (phones only; the web can't tell).
  const keyboard = useKeyboardShown() && !WEB;

  // Activity's "new" dot: Demo trades since Activity was last open. While it's open
  // everything counts as seen; after a Demo reset the count starts again. A retry that
  // opens the stored account in place of the in-memory one (opened when the device
  // didn't answer) starts it again too: those trades are old, not new.
  const fills = account ? account.fills.length : null;
  const lastAccount = useRef(account);
  const lastReopened = useRef(reopened);
  // Trades made in memory that the stored account replaced, for the toast below.
  const dropped = useRef(0);
  useEffect(() => {
    const swapped = reopened !== lastReopened.current;
    if (swapped) dropped.current = lastAccount.current?.fills.length ?? 0;
    lastReopened.current = reopened;
    lastAccount.current = account;
    if (fills === null) return;
    if (seenFillCount === null || swapped || fills < seenFillCount || (tab === 'activity' && fills !== seenFillCount)) setSeenFillCount(fills);
  }, [account, reopened, fills, seenFillCount, tab, setSeenFillCount]);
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
  // Saved again after a failure, however it came (this toast's Try again, the receipt's,
  // or a later save): say so. It also replaces a "not saved" toast still waiting behind
  // a sheet, so that one never shows after the problem has gone.
  const saveWasFailing = useRef(false);
  useEffect(() => {
    const was = saveWasFailing.current;
    saveWasFailing.current = saveFailed;
    if (saveFailed || !was) return;
    if (retrying.current === 'save') retrying.current = null;
    toast.show({ text: 'Saved on this device.', tone: 'success' });
  }, [saveFailed, toast]);
  // Opened at last. If trades made meanwhile (in memory) gave way to the stored account,
  // say so, whoever asked for the retry; otherwise confirm the toast's own Try again.
  useEffect(() => {
    if (loadFailed) return;
    const lost = dropped.current;
    dropped.current = 0;
    const asked = retrying.current === 'load';
    if (asked) retrying.current = null;
    if (lost > 0) {
      toast.show({ text: `Your saved Demo account is back. ${lost === 1 ? 'The unsaved trade is' : `The ${lost} unsaved trades are`} gone.`, tone: 'info' });
    } else if (asked) toast.show({ text: 'Your Demo account is open.', tone: 'success' });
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
        {/* Just under the app bar on phones, 8 under the header from tablet up. Each screen's
            PillRoom (ScreenFrame.tsx) opens room for it there, so it never covers content. */}
        <View
          style={[styles.pill, { top: insets.top + (phone ? 8 + size.appBar : size.header + 8) }]}
          // Its bottom edge, while it shows, so a phone's toast sits below it, never on it.
          onLayout={(e) => {
            const { y, height } = e.nativeEvent.layout;
            toast.setTopClear(height > 0 ? y + height : 0);
          }}
        >
          <OfflinePill />
        </View>
        {phone && !keyboard ? <TabBar current={tab} onSelect={onSelect} unseenActivity={unseen} bottomInset={insets.bottom} /> : null}
      </View>
    </View>
  );
}

/** Roughly how tall Home's cards are with phone padding, so the boot outline lands where they will. */
const BOOT_CARD = { signal: 216, setup: 152, lower: 200 } as const;

/**
 * While the fonts load: Home's outline in pulsing shapes, never a blank screen. The same
 * columns and starting points as Home (homeShape), so nothing jumps when it arrives.
 */
function BootSkeleton() {
  const layout = useLayout();
  const insets = useSafeAreaInsets();
  const home = homeShape(layout);
  // Wider padding (24 from tablet up) makes each card taller by what it adds, top and bottom.
  const card = (height: number, marginTop: number) => (
    <Skeleton width="100%" height={height + 2 * (layout.cardPad - 16)} radius={radius.card} style={{ marginTop }} />
  );
  // The balance display in its own dark colour, and the range keys 8 under it.
  const balance = (
    <>
      <Skeleton width="100%" height={home.displayHeight} radius={radius.card} style={[styles.bootDisplay, { marginTop: home.displayTop }]} />
      <Skeleton width="100%" height={48} radius={radius.key} style={styles.bootKeys} />
    </>
  );
  // Each column starts with a label row (SECTION_HEAD), as on Home.
  const blocks = home.cols ? (
    <>
      <View style={[styles.bootGrid, { columnGap: layout.cardGap, marginTop: home.rowTop }]}>
        <View style={[styles.bootCol, { flex: home.golden ? 1.618 : 1 }]}>
          {balance}
          {home.golden ? null : card(BOOT_CARD.lower, layout.sectionGap + SECTION_HEAD)}
        </View>
        <View style={[styles.bootCol, { flex: 1 }]}>
          {card(BOOT_CARD.signal, SECTION_HEAD)}
          {card(BOOT_CARD.setup, layout.cardGap)}
        </View>
      </View>
      {home.golden ? (
        <View style={[styles.bootGrid, { columnGap: layout.cardGap, marginTop: layout.cardGap }]}>
          {[0, 1, 2].map((i) => (
            <View key={i} style={[styles.bootCol, { flex: 1 }]}>
              {card(BOOT_CARD.lower, SECTION_HEAD)}
            </View>
          ))}
        </View>
      ) : null}
    </>
  ) : (
    <>
      {balance}
      {card(BOOT_CARD.signal, layout.sectionGap + SECTION_HEAD)}
    </>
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
      <View style={[rail ? styles.bootRail : styles.bootSidebar, { paddingTop: insets.top }]}>
        <View style={rail ? styles.bootMarkBoxRail : styles.bootMarkBoxSide}>
          <View style={styles.bootMark} />
        </View>
      </View>
      <View style={styles.main}>
        <View style={[styles.bootHeader, { height: size.header + insets.top }]} />
        <Container style={{ paddingTop: home.topGap }}>{blocks}</Container>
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
  bootDisplay: { backgroundColor: color.display },
  bootKeys: { marginTop: 8 },
  bootGrid: { flexDirection: 'row', alignItems: 'flex-start' },
  bootCol: { minWidth: 0 },
  bootTabs: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopWidth: 1, borderTopColor: color.line },
  bootRail: { width: size.rail, height: '100%', borderRightWidth: 1, borderRightColor: color.line, ...barGlass },
  bootSidebar: { width: size.sidebar, height: '100%', borderRightWidth: 1, borderRightColor: color.line, backgroundColor: color.surface },
  bootMarkBoxRail: { width: size.rail, height: size.header, alignItems: 'center', justifyContent: 'center' },
  bootMarkBoxSide: { height: size.header, justifyContent: 'center', paddingHorizontal: 24 },
  bootHeader: { borderBottomWidth: 1, borderBottomColor: color.line },
});
