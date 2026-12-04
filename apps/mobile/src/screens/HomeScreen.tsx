import type { AccountMode, Coin, Holding } from '@osprey/shared';
import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import { Animated, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppBar, PageHeader, useHeaderHeight } from '../components/AppBar';
import { BalanceDisplay } from '../components/BalanceDisplay';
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
import { WalletPrompt } from '../components/WalletPrompt';
import { Led, Meta, Section, SECTION_HEAD } from '../components/ui';
import { useLayout } from '../hooks/layout';
import { NATIVE_DRIVER, useReducedMotion } from '../hooks/motion';
import { useValueHistory } from '../hooks/useValueHistory';
import { useWalletBalances } from '../hooks/useWalletBalances';
import { accountValue, holdingsOf, type Amounts, type Fill } from '../lib/paper';
import { SIGNAL, SIGNAL_CARD } from '../mock';
import { useDemo } from '../state/demo';
import { pricesOf, usePrices } from '../state/prices';
import { useSession, useSignalCountdown } from '../state/session';
import { coinTints, color, size } from '../theme';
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
const LIVE_LATER = 'Live trades come later. Switch to Demo to try it with pretend money.';
const YEAR = 365 * 86_400;

function walletStatus(wallet: Wallet): string {
  if (wallet.status === 'out') return 'Logged out';
  if (wallet.status === 'creating') return 'Making your wallet';
  if (wallet.status === 'unavailable') return 'Phone login comes later';
  return 'Loading';
}

function toBox(e: LayoutChangeEvent): Box {
  const { x, y, width, height } = e.nativeEvent.layout;
  return { x, y, width, height };
}

/** The signal card with its countdown, so only the card redraws each second, not the whole screen. */
function TimedSignalCard(props: Omit<ComponentProps<typeof SignalCard>, 'secondsLeft'>) {
  const secondsLeft = useSignalCountdown();
  return <SignalCard {...props} secondsLeft={secondsLeft} />;
}

export function HomeScreen({ mode, onModeChange }: { mode: AccountMode; onModeChange: (mode: AccountMode) => void }) {
  const layout = useLayout();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const still = useReducedMotion();
  // Tablet and desktop: a fixed header with Live/Demo and the bell, the content in the 1280 column.
  const wide = layout.kind !== 'phone';
  const [scrollY] = useState(() => new Animated.Value(0));
  const onScroll = useMemo(
    () => Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: NATIVE_DRIVER }),
    [scrollY],
  );

  // The signal, the pause and the chart range live in the session, so the bell, the
  // Notifications sheet and Getting started always agree with this screen.
  const { scrollRef, focus, clearFocus, range, setRange, paused, togglePaused, signal, decide, resetSignal } = useSession();
  const live = mode === 'live';

  // Demo: pretend money at live prices.
  const { account, trade } = useDemo();
  const { quotes } = usePrices();
  const prices = useMemo(() => pricesOf(quotes), [quotes]);
  const demoValue = account ? accountValue(account.cash, account.qty, prices) : null;
  const demoHoldings = useMemo(() => (account ? holdingsOf(account.cash, account.qty, prices) : []), [account, prices]);
  const demoStart = useMemo(() => ({ cash: account?.startUsd ?? 0, qty: {} }), [account?.startUsd]);
  const demoPeriod = useValueHistory({
    start: demoStart,
    fills: account?.fills ?? NO_FILLS,
    startedAt: account ? Date.parse(account.startedAt) / 1000 : 0,
    range,
    liveValue: demoValue,
  });

  // Live: the user's own wallet on Base Sepolia, its test coins valued at real prices.
  const wallet = useWallet();
  const { balances } = useWalletBalances(wallet.status === 'in' ? wallet.address : null);
  const liveQty = useMemo<Amounts>(() => (balances && balances.eth > 0 ? { ETH: balances.eth } : {}), [balances]);
  const liveCash = balances?.usdc ?? 0;
  const liveValue = balances ? accountValue(liveCash, liveQty, prices) : null;
  const liveHoldings = useMemo(() => (balances ? holdingsOf(liveCash, liveQty, prices) : []), [balances, liveCash, liveQty, prices]);
  const liveStart = useMemo(() => ({ cash: liveCash, qty: liveQty }), [liveCash, liveQty]);
  // The wallet's own history isn't read yet: "ALL" shows today's coins over the past year.
  const [yearAgo] = useState(() => Math.floor(Date.now() / 1000) - YEAR);
  const livePeriod = useValueHistory({ start: liveStart, fills: NO_FILLS, startedAt: yearAgo, range, liveValue });

  const balanceUsd = live ? liveValue : demoValue;
  const period = live ? (balances ? livePeriod : null) : demoPeriod;
  const holdings = live ? liveHoldings : demoHoldings;
  const status = live && !balances ? walletStatus(wallet) : undefined;
  const tints = useMemo(() => coinTints(holdings.map((h) => h.coin)), [holdings]);
  const planets = useMemo(() => planetsFor(holdings, tints), [holdings, tints]);

  // Why the last Approve did nothing (prices offline, not enough cash). This screen's own.
  const [note, setNote] = useState<string | null>(null);
  const waiting = signal.state === 'waiting';

  const approve = () => {
    const result = trade({ coin: SIGNAL.coin, side: SIGNAL.direction, usd: SIGNAL_CARD.amountUsd });
    if (result.ok) {
      setNote(null);
      decide('approved', result.fill);
    } else setNote(result.reason);
  };
  const skip = () => {
    setNote(null);
    decide('skipped');
  };
  const showAgain = () => {
    setNote(null);
    resetSignal();
  };

  // Where things sit on the page, so the background can be drawn around them.
  const [width, setWidth] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  const [display, setDisplay] = useState<Box | null>(null);
  const [guardrailsY, setGuardrailsY] = useState<number | null>(null);
  const [signalY, setSignalY] = useState<number | null>(null);
  const [setupY, setSetupY] = useState<number | null>(null);

  // Wide screens centre the column, and the display measures itself inside it.
  const offsetX = wide ? (width - Math.min(width, size.container)) / 2 : 0;
  const displayBox = useMemo(() => (display ? { ...display, x: display.x + offsetX } : null), [display, offsetX]);

  // Opened from the bell or Getting started: bring the signal (or the card) into view, once.
  const top = wide ? headerHeight + 16 : insets.top + 16;
  useEffect(() => {
    if (focus === null || signalY === null) return;
    const y = focus === 'setup' && setupY !== null ? setupY + layout.sectionGap : signalY;
    scrollRef.current?.scrollTo({ y: Math.max(0, y - top), animated: !still });
    clearFocus();
  }, [focus, signalY, setupY, top, still, scrollRef, clearFocus, layout.sectionGap]);

  const body = (
    <>
      {wide ? null : <AppBar mode={mode} onModeChange={onModeChange} />}
      <BalanceDisplay mode={mode} balanceUsd={balanceUsd} period={period} status={status} still={still} onLayout={(e) => setDisplay(toBox(e))} />
      <RangeKeys value={range} onChange={setRange} />
      {/* Stays mounted in Live through the login, so a login that finishes here gets its "Wallet ready". */}
      {live ? <WalletPrompt wallet={wallet} style={styles.prompt} /> : null}

      <Section
        n="02"
        title="Signal"
        meta={<Meta led={<Led on={waiting && !paused} blink still={still} />}>{signalMeta(signal.state, paused)}</Meta>}
        onLayout={(e) => setSignalY(e.nativeEvent.layout.y)}
      >
        <TimedSignalCard
          state={signal.state}
          paused={paused}
          fill={signal.fill}
          note={live ? LIVE_LATER : note}
          blocked={live}
          onApprove={approve}
          onSkip={skip}
          onReset={showAgain}
        />
      </Section>

      <View onLayout={(e) => setSetupY(e.nativeEvent.layout.y)}>
        <SetupCard variant="compact" style={{ marginTop: layout.sectionGap }} />
      </View>

      <Section n="03" title="Strategies" meta={<Meta>{strategiesMeta(paused)}</Meta>}>
        <StrategiesCard paused={paused} />
      </Section>

      <Section n="04" title="Holdings" meta={<Meta>{holdingsMeta(holdings)}</Meta>}>
        <HoldingsCard holdings={holdings} tints={tints} />
      </Section>

      <Section
        n="05"
        title="Guardrails"
        meta={<Meta>{paused ? 'Paused' : 'Armed'}</Meta>}
        onLayout={(e) => setGuardrailsY(e.nativeEvent.layout.y + SECTION_HEAD)}
      >
        <GuardrailsCard paused={paused} onTogglePause={togglePaused} />
      </Section>

      <Footer screen="Home" />
    </>
  );

  return (
    <View style={styles.fill} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <Animated.ScrollView ref={scrollRef} onScroll={onScroll} scrollEventThrottle={16} showsVerticalScrollIndicator={false}>
        <View onLayout={(e) => setContentHeight(e.nativeEvent.layout.height)}>
          {wide ? <PaperGrid width={width} height={contentHeight} /> : null}
          <OrreryBackground
            width={width}
            height={contentHeight}
            display={displayBox}
            guardrailsY={guardrailsY}
            scrollY={scrollY}
            still={still}
            planets={planets}
            grid={!wide}
          />
          {/* The same element at every width, so crossing a breakpoint keeps what's inside. */}
          <Container
            column={wide}
            style={
              wide
                ? { paddingTop: headerHeight + 24, paddingBottom: layout.bottomPad }
                : { paddingTop: insets.top + 8, paddingBottom: layout.bottomPad, paddingHorizontal: layout.gutter }
            }
          >
            {body}
          </Container>
        </View>
      </Animated.ScrollView>
      {wide ? <PageHeader title="Home" mode={mode} onModeChange={onModeChange} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  prompt: { marginTop: 32 },
});
