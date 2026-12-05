import type { AccountMode, Me } from '@osprey/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { getMe, setAccessTokenGetter } from '../api/client';
import { invalidate, POLL, resetApiCache, useApi } from '../api/hooks';
import { Button, ErrorBox, Loading } from '../components/ui';
import { color, font } from '../theme';
import { useWallet } from '../wallet/WalletProvider';

// Who is using the app: this device (Demo, pretend money), or on the web also their Privy login. Loads GET /me
// before showing the app; if the API can't be reached, says so plainly with a Retry.

type Session = {
  /** The API's view of the user: level, limits, pause, devTools. */
  me: Me;
  /** Fetch /me again (or invalidate('me')). */
  refreshMe: () => Promise<void>;
  /** Demo: pretend money through the API. Live: your own test wallet (web only, for now). */
  mode: AccountMode;
  setMode: (mode: AccountMode) => void;
  /** True when the API knows you by your Privy login (web), not only by this device. */
  loggedIn: boolean;
};

const SessionContext = createContext<Session | null>(null);

/** How long to wait for Privy to say whether someone is logged in before going on as this device. */
const PRIVY_WAIT_MS = 4000;

export function SessionProvider({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const wallet = useWallet();
  const getToken = wallet.status === 'in' || wallet.status === 'creating' ? wallet.getAccessToken : null;
  const identity = getToken ? 'privy' : 'device';

  const [waited, setWaited] = useState(false);
  const known = wallet.status !== 'loading' || waited;
  useEffect(() => {
    if (wallet.status !== 'loading') return;
    const id = setTimeout(() => setWaited(true), PRIVY_WAIT_MS);
    return () => clearTimeout(id);
  }, [wallet.status]);

  // Before /me is fetched (this effect runs before useApi's below): tell the client who is asking. When that
  // changes (log in or out), forget every answer and fetch again; the old /me shows until the new one arrives.
  const appliedIdentity = useRef<string | null>(null);
  useEffect(() => {
    if (!known) return;
    setAccessTokenGetter(getToken);
    if (appliedIdentity.current !== null && appliedIdentity.current !== identity) resetApiCache(['me']);
    appliedIdentity.current = identity;
  }, [known, getToken, identity]);

  // Polled, so a pause made elsewhere (a loss limit, another device) shows here too.
  const meQ = useApi(known ? 'me' : null, getMe, { pollMs: POLL.me });
  const [mode, setMode] = useState<AccountMode>('demo');
  const refreshMe = useCallback(() => invalidate('me'), []);
  const me = meQ.data;
  const value = useMemo(() => (me ? { me, refreshMe, mode, setMode, loggedIn: me.kind === 'privy' } : null), [me, refreshMe, mode]);

  if (value) return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;

  const padding = { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 };
  if (!meQ.error) {
    return (
      <View style={[styles.full, padding]}>
        <Wordmark />
        <Loading label="Opening Osprey" />
      </View>
    );
  }
  return (
    <View style={[styles.full, padding]}>
      <Wordmark />
      <ErrorBox error={meQ.error} onRetry={() => void meQ.refresh()} retrying={meQ.refreshing} />
      {meQ.error.status === 401 && (wallet.status === 'in' || wallet.status === 'creating') ? (
        <Button label="Log out" variant="secondary" onPress={wallet.logout} style={styles.gap} />
      ) : null}
    </View>
  );
}

function Wordmark() {
  return (
    <View style={styles.wordmark} accessibilityRole="header" accessibilityLabel="Osprey">
      <View style={styles.mark} />
      <Text style={styles.wordmarkText}>osprey</Text>
    </View>
  );
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession needs a SessionProvider');
  return session;
}

const styles = StyleSheet.create({
  full: { flex: 1, paddingHorizontal: 16, justifyContent: 'center', gap: 16, backgroundColor: color.paper },
  gap: { marginTop: 0 },
  wordmark: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginBottom: 8 },
  mark: { width: 10, height: 10, borderRadius: 5, backgroundColor: color.accent, boxShadow: `0 0 0 1.5px ${color.ink}` },
  wordmarkText: { fontFamily: font.monoMedium, fontSize: 16, letterSpacing: -0.32, color: color.ink },
});
