import type { AccountMode } from '@osprey/shared';
import { useEffect, useMemo, useState } from 'react';
import { Animated, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppBar } from '../components/AppBar';
import { BalanceDisplay } from '../components/BalanceDisplay';
import { Footer } from '../components/Footer';
import { GuardrailsCard } from '../components/GuardrailsCard';
import { HOLDING_SHARES, HoldingsCard, holdingsMeta } from '../components/HoldingsCard';
import { OrreryBackground, type Box, type Planet } from '../components/OrreryBackground';
import { RangeKeys } from '../components/RangeKeys';
import { SignalCard, signalMeta, type SignalState } from '../components/SignalCard';
import { StrategiesCard, strategiesMeta } from '../components/StrategiesCard';
import { TAB_BAR_HEIGHT, TabBar } from '../components/TabBar';
import { Led, Meta, Section, SECTION_HEAD } from '../components/ui';
import { NATIVE_DRIVER, useReducedMotion } from '../hooks/motion';
import { SIGNAL_CARD, type RangeKey } from '../mock';
import { coinColor, color } from '../theme';

// Each coin's orbit and starting angle. A planet's area matches the coin's share,
// so BTC at 50% has radius 10.
const ORBIT_OF = {
  BTC: { orbit: 1, startDeg: 183 },
  ETH: { orbit: 2, startDeg: 181 },
  USDC: { orbit: 3, startDeg: 140 },
} as const;

const PLANETS: Planet[] = HOLDING_SHARES.map((h) => ({
  ...ORBIT_OF[h.coin],
  radius: 10 * Math.sqrt(h.share / 0.5),
  tint: coinColor[h.coin],
}));

function toBox(e: LayoutChangeEvent): Box {
  const { x, y, width, height } = e.nativeEvent.layout;
  return { x, y, width, height };
}

export function HomeScreen() {
  const insets = useSafeAreaInsets();
  const still = useReducedMotion();
  const [scrollY] = useState(() => new Animated.Value(0));
  const onScroll = useMemo(
    () => Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: NATIVE_DRIVER }),
    [scrollY],
  );

  const [mode, setMode] = useState<AccountMode>('live');
  const [range, setRange] = useState<RangeKey>('1D');
  const [paused, setPaused] = useState(false);
  const [decision, setDecision] = useState<SignalState>('waiting');
  const [secondsLeft, setSecondsLeft] = useState(SIGNAL_CARD.windowSecs);
  const signal: SignalState = decision === 'waiting' && secondsLeft === 0 ? 'expired' : decision;
  const waiting = signal === 'waiting';

  // The approval window counts down while the signal waits, and stops while trading is paused.
  useEffect(() => {
    if (!waiting || paused) return;
    const id = setInterval(() => setSecondsLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(id);
  }, [waiting, paused]);

  const resetSignal = () => {
    setDecision('waiting');
    setSecondsLeft(SIGNAL_CARD.windowSecs);
  };

  // Where things sit on the page, so the background can be drawn around them.
  const [width, setWidth] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  const [display, setDisplay] = useState<Box | null>(null);
  const [guardrailsY, setGuardrailsY] = useState<number | null>(null);

  return (
    <View style={styles.root} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <Animated.ScrollView onScroll={onScroll} scrollEventThrottle={16} showsVerticalScrollIndicator={false}>
        <View onLayout={(e) => setContentHeight(e.nativeEvent.layout.height)}>
          <OrreryBackground
            width={width}
            height={contentHeight}
            display={display}
            guardrailsY={guardrailsY}
            scrollY={scrollY}
            still={still}
            planets={PLANETS}
          />
          <View style={[styles.content, { paddingTop: insets.top + 8, paddingBottom: TAB_BAR_HEIGHT + insets.bottom }]}>
            <AppBar mode={mode} onModeChange={setMode} unread={waiting} />
            <BalanceDisplay mode={mode} range={range} still={still} onLayout={(e) => setDisplay(toBox(e))} />
            <RangeKeys value={range} onChange={setRange} />

            <Section n="02" title="Signal" meta={<Meta led={<Led on={waiting && !paused} blink still={still} />}>{signalMeta(signal, paused)}</Meta>}>
              <SignalCard
                state={signal}
                secondsLeft={secondsLeft}
                paused={paused}
                onApprove={() => setDecision('approved')}
                onSkip={() => setDecision('skipped')}
                onReset={resetSignal}
              />
            </Section>

            <Section n="03" title="Strategies" meta={<Meta>{strategiesMeta(paused)}</Meta>}>
              <StrategiesCard paused={paused} />
            </Section>

            <Section n="04" title="Holdings" meta={<Meta>{holdingsMeta}</Meta>}>
              <HoldingsCard />
            </Section>

            <Section
              n="05"
              title="Guardrails"
              meta={<Meta>{paused ? 'Paused' : 'Armed'}</Meta>}
              onLayout={(e) => setGuardrailsY(e.nativeEvent.layout.y + SECTION_HEAD)}
            >
              <GuardrailsCard paused={paused} onTogglePause={() => setPaused((p) => !p)} />
            </Section>

            <Footer />
          </View>
        </View>
      </Animated.ScrollView>
      <TabBar bottomInset={insets.bottom} />
    </View>
  );
}

const styles = StyleSheet.create({
  // On a wide web screen the app keeps phone width, centred.
  root: { flex: 1, width: '100%', maxWidth: 480, alignSelf: 'center', backgroundColor: color.paper, overflow: 'hidden' },
  content: { paddingHorizontal: 16 },
});
