import type { AccountMode, Coin, Holding } from '@osprey/shared';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Animated, StyleSheet, View, type ViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppBar, PageHeader, useHeaderHeight } from '../components/AppBar';
import { BalanceDisplay, type BalanceNote } from '../components/BalanceDisplay';
import { Footer } from '../components/Footer';
import { GuardrailsCard } from '../components/GuardrailsCard';
import { HoldingsCard, holdingsMeta, withShares } from '../components/HoldingsCard';
import { OrreryBackground, type Box, type Planet } from '../components/OrreryBackground';
import { PaperGrid } from '../components/PaperGrid';
import { RangeKeys } from '../components/RangeKeys';
import { Container } from '../components/ScreenFrame';
import { SetupCard } from '../components/SetupCard';
import { SignalCard, signalMeta } from '../components/SignalCard';
import { StrategiesCard, strategiesMeta } from '../components/StrategiesCard';
import { useToast } from '../components/Toast';
import { WalletPrompt } from '../components/WalletPrompt';
import { Led, Meta, Section, SECTION_HEAD } from '../components/ui';
import { useLayout } from '../hooks/layout';
import { NATIVE_DRIVER, useReducedMotion } from '../hooks/motion';
import { useValueHistory } from '../hooks/useValueHistory';
import { useWalletBalances } from '../hooks/useWalletBalances';
import { change24hPct } from '../lib/coinbase';
import { formatUsd } from '../lib/format';
import { haptics } from '../lib/haptics';
import { accountValue, holdingsOf, type Amounts, type Fill } from '../lib/paper';
import { boughtSummary, signalWhy } from '../lib/signal';
import { SIGNAL, SIGNAL_CARD } from '../mock';
import { useDemo } from '../state/demo';
import { pricesOf, usePrices } from '../state/prices';
import { useSession, useSignalCountdown } from '../state/session';
import { coinTints, color } from '../theme';
import { useWallet } from '../wallet/WalletProvider';
import type { Wallet } from '../wallet/types';

// The three biggest holdings ride the outer orbits. A planet's area matches the
// coin's share, so a coin at 50% has radius 10.
const ORBITS = [
  { orbit: 1, startDeg: 183 },
  { orbit: 2, startDeg: 181 },
  { orbit: 3, startDeg: 140 },
];

function planetsFor(holdings: Holding[], tints: Partial<Record<Coin, string>>): Planet[] {
  return withShares(holdings)
    .slice(0, ORBITS.length)
    .map((h, i) => ({ ...ORBITS[i], radius: 10 * Math.sqrt(h.share / 0.5), tint: tints[h.coin] ?? color.ink2 }));
}

const NO_FILLS: Fill[] = [];
const YEAR = 365 * 86_400;
/** Content this wide or more is laid out in columns. */
const COLUMNS_AT = 600;
/** From here the balance column takes the golden share and the lower cards sit three across. */
const GOLDEN_AT = 900;

function walletStatus(wallet: Wallet): string {
  if (wallet.status === 'out') return 'Logged out';
  if (wallet.status === 'creating') return 'Making your wallet';
  if (wallet.status === 'unavailable') return 'Phone login comes later';
  return 'Loading';
}

/** The signal card with its countdown, so only the card redraws each second, not the whole screen. */
function TimedSignalCard(props: Omit<ComponentProps<typeof SignalCard>, 'secondsLeft'>) {
  const secondsLeft = useSignalCountdown();
  return <SignalCard {...props} secondsLeft={secondsLeft} />;
}

type Measurable = ViewInstance | null;

/** Where `node` sits inside `within`, or null if either isn't on screen yet. */
function measureIn(node: Measurable, within: Measurable, done: (box: Box) => void) {
  if (!node || !within) return;
  node.measureLayout(within, (x, y, width, height) => done({ x, y, width, height }), () => undefined);
}

const sameBox = (a: Box | null, b: Box) => !!a && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export function HomeScreen({ mode, onModeChange }: { mode: AccountMode; onModeChange: (mode: AccountMode) => void }) {
  const layout = useLayout();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const still = useReducedMotion();
  const toast = useToast();
  // Phones: the app bar scrolls with the page. Tablet and desktop: a fixed header.
  const phone = layout.kind === 'phone';
  // Wide content: two rows of columns, everything on a desktop above the fold.
  const cols = layout.contentWidth >= COLUMNS_AT;
  const golden = layout.contentWidth >= GOLDEN_AT;
  const [scrollY] = useState(() => new Animated.Value(0));
  const onScroll = useMemo(
    () => Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: NATIVE_DRIVER }),
    [scrollY],
  );

  // The signal, the pause and the chart range live in the session, so switching tabs
  // never resets them, and the bell and Getting started always agree with this screen.
  const { scrollRef, focus, clearFocus, navigate, range, setRange, paused, togglePaused, signal, decide, resetSignal } = useSession();
  const live = mode === 'live';

  // Demo: pretend money at live prices.
  const { account, trade } = useDemo();
  const prices = usePrices();
  const { quotes } = prices;
  const priceMap = useMemo(() => pricesOf(quotes), [quotes]);
  const demoValue = account ? accountValue(account.cash, account.qty, priceMap) : null;
  const demoHoldings = useMemo(() => (account ? holdingsOf(account.cash, account.qty, priceMap) : []), [account, priceMap]);
  const demoStart = useMemo(() => ({ cash: account?.startUsd ?? 0, qty: {} }), [account?.startUsd]);
  const demoHistory = useValueHistory({
    start: demoStart,
    fills: account?.fills ?? NO_FILLS,
    startedAt: account ? Date.parse(account.startedAt) / 1000 : 0,
    range,
    liveValue: demoValue,
  });

  // Live: the user's own wallet on Base Sepolia, its test coins valued at real prices.
  const wallet = useWallet();
  const walletRead = useWalletBalances(wallet.status === 'in' ? wallet.address : null);
  const { balances } = walletRead;
  const liveQty = useMemo<Amounts>(() => (balances && balances.eth > 0 ? { ETH: balances.eth } : {}), [balances]);
  const liveCash = balances?.usdc ?? 0;
  const liveValue = balances ? accountValue(liveCash, liveQty, priceMap) : null;
  const liveHoldings = useMemo(() => (balances ? holdingsOf(liveCash, liveQty, priceMap) : []), [balances, liveCash, liveQty, priceMap]);
  const liveStart = useMemo(() => ({ cash: liveCash, qty: liveQty }), [liveCash, liveQty]);
  // The wallet's own history isn't read yet: "ALL" shows today's coins over the past year.
  const [yearAgo] = useState(() => Math.floor(Date.now() / 1000) - YEAR);
  const liveHistory = useValueHistory({ start: liveStart, fills: NO_FILLS, startedAt: yearAgo, range, liveValue });

  const balanceUsd = live ? liveValue : demoValue;
  const history = live ? liveHistory : demoHistory;
  const period = live && !balances ? null : history.period;
  const holdings = live ? liveHoldings : demoHoldings;

  // What the balance says when it has no number or no chart: never "loading" for ever.
  let status: string | undefined;
  let note: BalanceNote | null = null;
  if (balanceUsd === null) {
    if (live && wallet.status !== 'in' && wallet.status !== 'loading') status = walletStatus(wallet);
    else if (live && wallet.status === 'in' && walletRead.failed && !balances)
      note = { text: "Balance didn't load", onRetry: walletRead.refresh, busy: walletRead.refreshing };
    else if (prices.offline || prices.browserOffline) note = { text: "Prices didn't load", onRetry: prices.retry, busy: prices.fetching };
  } else if (!period && history.failed) {
    note = { text: "Chart didn't load.", onRetry: history.retry };
  }
  // A Demo with no trades yet hasn't changed: say what it is instead.
  const zeroText = !live && account && account.fills.length === 0 ? `Ready · ${formatUsd(account.startUsd, 0)} of pretend money` : 'No change yet';
  // The chart: shorter on short phones, taller on desktop. The text above it is always 136.
  const chartHeight = layout.kind === 'desktop' ? 120 : layout.short ? 64 : 84;
  const tints = useMemo(() => coinTints(holdings.map((h) => h.coin)), [holdings]);
  const planets = useMemo(() => planetsFor(holdings, tints), [holdings, tints]);

  // Approve fills at the live price, so it waits for one.
  const priced = !prices.offline && !prices.browserOffline && quotes[SIGNAL.coin] !== undefined;

  // A failed approval says why, with a way to try again. Nothing changed, so no celebration.
  function approve() {
    const result = trade({ coin: SIGNAL.coin, side: SIGNAL.direction, usd: SIGNAL_CARD.amountUsd });
    if (result.ok) {
      decide('approved', result.fill);
      return;
    }
    haptics.warn();
    toast.show({ text: result.reason, tone: 'error', action: { label: 'Try again', onPress: approve } });
  }
  const skip = () => decide('skipped');

  // Why this signal, from the market right now; and after an approval, what the account holds.
  const quote = quotes[SIGNAL.coin];
  const why = signalWhy(quote ? change24hPct(quote) : null, { coin: SIGNAL.coin, strategyName: SIGNAL_CARD.strategyName, dipPct: SIGNAL_CARD.dipPct });
  const fill = signal.fill;
  const bought =
    signal.state === 'approved' && fill && account
      ? boughtSummary({
          coin: fill.coin,
          heldUsd: (account.qty[fill.coin] ?? 0) * (priceMap[fill.coin] ?? fill.price),
          totalUsd: demoValue ?? account.cash + (account.qty[fill.coin] ?? 0) * fill.price,
          cashUsd: account.cash,
          account: 'Demo',
        })
      : null;

  // --- Where things sit on the page, for the background and for "scroll to the signal". ---
  const contentRef = useRef<ViewInstance>(null);
  const displayRef = useRef<ViewInstance>(null);
  const guardrailsRef = useRef<ViewInstance>(null);
  const signalRef = useRef<ViewInstance>(null);
  const setupRef = useRef<ViewInstance>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [display, setDisplay] = useState<Box | null>(null);
  const [guardrails, setGuardrails] = useState<Box | null>(null);

  // Both anchors, measured against the full-width content, so they stay right inside columns.
  const measureAnchors = useCallback(() => {
    measureIn(displayRef.current, contentRef.current, (b) => setDisplay((d) => (sameBox(d, b) ? d : b)));
    measureIn(guardrailsRef.current, contentRef.current, (b) => setGuardrails((g) => (sameBox(g, b) ? g : b)));
  }, []);

  // Opened from the bell or Getting started: bring the signal (or the card) into view, once,
  // just below whatever covers the top of the page.
  const cover = phone ? insets.top : headerHeight;
  const setupGap = cols ? layout.cardGap : layout.sectionGap;
  const laidOut = size.height > 0;
  useEffect(() => {
    if (focus === null || !laidOut) return;
    const target = focus === 'setup' ? setupRef.current : signalRef.current;
    // Both wrappers start at their child's top margin; skip it, so the label itself lands there.
    const extra = focus === 'setup' ? setupGap : cols ? 0 : layout.sectionGap;
    measureIn(target, contentRef.current, (b) =>
      scrollRef.current?.scrollTo({ y: Math.max(0, b.y + extra - cover - 8), animated: !still }),
    );
    clearFocus();
  }, [focus, laidOut, cover, setupGap, cols, layout.sectionGap, still, scrollRef, clearFocus]);

  // --- The pieces, placed below for phone or wide. ---
  const waiting = signal.state === 'waiting';
  const balanceBlock = (
    <>
      <View ref={displayRef} onLayout={measureAnchors} style={{ marginTop: cols ? SECTION_HEAD : 16 }}>
        <BalanceDisplay
          mode={mode}
          balanceUsd={balanceUsd}
          period={period}
          range={range}
          note={note}
          status={status}
          zeroText={zeroText}
          chartHeight={chartHeight}
          still={still}
        />
      </View>
      <RangeKeys value={range} onChange={setRange} />
    </>
  );

  // Stays mounted in Live through the login, so a login that finishes here gets its "Wallet ready".
  const prompt = live ? <WalletPrompt wallet={wallet} style={{ marginTop: cols ? layout.sectionGap : 32 }} /> : null;

  const signalBlock = (
    <>
      <View ref={signalRef} collapsable={false}>
        <Section
          n="02"
          title="Signal"
          flush={cols}
          meta={<Meta led={<Led on={waiting && !paused} blink still={still} />}>{signalMeta(signal.state, paused)}</Meta>}
        >
          <TimedSignalCard
            state={signal.state}
            paused={paused}
            fill={fill}
            why={why}
            live={live}
            priced={priced}
            bought={bought}
            onApprove={approve}
            onSkip={skip}
            onReset={resetSignal}
            onSwitchToDemo={() => onModeChange('demo')}
            onSeeActivity={() => navigate('activity')}
          />
        </Section>
      </View>
      <View ref={setupRef} collapsable={false}>
        <SetupCard variant="compact" style={{ marginTop: setupGap }} />
      </View>
    </>
  );

  const strategies = (
    <Section n="03" title="Strategies" flush={cols} meta={<Meta>{strategiesMeta(paused)}</Meta>}>
      <StrategiesCard paused={paused} />
    </Section>
  );
  const holdingsBlock = (
    <Section n="04" title="Holdings" flush={golden} meta={<Meta>{holdingsMeta(holdings)}</Meta>}>
      <HoldingsCard holdings={holdings} tints={tints} />
    </Section>
  );
  const guardrailsBlock = (
    <Section n="05" title="Guardrails" flush={cols} meta={<Meta>{paused ? 'Paused' : 'Armed'}</Meta>}>
      <View ref={guardrailsRef} onLayout={measureAnchors} collapsable={false}>
        <GuardrailsCard paused={paused} onTogglePause={togglePaused} />
      </View>
    </Section>
  );

  // Explicit columns, not wrapping: the balance takes 1 (or the golden 1.618) to the signal's 1.
  const col = (flex: number, children: ReactNode) => <View style={cols ? [styles.col, { flex }] : null}>{children}</View>;
  const row = (style: object | null, children: ReactNode) => <View style={cols ? [styles.row, { columnGap: layout.cardGap }, style] : null}>{children}</View>;

  const body = (
    <>
      {phone ? <AppBar mode={mode} onModeChange={onModeChange} /> : null}
      {row(
        null,
        <>
          {col(golden ? 1.618 : 1, balanceBlock)}
          {cols ? null : prompt}
          {col(1, signalBlock)}
        </>,
      )}
      {cols ? prompt : null}
      {row(
        { marginTop: layout.sectionGap, alignItems: golden ? 'stretch' : 'flex-start' },
        <>
          {col(1, <>{strategies}{golden ? null : holdingsBlock}</>)}
          {golden ? col(1, holdingsBlock) : null}
          {col(1, guardrailsBlock)}
        </>,
      )}
      <Footer screen="Home" />
    </>
  );

  return (
    <View style={styles.fill}>
      <Animated.ScrollView ref={scrollRef} onScroll={onScroll} scrollEventThrottle={16} showsVerticalScrollIndicator={false}>
        <View
          ref={contentRef}
          collapsable={false}
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
            measureAnchors();
          }}
        >
          <PaperGrid width={size.width} height={size.height} />
          <OrreryBackground
            width={size.width}
            height={size.height}
            display={display}
            guardrailsY={guardrails?.y ?? null}
            scrollY={scrollY}
            still={still}
            planets={planets}
            grid={false}
          />
          {/* The same element at every width, so crossing a breakpoint keeps what's inside. */}
          <Container
            column={!phone}
            style={
              phone
                ? { paddingTop: insets.top + 8, paddingBottom: layout.bottomPad, paddingHorizontal: layout.gutter }
                : { paddingTop: headerHeight + 24, paddingBottom: layout.bottomPad }
            }
          >
            {body}
          </Container>
        </View>
      </Animated.ScrollView>
      {phone ? null : <PageHeader title="Home" mode={mode} onModeChange={onModeChange} />}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: 'row' },
  col: { minWidth: 0 },
});
