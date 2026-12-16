import { DMMono_400Regular, DMMono_500Medium } from '@expo-google-fonts/dm-mono';
import { InterTight_300Light, InterTight_400Regular, InterTight_500Medium } from '@expo-google-fonts/inter-tight';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { Component, useCallback, type ReactNode } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

import { useServerNews } from './src/api/hooks';
import { ScreenFrame } from './src/components/ScreenFrame';
import { OfflinePill, setPillHeight } from './src/components/StateView';
import { barGlass, TabBar } from './src/components/TabBar';
import { ToastProvider, useToast } from './src/components/Toast';
import { Button, Card, Led, Meta, Section, Skeleton } from './src/components/ui';
import { useKeyboardShown } from './src/hooks/layout';
import { scrollToTop } from './src/hooks/scrollTop';
import { haptics } from './src/lib/haptics';
import { NavProvider, StackView, useNav, useVisitedTabs } from './src/nav/nav';
import { renderRoute, ROOTS } from './src/nav/routes';
import { TABS, type Tab } from './src/nav/stack';
import { PricesProvider } from './src/state/prices';
import { SessionProvider, useSession } from './src/state/session';
import { color, radius, size, text, z } from './src/theme';
import { WalletProvider } from './src/wallet/WalletProvider';

/** Live on the phone: Privy's phone login needs Osprey's own phone build. */
function LiveNotice() {
  const { setMode } = useSession();
  return (
    <ScreenFrame title="Live">
      <Section n="01" title="Live" meta={<Meta led={<Led on={false} />}>Phone build</Meta>}>
        <Card padded>
          <Text style={text.heading}>Login comes with the phone build</Text>
          <Text style={[text.body, styles.gap8]}>
            Live shows your own test wallet on Base Sepolia. Logging in on the phone needs Osprey&apos;s own phone app,
            which comes later. For now, log in on the web version, or use Demo with pretend money.
          </Text>
          <Button label="Back to Demo" variant="primary" onPress={() => setMode('demo')} style={styles.gap16} />
        </Card>
      </Section>
    </ScreenFrame>
  );
}

const renderLive = Platform.OS === 'web' ? renderRoute : () => <LiveNotice />;
const WEB = Platform.OS === 'web';

/**
 * The tabs (each keeps its own stack once opened) and the tab bar. Live mode shows the wallet instead.
 * Over them: a scrim behind the status bar, and the offline / prices-late pill just under the app bar.
 */
function Shell() {
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const { mode } = useSession();
  const { tab, selectTab, canGoBack } = useNav();
  const visited = useVisitedTabs();
  const live = mode === 'live';
  // The tab bar would ride up on the keyboard: hide it while typing (phones only; the web can't tell).
  const keyboard = useKeyboardShown() && !WEB;
  useServerNews();

  // Another tab: switch, with a tick you can feel. The open tab again: back to its first
  // screen, or, already there, back to the top.
  const onSelect = useCallback(
    (t: Tab) => {
      if (t === tab && !canGoBack) {
        scrollToTop(ROOTS[t].name);
        return;
      }
      if (t !== tab) haptics.select();
      selectTab(t);
    },
    [tab, canGoBack, selectTab],
  );

  return (
    <View style={styles.fill}>
      {TABS.filter((t) => visited.includes(t)).map((t) => (
        <StackView key={t} stack={t} render={renderRoute} hidden={live || t !== tab} />
      ))}
      {live ? <StackView stack="live" render={renderLive} /> : null}
      {/* Content scrolling under the status bar fades behind this. */}
      <View style={[styles.statusScrim, { height: insets.top }]} />
      {/* Just under the app bar. Each screen's PillRoom opens room for it there, so it never covers content. */}
      <View
        style={[styles.pill, { top: insets.top + 8 + size.appBar }]}
        onLayout={(e) => {
          const { y, height } = e.nativeEvent.layout;
          setPillHeight(height);
          // A phone's toast sits below it, never on it.
          toast.setTopClear(height > 0 ? y + height : 0);
        }}
      >
        <OfflinePill />
      </View>
      {live || keyboard ? null : <TabBar bottomInset={insets.bottom} current={tab} onSelect={onSelect} />}
    </View>
  );
}

/** While the fonts load: Home's outline in pulsing shapes, never a blank screen. */
function BootSkeleton() {
  const insets = useSafeAreaInsets();
  return (
    <View style={styles.fill}>
      <View style={[styles.boot, { paddingTop: insets.top + 8 }]}>
        <View style={styles.bootBar}>
          <View style={styles.bootMark} />
        </View>
        <Skeleton width="100%" height={221} radius={radius.card} style={styles.bootDisplay} />
        <Skeleton width="100%" height={48} radius={radius.key} style={styles.gap8} />
        <Skeleton width="100%" height={216} radius={radius.card} style={styles.bootCard} />
      </View>
      <View style={[styles.bootTabs, barGlass, { height: size.tabBar + insets.bottom }]} />
    </View>
  );
}

function Navigation() {
  const { mode } = useSession();
  // Real money and Demo each start from their tabs' first screens: switching never keeps the other's screens open.
  return (
    <NavProvider key={mode === 'real' ? 'real' : 'demo'} roots={ROOTS} live={mode === 'live'}>
      <Shell />
    </NavProvider>
  );
}

/** A screen that crashed shows a plain message, never a stack trace. */
class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <View style={styles.crash}>
        <Card padded>
          <Text style={text.heading}>Something went wrong</Text>
          <Text style={[text.body, styles.gap8]}>Osprey hit a problem showing this screen. Your pretend money is safe on the server.</Text>
          <Button label="Try again" variant="primary" onPress={() => this.setState({ failed: false })} style={styles.gap16} />
        </Card>
      </View>
    );
  }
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
      <View style={styles.page}>
        <View style={styles.app}>
          <AppErrorBoundary>
            <ToastProvider>
              <WalletProvider>
                {/* If the fonts fail to load, show the app in the system font rather than nothing. */}
                {loaded || error ? (
                  <SessionProvider>
                    <PricesProvider>
                      <Navigation />
                    </PricesProvider>
                  </SessionProvider>
                ) : (
                  <BootSkeleton />
                )}
              </WalletProvider>
            </ToastProvider>
          </AppErrorBoundary>
        </View>
      </View>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.page },
  // On a wide web screen the app keeps phone width, centred.
  app: { flex: 1, width: '100%', maxWidth: size.appColumn, alignSelf: 'center', backgroundColor: color.paper, overflow: 'hidden' },
  fill: { flex: 1 },
  statusScrim: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: z.nav, pointerEvents: 'none', ...barGlass },
  pill: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: z.popover, pointerEvents: 'box-none', paddingHorizontal: 16 },
  boot: { paddingHorizontal: 16 },
  bootBar: { height: size.appBar, justifyContent: 'center' },
  bootMark: { width: 12, height: 12, borderRadius: 6, backgroundColor: color.accent, boxShadow: `0 0 0 1.5px ${color.ink}` },
  bootDisplay: { marginTop: 40, backgroundColor: color.display },
  bootCard: { marginTop: 56 },
  bootTabs: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopWidth: 1, borderTopColor: color.line },
  crash: { flex: 1, justifyContent: 'center', paddingHorizontal: 16 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
});
