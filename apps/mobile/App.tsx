import { DMMono_400Regular, DMMono_500Medium } from '@expo-google-fonts/dm-mono';
import { InterTight_300Light, InterTight_400Regular, InterTight_500Medium } from '@expo-google-fonts/inter-tight';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { Component, type ReactNode } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

import { useServerNews } from './src/api/hooks';
import { ScreenFrame } from './src/components/ScreenFrame';
import { TabBar } from './src/components/TabBar';
import { Button, Card, Led, Meta, Section, ToastProvider } from './src/components/ui';
import { NavProvider, StackView, useNav, useVisitedTabs } from './src/nav/nav';
import { renderRoute, ROOTS } from './src/nav/routes';
import { TABS } from './src/nav/stack';
import { PricesProvider } from './src/state/prices';
import { SessionProvider, useSession } from './src/state/session';
import { color, text } from './src/theme';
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

/** The tabs (each keeps its own stack once opened) and the tab bar. Live mode shows the wallet instead. */
function Shell() {
  const insets = useSafeAreaInsets();
  const { mode } = useSession();
  const { tab, selectTab } = useNav();
  const visited = useVisitedTabs();
  const live = mode === 'live';
  useServerNews();
  return (
    <View style={styles.fill}>
      {TABS.filter((t) => visited.includes(t)).map((t) => (
        <StackView key={t} stack={t} render={renderRoute} hidden={live || t !== tab} />
      ))}
      {live ? <StackView stack="live" render={renderLive} /> : null}
      {live ? null : <TabBar bottomInset={insets.bottom} current={tab} onSelect={selectTab} />}
    </View>
  );
}

function Navigation() {
  const { mode } = useSession();
  return (
    <NavProvider roots={ROOTS} live={mode === 'live'}>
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
                ) : null}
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
  app: { flex: 1, width: '100%', maxWidth: 480, alignSelf: 'center', backgroundColor: color.paper, overflow: 'hidden' },
  fill: { flex: 1 },
  crash: { flex: 1, justifyContent: 'center', paddingHorizontal: 16 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
});
