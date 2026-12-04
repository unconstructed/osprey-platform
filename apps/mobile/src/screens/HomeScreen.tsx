import type { AccountMode, Coin, Holding, TradeCoin } from '@osprey/shared';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Animated, StyleSheet, View, type ViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppBar, PageHeader, useHeaderHeight } from '../components/AppBar';
import { BalanceDisplay, displayTextHeight, type BalanceNote } from '../components/BalanceDisplay';
import { Footer } from '../components/Footer';
import { GuardrailsCard } from '../components/GuardrailsCard';
import { HoldingsCard, holdingsMeta, withShares, type HoldingsState } from '../components/HoldingsCard';
import { OrreryBackground, type Box, type Planet } from '../components/OrreryBackground';
import { PaperGrid } from '../components/PaperGrid';
import { RangeKeys } from '../components/RangeKeys';
import { Container, PillRoom, refreshControl } from '../components/ScreenFrame';
import { SetupCard } from '../components/SetupCard';
import { SignalCard, signalMeta } from '../components/SignalCard';
import { StrategiesCard, strategiesMeta } from '../components/StrategiesCard';
import { useToast } from '../components/Toast';
import { useSlowLogin, WalletPrompt } from '../components/WalletPrompt';
import { Led, Meta, Section, SECTION_HEAD } from '../components/ui';
import { useLayout } from '../hooks/layout';
import { NATIVE_DRIVER, useReducedMotion } from '../hooks/motion';
import { usePriceHealth } from '../hooks/prices';
import { usePullToRefresh } from '../hooks/refresh';
import { useValueHistory } from '../hooks/useValueHistory';
import { useWalletBalances } from '../hooks/useWalletBalances';
import { change24hPct } from '../lib/coinbase';
import { formatUsd } from '../lib/format';
import { sinceBought, type Change } from '../lib/insights';
import { haptics } from '../lib/haptics';
import type { Layout } from '../lib/layout';
import { accountValue, holdingsOf, type Amounts, type Fill } from '../lib/paper';
import { boughtSummary, signalWhy } from '../lib/signal';
import { SIGNAL, SIGNAL_CARD } from '../mock';
import { useDemo } from '../state/demo';
import { pricesOf, usePrices } from '../state/prices';
import { useSession, useSignalCountdown } from '../state/session';
import { coinTints, color, size } from '../theme';
import { useWallet } from '../wallet/WalletProvider';
import type { Wallet } from '../wallet/types';

// The three biggest holdings ride the outer orbits. A planet's area matches the
// coin's share, so a coin at 50% has radius 10; none is smaller than 3, so a small
// holding can still be seen.
const ORBITS = [
  { orbit: 1, startDeg: 183 },
  { orbit: 2, startDeg: 181 },
  { orbit: 3, startDeg: 140 },
];

function planetsFor(holdings: Holding[], tints: Partial<Record<Coin, string>>): Planet[] {
  return withShares(holdings)
    .slice(0, ORBITS.length)
    .map((h, i) => ({ ...ORBITS[i], coin: h.coin, radius: Math.max(3, 10 * Math.sqrt(h.share / 0.5)), tint: tints[h.coin] ?? color.ink2 }));
}

const NO_FILLS: Fill[] = [];
const YEAR = 365 * 86_400;
/** Content this wide or more is laid out in columns. */
const COLUMNS_AT = 600;
/**
 * From here the balance column takes the golden share and the lower cards sit three
 * across. Below about 960 those three columns are too narrow for a strategy's name.
 */
const GOLDEN_AT = 960;
/** Between the bar and the first content: the balance on narrow phones, the label rows when there are columns. */
const TOP_GAP = 16;

/**
 * Home's outline at this layout, which the boot skeleton draws too: columns or not, the
 * golden split, where the content starts, and the balance display's chart and height.
 */
export function homeShape(layout: Layout) {
  const cols = layout.contentWidth >= COLUMNS_AT;
  // The chart: shorter on short phones, taller on desktop. The text above it is 136 (144 from tablet up).
  const chartHeight = layout.kind === 'desktop' ? 120 : layout.short ? 64 : 84;
  return {
    cols,
    golden: layout.contentWidth >= GOLDEN_AT,
    topGap: TOP_GAP,
    /** The balance display's top margin: below the bar on phones, below its column's label row when wide. */
    displayTop: cols ? SECTION_HEAD : TOP_GAP,
    /**
     * Above the first row of columns: the gap under the app bar on a wide phone. From
     * tablet up the padding under the fixed header already leaves it.
     */
    rowTop: cols && layout.kind === 'phone' ? TOP_GAP : 0,
    chartHeight,
    displayHeight: displayTextHeight(layout.cardPad) + chartHeight,
  };
}
/** Holdings rows narrower than this put each coin's symbol under its name. */
const COMPACT_HOLDINGS_BELOW = 340;

/** Held coins that have no price yet: they get a row (a skeleton, then a dash), never silence. */
function unpriced(qty: Amounts, prices: Partial<Record<TradeCoin, number>>): TradeCoin[] {
  return (Object.entries(qty) as [TradeCoin, number][]).filter(([c, n]) => n > 0 && prices[c] === undefined).map(([c]) => c);
}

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
  const { cols, golden, displayTop, rowTop, chartHeight } = homeShape(layout);
  // The signal card's width, known before layout, so its first frame is already right.
  const signalWidth = cols ? (layout.contentWidth - layout.cardGap) / (golden ? 2.618 : 2) : layout.contentWidth;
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
  const pending = useMemo(
    () => (live ? unpriced(liveQty, priceMap) : account ? unpriced(account.qty, priceMap) : []),
    [live, liveQty, account, priceMap],
  );

  // What the balance says when it has no number or no chart: never "loading" for ever.
  // A slow login says so at the same moment the login card below offers a way forward.
  const slowLogin = useSlowLogin(wallet) && live;
  let status: string | undefined;
  let note: BalanceNote | null = null;
  if (balanceUsd === null) {
    if (live && wallet.status !== 'in' && wallet.status !== 'loading') status = walletStatus(wallet);
    else if (live && slowLogin) status = 'Login is slow';
    else if (live && wallet.status === 'in' && walletRead.failed && !balances)
      note = { text: "Balance didn't load", onRetry: walletRead.refresh, busy: walletRead.refreshing };
    // Every price failed, or only a held coin's did: either way the total can't be worked out.
    else if (prices.offline || prices.browserOffline || (!prices.loading && pending.length > 0))
      note = { text: "Prices didn't load", onRetry: prices.retry, busy: prices.fetching };
  } else if (!period && history.failed) {
    note = { text: "Chart didn't load.", onRetry: history.retry };
  }
  // A Demo with no trades yet hasn't changed: say what it is instead.
  const zeroText = !live && account && account.fills.length === 0 ? `Ready · ${formatUsd(account.startUsd, 0)} of pretend money` : 'No change yet';
  const tints = useMemo(() => coinTints([...holdings.map((h) => h.coin), ...pending]), [holdings, pending]);
  const planets = useMemo(() => planetsFor(holdings, tints), [holdings, tints]);

  // Holdings: hidden in Live until logged in; skeletons until there's something to show.
  let holdingsState: HoldingsState | null;
  if (live) {
    if (wallet.status !== 'in') holdingsState = null;
    else if (!balances) holdingsState = walletRead.failed ? 'failed' : 'loading';
    else holdingsState = holdings.length === 0 && pending.length === 0 ? 'empty' : 'ready';
  } else holdingsState = account ? 'ready' : 'loading';
  // Held coins still waiting for their first price are loading. After that they're late:
  // the card says so and hides the mix, so Cash never reads 100% beside a coin.
  if (holdingsState === 'ready' && pending.length > 0 && prices.loading) holdingsState = 'loading';
  // In Demo, each coin's change since it was bought.
  const changes = useMemo(() => {
    const out: Partial<Record<Coin, Change | null>> = {};
    if (live || !account) return out;
    for (const [coin, qty] of Object.entries(account.qty) as [TradeCoin, number][]) {
      const price = priceMap[coin];
      if (price !== undefined) out[coin] = sinceBought(account.fills, coin, qty, price);
    }
    return out;
  }, [live, account, priceMap]);

  // Pull to refresh: prices, the wallet in Live, and a chart that didn't load.
  const refresh = usePullToRefresh(() => {
    prices.retry();
    if (live && wallet.status === 'in') walletRead.refresh();
    if (history.failed) history.retry();
  }, prices.fetching || walletRead.refreshing);

  // Approve fills at the live price, so it waits for one: not late, not offline (as the order sheet does).
  const priced = usePriceHealth() === 'live' && quotes[SIGNAL.coin] !== undefined;

  /** Why the signal's fixed amount can't be met from this Demo account, or null if it can. */
  function shortfall(): string | null {
    if (!account) return null;
    const need = formatUsd(SIGNAL_CARD.amountUsd, 0);
    if (SIGNAL.direction === 'buy') {
      return account.cash < SIGNAL_CARD.amountUsd ? `You have ${formatUsd(account.cash)} in cash. This signal needs ${need}.` : null;
    }
    const price = priceMap[SIGNAL.coin];
    if (price === undefined) return null;
    const held = (account.qty[SIGNAL.coin] ?? 0) * price;
    return held < SIGNAL_CARD.amountUsd ? `You have ${formatUsd(held)} of ${SIGNAL.coin}. This signal sells ${need}.` : null;
  }

  // A toast's Try again runs the newest approve, so it sees prices that came in after it showed.
  const approveRef = useRef<() => void>(() => undefined);

  // A failed approval says why. Nothing changed, so no celebration.
  function approve() {
    const result = trade({ coin: SIGNAL.coin, side: SIGNAL.direction, usd: SIGNAL_CARD.amountUsd });
    if (result.ok) {
      decide('approved', result.fill);
      return;
    }
    haptics.warn();
    // Too little money: the amount is fixed, so trying again can't help. Say what it needs.
    const short = shortfall();
    if (short) {
      toast.show({ text: short, tone: 'error' });
      return;
    }
    // Prices late or the account still opening: trying again can work.
    toast.show({ text: result.reason, tone: 'error', action: { label: 'Try again', onPress: () => approveRef.current() } });
  }
  useEffect(() => {
    approveRef.current = approve;
  });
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
  const [page, setPage] = useState({ width: 0, height: 0 });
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
  const laidOut = page.height > 0;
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
      <View ref={displayRef} onLayout={measureAnchors} style={{ marginTop: displayTop }}>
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
  // Wide screens: at the top of the right column, level with the balance, where an action belongs.
  const prompt = live ? (
    <WalletPrompt wallet={wallet} style={cols ? { marginTop: SECTION_HEAD, marginBottom: layout.cardGap } : { marginTop: 32 }} />
  ) : null;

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
            onResume={togglePaused}
            cardWidth={signalWidth}
          />
        </Section>
      </View>
      <View ref={setupRef} collapsable={false}>
        <SetupCard variant="compact" style={{ marginTop: setupGap }} />
      </View>
    </>
  );

  // Wide desktops: the lower cards sit three across in a row of their own, each filling
  // its column so the row ends in one line. Not while the login card makes the right
  // column tall (Live, logged out): then, as on tablets, each column runs to the end,
  // so neither leaves a hole under a short top.
  const threeAcross = golden && !(live && wallet.status !== 'in');
  const stretch = threeAcross ? styles.stretch : null;
  const grow = threeAcross ? styles.grow : null;
  const strategies = (
    <Section n="03" title="Strategies" flush={threeAcross} style={stretch} meta={<Meta>{strategiesMeta(paused)}</Meta>}>
      <StrategiesCard paused={paused} compact={threeAcross} style={grow} />
    </Section>
  );
  const holdingsBlock = holdingsState ? (
    <Section
      n="04"
      title="Holdings"
      flush={threeAcross}
      style={stretch}
      meta={<Meta>{holdingsMeta(holdings, pending, holdingsState === 'loading')}</Meta>}
    >
      <HoldingsCard
        state={holdingsState}
        holdings={holdings}
        pending={pending}
        tints={tints}
        demo={!live}
        changes={changes}
        compact={threeAcross || layout.contentWidth < COMPACT_HOLDINGS_BELOW}
        onRetry={walletRead.refresh}
        retrying={walletRead.refreshing}
        onRetryPrices={prices.retry}
        fetchingPrices={prices.fetching}
        onGetTestMoney={() => navigate('account')}
        style={grow}
      />
    </Section>
  ) : null;
  // The moon rides this card, so it's measured again whenever the card moves.
  const guardrailsBlock = (
    <Section
      n="05"
      title="Guardrails"
      flush={threeAcross}
      style={stretch}
      onLayout={measureAnchors}
      meta={<Meta>{paused ? 'Paused' : 'Armed'}</Meta>}
    >
      <View ref={guardrailsRef} onLayout={measureAnchors} collapsable={false} style={grow}>
        {/* Live has its own orange button (Log in, or Get test money), so Resume stays ink there. */}
        <GuardrailsCard paused={paused} onTogglePause={togglePaused} primary={!live} compact={threeAcross} style={grow} />
      </View>
    </Section>
  );

  // Explicit columns, not wrapping: the balance takes 1 (or the golden 1.618) to the signal's 1.
  // Each wrapper measures the anchors again when it moves, so the sun and moon follow.
  const col = (flex: number, children: ReactNode) => (
    <View style={[styles.col, { flex }]} onLayout={measureAnchors}>
      {children}
    </View>
  );
  const row = (style: object | null, children: ReactNode) => (
    <View style={[styles.row, { columnGap: layout.cardGap }, style]} onLayout={measureAnchors}>
      {children}
    </View>
  );

  const body = cols ? (
    <>
      {phone ? <AppBar mode={mode} onModeChange={onModeChange} /> : null}
      <PillRoom gap={TOP_GAP} />
      {row(
        // Each column as tall as what's in it, so a card that grows or goes away resizes its
        // column (the web only reports a resize, never a move) and the moon follows.
        { alignItems: 'flex-start', marginTop: rowTop },
        <>
          {col(golden ? 1.618 : 1, <>{balanceBlock}{threeAcross ? null : <>{strategies}{holdingsBlock}</>}</>)}
          {col(1, <>{prompt}{signalBlock}{threeAcross ? null : guardrailsBlock}</>)}
        </>,
      )}
      {threeAcross
        ? row(
            // One grid: its rows sit a card gap apart, like its columns.
            { marginTop: layout.cardGap, alignItems: 'stretch' },
            <>
              {col(1, strategies)}
              {holdingsBlock ? col(1, holdingsBlock) : null}
              {col(1, guardrailsBlock)}
            </>,
          )
        : null}
      <Footer screen="Home" />
    </>
  ) : (
    <>
      {phone ? <AppBar mode={mode} onModeChange={onModeChange} /> : null}
      <PillRoom gap={TOP_GAP} />
      {balanceBlock}
      {prompt}
      {signalBlock}
      {strategies}
      {holdingsBlock}
      {guardrailsBlock}
      <Footer screen="Home" />
    </>
  );

  return (
    <View style={styles.fill}>
      <PaperGrid width={page.width} scrollY={scrollY} />
      {/* First in the tree, though drawn on top: focus and screen readers meet the title first. */}
      {phone ? null : <PageHeader title="Home" mode={mode} onModeChange={onModeChange} />}
      {/* The content is at least the window's height, so the background reaches the bottom. */}
      <Animated.ScrollView
        ref={scrollRef}
        onScroll={onScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.grow}
        refreshControl={refreshControl(refresh, insets.top + 8)}
      >
        <View
          ref={contentRef}
          collapsable={false}
          style={styles.grow}
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            setPage((p) => (p.width === width && p.height === height ? p : { width, height }));
            measureAnchors();
          }}
        >
          <OrreryBackground
            width={page.width}
            height={page.height}
            display={display}
            guardrails={guardrails}
            scrollY={scrollY}
            still={still}
            planets={planets}
            // Wide: the sky ends halfway across the gap after the balance column, clear of the signal.
            skyWidth={cols && display ? display.x + display.width + layout.cardGap / 2 : null}
            planetsTop={phone ? insets.top + 8 + size.appBar : 0}
          />
          {/* The same element at every width, so crossing a breakpoint keeps what's inside. */}
          <Container
            column={!phone}
            style={
              phone
                ? { paddingTop: insets.top + 8, paddingBottom: layout.bottomPad, paddingHorizontal: layout.gutter }
                : // 16, not 24: the grid starts with a label row, and the whole dashboard fits a 1280 x 800 screen.
                  { paddingTop: headerHeight + TOP_GAP, paddingBottom: layout.bottomPad }
            }
          >
            {body}
          </Container>
        </View>
      </Animated.ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: 'row' },
  col: { minWidth: 0 },
  stretch: { flex: 1 },
  grow: { flexGrow: 1 },
});
