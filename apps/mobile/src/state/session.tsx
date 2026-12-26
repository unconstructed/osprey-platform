import type { Me, TradeCoin } from '@osprey/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, ScrollView, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { currentBook, getMe, inBook, setAccessTokenGetter, toApiError, type Book } from '../api/client';
import { invalidate, POLL, resetApiCache, switchBook, useApi, useBook } from '../api/hooks';
import { OrreryBackground, type Box, type Planet } from '../components/OrreryBackground';
import { WalletPrompt } from '../components/WalletPrompt';
import { Button, ErrorBox, Loading } from '../components/ui';
import { openOn } from '../lib/realMoney';
import { usePaperCoins, useRealTradeCoins } from './coins';
import { useToast } from './toast';
import { color, font } from '../theme';
import { useWallet } from '../wallet/WalletProvider';

// Who is using the app: their Privy login (nothing shows without one). Loads GET /me before showing the app; if the API
// can't be reached, says so plainly with a Retry. The side shown decides the book the API answers for (client.ts):
// Crypto (the owner and invited customers) is the real book; Stocks is the person's own, whose money is in their own
// Alpaca account. The paper account is a separate account on the server, with both sides. The app opens on paper until
// the person has a real-money account (me.realMoney.started), then always on real money: on Crypto if they have turned
// it on, else on Stocks. Account switches between the two at any time.

export type Side = 'crypto' | 'stocks';

type Session = {
  /** The API's view of the user on this side: level, limits, pause, devTools. */
  me: Me;
  /** Fetch /me again (or invalidate('me')). */
  refreshMe: () => Promise<void>;
  /** Crypto: your own wallet on Base. Stocks: your own Alpaca account. */
  side: Side;
  /** Shows the other side (the server is asked first; it refuses crypto to anyone who may not use it yet). False if
   * refused. */
  setSide: (side: Side) => Promise<boolean>;
  /** May trade crypto with real money: the owner and invited customers. */
  realCrypto: boolean;
  /** In the paper account: paper money on both sides, for everyone. */
  paper: boolean;
  /** Opens the paper account (the server makes it the first time), or goes back to real money. */
  setPaper: (on: boolean) => Promise<void>;
};

const NO_PLANETS: Planet[] = [];
export const bookOf = (side: Side): Book => (side === 'crypto' ? 'real' : 'own');
/** The latest switch asked for: an older one that answers late changes nothing. */
let switchTicket = 0;

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const wallet = useWallet();
  const getToken = wallet.status === 'in' || wallet.status === 'creating' ? wallet.getAccessToken : null;
  const identity = getToken ? 'in' : 'out';

  // Whether the book this login opens on (openOn) has been asked for.
  const [opened, setOpened] = useState(false);
  // The paper account is one book for both sides, so the side shown there is kept here.
  const [paperSide, setPaperSide] = useState<Side>('crypto');
  const [realCrypto, setRealCrypto] = useState(false);

  // Before /me is fetched (this effect runs before useApi's below): tell the client who is asking. When that
  // changes (log in or out), forget every answer and fetch again.
  const appliedIdentity = useRef(identity);
  useEffect(() => {
    setAccessTokenGetter(getToken);
    if (appliedIdentity.current !== identity) {
      switchTicket++; // a switch still being asked belongs to the old login
      if (currentBook() !== 'own') switchBook('own');
      else resetApiCache();
      setOpened(false);
      setRealCrypto(false);
    }
    appliedIdentity.current = identity;
  }, [getToken, identity]);

  // Polled, so a pause made elsewhere (a loss limit, another device) shows here too. One per book.
  const meQ = useApi(getToken ? 'me' : null, getMe, { pollMs: POLL.me });
  const shown = useBook();
  const paper = shown === 'paper';
  const side: Side = paper ? paperSide : shown === 'real' ? 'crypto' : 'stocks';
  const me = meQ.data;
  // Only the live books say who may (set while rendering, as React suggests for state that follows data).
  const may = me?.realMoney?.allowed === true;
  if (me && !paper && may !== realCrypto) setRealCrypto(may);
  const toast = useToast();

  /** Asks the server first, in the book we go to: the real book refuses anyone who may not use it (403). */
  const goTo = useCallback(async (want: Book) => {
    const ticket = ++switchTicket;
    if (want === currentBook()) return;
    try {
      const nextMe = await inBook(want, getMe);
      if (ticket === switchTicket) switchBook(want, { me: nextMe });
    } catch (e) {
      if (ticket === switchTicket) throw e;
    }
  }, []);
  const refused = useCallback((e: unknown) => toast.show(toApiError(e).message, 'error'), [toast]);
  const setSide = useCallback(
    async (next: Side) => {
      if (paper) setPaperSide(next);
      else await goTo(bookOf(next)).catch(refused);
      return paper || currentBook() === bookOf(next);
    },
    [goTo, paper, refused],
  );
  const setPaper = useCallback(
    async (on: boolean) => {
      if (on) {
        setPaperSide('crypto'); // ready at once; stocks need an Alpaca paper account first
        return goTo('paper').catch(refused);
      }
      // Back to real money, on the side shown here; on Stocks when crypto isn't open to them, or is refused.
      if (paperSide === 'crypto' && realCrypto && (await goTo('real').then(() => true, () => false))) return;
      return goTo('own').catch(refused);
    },
    [goTo, paperSide, realCrypto, refused],
  );

  const opening = !!me && !opened;
  const first = me ? openOn(me) : 'own';
  useEffect(() => {
    // Refused: stay on Stocks. Tapping Crypto says why.
    if (opening) void goTo(first).catch(() => undefined).finally(() => setOpened(true));
  }, [opening, first, goTo]);

  const refreshMe = useCallback(() => invalidate('me'), []);
  const value = useMemo(() => (me ? { me, refreshMe, side, setSide, realCrypto, paper, setPaper } : null), [me, refreshMe, side, setSide, realCrypto, paper, setPaper]);

  const padding = { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 };
  if (!getToken && wallet.status !== 'loading') {
    return (
      <Front>
        <WalletPrompt wallet={wallet} />
      </Front>
    );
  }
  if (value && getToken && !opening) return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
  if (!meQ.error || me) {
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
      {/* The way out that needs no Osprey server: your wallet's key in Privy's own window. */}
      {wallet.status === 'in' ? (
        <Button label="Export your wallet's key" variant="secondary" onPress={() => void wallet.exportKey().catch(() => undefined)} style={styles.gap} />
      ) : null}
    </View>
  );
}

/** The first screen, before anyone is logged in: the printed sky behind the sign-in card. It scrolls on a small phone. */
function Front({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const [page, setPage] = useState<Box>({ x: 0, y: 0, width: 0, height: 0 });
  const [card, setCard] = useState<Box | null>(null);
  const [scrollY] = useState(() => new Animated.Value(0));
  return (
    <ScrollView style={styles.fill} contentContainerStyle={styles.front} showsVerticalScrollIndicator={false}>
      <View style={styles.fill} onLayout={(e) => setPage(e.nativeEvent.layout)}>
        <OrreryBackground width={page.width} height={page.height} display={card} guardrailsY={null} scrollY={scrollY} still planets={NO_PLANETS} />
        <View style={[styles.frontBody, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]}>
          <Wordmark style={styles.frontMark} />
          <View onLayout={(e) => setCard(e.nativeEvent.layout)}>{children}</View>
        </View>
      </View>
    </ScrollView>
  );
}

function Wordmark({ style }: { style?: ViewStyle }) {
  return (
    <View style={[styles.wordmark, style]} accessibilityRole="header" accessibilityLabel="Osprey">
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

/** The coins a form may offer: the server's list of coins that trade on Base (BTC and ETH by default); every coin in
 * the paper account. */
export function useTradeCoins(): readonly TradeCoin[] {
  const { side, paper } = useSession();
  const real = useRealTradeCoins(side === 'crypto' && !paper);
  const all = usePaperCoins(paper);
  return paper ? all : real;
}

const styles = StyleSheet.create({
  full: { flex: 1, paddingHorizontal: 16, justifyContent: 'center', gap: 16, backgroundColor: color.paper },
  fill: { flex: 1 },
  front: { flexGrow: 1, backgroundColor: color.paper },
  frontBody: { flex: 1, paddingHorizontal: 16, justifyContent: 'center' },
  frontMark: { justifyContent: 'flex-start', marginLeft: 16, marginBottom: 24 },
  gap: { marginTop: 0 },
  wordmark: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginBottom: 8 },
  mark: { width: 10, height: 10, borderRadius: 5, backgroundColor: color.accent, boxShadow: `0 0 0 1.5px ${color.ink}` },
  wordmarkText: { fontFamily: font.monoMedium, fontSize: 16, letterSpacing: -0.32, color: color.ink },
});
