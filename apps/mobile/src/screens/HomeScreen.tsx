import type { AccountMode, Coin, Holding } from '@osprey/shared';
import { useEffect, useMemo, useState } from 'react';
import { Animated, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppBar } from '../components/AppBar';
import { BalanceDisplay } from '../components/BalanceDisplay';
import { Footer } from '../components/Footer';
import { GuardrailsCard } from '../components/GuardrailsCard';
import { HoldingsCard, holdingsMeta, withShares } from '../components/HoldingsCard';
import { OrreryBackground, type Box, type Planet } from '../components/OrreryBackground';
import { RangeKeys } from '../components/RangeKeys';
import { SignalCard, signalMeta, type SignalState } from '../components/SignalCard';
import { StrategiesCard, strategiesMeta } from '../components/StrategiesCard';
import { TAB_BAR_HEIGHT } from '../components/TabBar';
import { WalletPrompt } from '../components/WalletPrompt';
import { Led, Meta, Section, SECTION_HEAD } from '../components/ui';
import { NATIVE_DRIVER, useReducedMotion } from '../hooks/motion';
import { useValueHistory } from '../hooks/useValueHistory';
import { useWalletBalances } from '../hooks/useWalletBalances';
import { accountValue, holdingsOf, type Amounts, type Fill } from '../lib/paper';
import type { RangeKey } from '../lib/ranges';
import { SIGNAL, SIGNAL_CARD } from '../mock';
import { useDemo } from '../state/demo';
import { pricesOf, usePrices } from '../state/prices';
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

export function HomeScreen({ mode, onModeChange }: { mode: AccountMode; onModeChange: (mode: AccountMode) => void }) {
  const insets = useSafeAreaInsets();
  const still = useReducedMotion();
  const [scrollY] = useState(() => new Animated.Value(0));
  const onScroll = useMemo(
    () => Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: NATIVE_DRIVER }),
    [scrollY],
  );

  const [range, setRange] = useState<RangeKey>('1D');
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

  const [paused, setPaused] = useState(false);
  const [decision, setDecision] = useState<SignalState>('waiting');
  const [fill, setFill] = useState<Fill | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(SIGNAL_CARD.windowSecs);
  const signal: SignalState = decision === 'waiting' && secondsLeft === 0 ? 'expired' : decision;
  const waiting = signal === 'waiting';

  // The approval window counts down while the signal waits, and stops while trading is paused.
  useEffect(() => {
    if (!waiting || paused) return;
    const id = setInterval(() => setSecondsLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(id);
  }, [waiting, paused]);

  const approve = () => {
    const result = trade({ coin: SIGNAL.coin, side: SIGNAL.direction, usd: SIGNAL_CARD.amountUsd });
    if (result.ok) {
      setFill(result.fill);
      setNote(null);
      setDecision('approved');
    } else setNote(result.reason);
  };

  const resetSignal = () => {
    setDecision('waiting');
    setFill(null);
    setNote(null);
    setSecondsLeft(SIGNAL_CARD.windowSecs);
  };

  // Where things sit on the page, so the background can be drawn around them.
  const [width, setWidth] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  const [display, setDisplay] = useState<Box | null>(null);
  const [guardrailsY, setGuardrailsY] = useState<number | null>(null);

  return (
    <View style={styles.fill} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <Animated.ScrollView onScroll={onScroll} scrollEventThrottle={16} showsVerticalScrollIndicator={false}>
        <View onLayout={(e) => setContentHeight(e.nativeEvent.layout.height)}>
          <OrreryBackground
            width={width}
            height={contentHeight}
            display={display}
            guardrailsY={guardrailsY}
            scrollY={scrollY}
            still={still}
            planets={planets}
          />
          <View style={[styles.content, { paddingTop: insets.top + 8, paddingBottom: TAB_BAR_HEIGHT + insets.bottom }]}>
            <AppBar mode={mode} onModeChange={onModeChange} unread={waiting} />
            <BalanceDisplay mode={mode} balanceUsd={balanceUsd} period={period} status={status} still={still} onLayout={(e) => setDisplay(toBox(e))} />
            <RangeKeys value={range} onChange={setRange} />
            {live && wallet.status !== 'in' ? (
              <View style={styles.prompt}>
                <WalletPrompt wallet={wallet} />
              </View>
            ) : null}

            <Section n="02" title="Signal" meta={<Meta led={<Led on={waiting && !paused} blink still={still} />}>{signalMeta(signal, paused)}</Meta>}>
              <SignalCard
                state={signal}
                secondsLeft={secondsLeft}
                paused={paused}
                fill={fill}
                note={live ? LIVE_LATER : note}
                blocked={live}
                onApprove={approve}
                onSkip={() => setDecision('skipped')}
                onReset={resetSignal}
              />
            </Section>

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
              <GuardrailsCard paused={paused} onTogglePause={() => setPaused((p) => !p)} />
            </Section>

            <Footer screen="Home" />
          </View>
        </View>
      </Animated.ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  prompt: { marginTop: 32 },
  content: { paddingHorizontal: 16 },
});
