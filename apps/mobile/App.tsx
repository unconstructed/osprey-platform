import { DMMono_400Regular, DMMono_500Medium } from '@expo-google-fonts/dm-mono';
import { InterTight_300Light, InterTight_400Regular, InterTight_500Medium } from '@expo-google-fonts/inter-tight';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { StyleSheet, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

import { TabBar, type Tab } from './src/components/TabBar';
import { FrameWidthProvider } from './src/hooks/layout';
import { AccountScreen } from './src/screens/AccountScreen';
import { ActivityScreen } from './src/screens/ActivityScreen';
import { HomeScreen } from './src/screens/HomeScreen';
import { TradeScreen } from './src/screens/TradeScreen';
import { DemoProvider } from './src/state/demo';
import { PricesProvider } from './src/state/prices';
import { SessionProvider, useSession } from './src/state/session';
import { color } from './src/theme';
import { WalletProvider } from './src/wallet/WalletProvider';

const READY: Tab[] = ['home', 'trade', 'activity', 'account'];

// On a wide web screen the app keeps phone width, centred, and shared components size
// themselves to that column. Remove both together when the tablet rail and the
// desktop sidebar land.
const APP_MAX_WIDTH = 480;

/** The screens and the tab bar. Demo first: it works without logging in. */
function Shell() {
  const insets = useSafeAreaInsets();
  const { tab, navigate, mode, setMode } = useSession();
  const props = { mode, onModeChange: setMode };
  return (
    <View style={styles.app}>
      {tab === 'trade' ? (
        <TradeScreen {...props} />
      ) : tab === 'activity' ? (
        <ActivityScreen {...props} />
      ) : tab === 'account' ? (
        <AccountScreen {...props} />
      ) : (
        <HomeScreen {...props} />
      )}
      <TabBar bottomInset={insets.bottom} current={tab} ready={READY} onSelect={(t: Tab) => navigate(t)} />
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
      {/* If the fonts fail to load, show the app in the system font rather than nothing. */}
      <WalletProvider>
        <PricesProvider>
          <DemoProvider>
            <SessionProvider>
              <FrameWidthProvider value={APP_MAX_WIDTH}>
                <View style={styles.page}>{loaded || error ? <Shell /> : null}</View>
              </FrameWidthProvider>
            </SessionProvider>
          </DemoProvider>
        </PricesProvider>
      </WalletProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.page },
  app: { flex: 1, width: '100%', maxWidth: APP_MAX_WIDTH, alignSelf: 'center', backgroundColor: color.paper, overflow: 'hidden' },
});
