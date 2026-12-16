import type { AccountMode, Me, TradeCoin } from '@osprey/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { currentBook, getMe, inBook, setAccessTokenGetter, toApiError, type Book } from '../api/client';
import { invalidate, POLL, resetApiCache, switchBook, useApi, useBook } from '../api/hooks';
import { Button, ErrorBox, Loading } from '../components/ui';
import { useCoins, useRealTradeCoins } from './coins';
import { useToast } from './toast';
import { color, font } from '../theme';
import { useWallet } from '../wallet/WalletProvider';

// Who is using the app: this device (Demo, pretend money), or on the web also their Privy login. Loads GET /me
// before showing the app; if the API can't be reached, says so plainly with a Retry. The mode decides the book the
// API answers for (client.ts): Real money (the owner only) is the real book; Demo and Live are the person's own. A
// reload starts in Demo again.

type Session = {
  /** The API's view of the user: level, limits, pause, devTools. */
  me: Me;
  /** Fetch /me again (or invalidate('me')). */
  refreshMe: () => Promise<void>;
  /** Demo: pretend money through the API. Live: your own test wallet (web only, for now). Real: the owner's real
   * money (the server is asked first; it refuses anyone else). */
  mode: AccountMode;
  setMode: (mode: AccountMode) => void;
  /** True when the API knows you by your Privy login (web), not only by this device. */
  loggedIn: boolean;
  /** The owner, who may use real money: the top switch reads Real money instead of Live. */
  owner: boolean;
};

const bookOf = (mode: AccountMode): Book => (mode === 'real' ? 'real' : 'demo');
/** The latest switch asked for: an older one that answers late changes nothing. */
let switchTicket = 0;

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
    if (appliedIdentity.current !== null && appliedIdentity.current !== identity) {
      // Logged out (or in as someone else): never stay on the real book. Back to Demo, everything fetched again.
      if (currentBook() === 'real') switchBook('demo');
      else resetApiCache(['me']);
    }
    appliedIdentity.current = identity;
  }, [known, getToken, identity]);

  // Polled, so a pause made elsewhere (a loss limit, another device) shows here too. One per book.
  const meQ = useApi(known ? 'me' : null, getMe, { pollMs: POLL.me });
  const [chosen, setChosen] = useState<AccountMode>('demo');
  // The mode follows the book: Real money exactly while the real book is shown (switchBook below), else Demo or Live.
  const book = useBook();
  const mode: AccountMode = book === 'real' ? 'real' : chosen === 'real' ? 'demo' : chosen;
  const toast = useToast();
  const setMode = useCallback(
    (next: AccountMode) => {
      const want = bookOf(next);
      const ticket = ++switchTicket;
      setChosen(next);
      if (want === currentBook()) return;
      void (async () => {
        try {
          // Ask the server first, in the book we go to: only the owner's login may use the real book (403 otherwise).
          const nextMe = await inBook(want, getMe);
          if (ticket === switchTicket) switchBook(want, { me: nextMe });
        } catch (e) {
          if (ticket === switchTicket) toast.show(toApiError(e).message, 'error');
        }
      })();
    },
    [toast],
  );
  const refreshMe = useCallback(() => invalidate('me'), []);
  const me = meQ.data;
  const value = useMemo(
    () => (me ? { me, refreshMe, mode, setMode, loggedIn: me.kind === 'privy' || me.kind === 'real', owner: me.realMoney?.allowed === true } : null),
    [me, refreshMe, mode, setMode],
  );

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
      {/* The way out that needs no Osprey server: log in with Privy, then your wallet's key in Privy's own window. */}
      {meQ.error.status === 0 && wallet.status === 'out' ? (
        <Button label="Log in to your wallet" variant="secondary" onPress={wallet.login} style={styles.gap} />
      ) : null}
      {wallet.status === 'in' ? (
        <Button label="Export your wallet's key" variant="secondary" onPress={() => void wallet.exportKey().catch(() => undefined)} style={styles.gap} />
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

/** The coins a form may offer: every coin Demo trades (Coinbase's dollar markets, featured first), or in REAL MONEY
 * mode only the coins real money trades (the server's list; BTC and ETH by default). */
export function useTradeCoins(): readonly TradeCoin[] {
  const real = useSession().mode === 'real';
  const demo = useCoins();
  const realCoins = useRealTradeCoins(real);
  return real ? realCoins : demo;
}

const styles = StyleSheet.create({
  full: { flex: 1, paddingHorizontal: 16, justifyContent: 'center', gap: 16, backgroundColor: color.paper },
  gap: { marginTop: 0 },
  wordmark: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginBottom: 8 },
  mark: { width: 10, height: 10, borderRadius: 5, backgroundColor: color.accent, boxShadow: `0 0 0 1.5px ${color.ink}` },
  wordmarkText: { fontFamily: font.monoMedium, fontSize: 16, letterSpacing: -0.32, color: color.ink },
});
