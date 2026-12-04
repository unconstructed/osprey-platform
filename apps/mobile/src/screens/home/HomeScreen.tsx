import type { Coin, Holding } from '@osprey/shared';
import { useMemo, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View, type LayoutChangeEvent, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import * as api from '../../api/client';
import { useAccount, useApi, usePendingApprovals } from '../../api/hooks';
import { AppBar } from '../../components/AppBar';
import { BalanceDisplay } from '../../components/BalanceDisplay';
import { Footer } from '../../components/Footer';
import { GuardrailsCard } from '../../components/GuardrailsCard';
import { HoldingsCard, holdingsMeta, withShares } from '../../components/HoldingsCard';
import { OrreryBackground, type Box, type Planet } from '../../components/OrreryBackground';
import { PermissionWarning } from '../../components/PermissionWarning';
import { RangeKeys } from '../../components/RangeKeys';
import { PillRoom } from '../../components/ScreenFrame';
import { SignalCard } from '../../components/SignalCard';
import { runnableOf, StrategiesCard, strategiesMeta } from '../../components/StrategiesCard';
import { TAB_BAR_HEIGHT } from '../../components/TabBar';
import { Button, Card, Empty, ErrorBox, Led, Loaded, Loading, Meta, Section, SECTION_HEAD } from '../../components/ui';
import { NATIVE_DRIVER, useReducedMotion } from '../../hooks/motion';
import { useScrollToTop } from '../../hooks/scrollTop';
import { useValueHistory, type RangeKey } from '../../hooks/useValueHistory';
import { formatUsd } from '../../lib/format';
import { anyNeedsPermission } from '../../lib/runState';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { coinTints, color, text } from '../../theme';
import { AutomationsCard, automationsMeta } from './AutomationsCard';
import { homeCards } from './approvalCards';
import { nothingSetUp, poolsOf } from './summary';
import { useApprovalActions } from './useApprovalActions';

// Home: what the pretend account is worth, approvals waiting, what runs on its own, holdings and guardrails.

// The three biggest holdings ride the outer orbits. A planet's area matches the coin's share, so a coin at 50% has
// radius 10.
const ORBITS = [
  { orbit: 1, startDeg: 183 },
  { orbit: 2, startDeg: 181 },
  { orbit: 3, startDeg: 140 },
];
/** Approvals shown on Home; the rest are one tap away. */
const HOME_APPROVALS = 3;

function planetsFor(holdings: Holding[], tints: Partial<Record<Coin, string>>): Planet[] {
  return withShares(holdings)
    .slice(0, ORBITS.length)
    .map((h, i) => ({ ...ORBITS[i], radius: 10 * Math.sqrt(h.share / 0.5), tint: tints[h.coin] ?? color.ink2 }));
}

function toBox(e: LayoutChangeEvent): Box {
  const { x, y, width, height } = e.nativeEvent.layout;
  return { x, y, width, height };
}

const n2 = (n: number) => String(n).padStart(2, '0');

export function HomeScreen() {
  const insets = useSafeAreaInsets();
  const still = useReducedMotion();
  const { me, mode } = useSession();
  const { push } = useNav();
  const [scrollY] = useState(() => new Animated.Value(0));
  const scrollRef = useRef<ScrollViewInstance>(null);
  useScrollToTop('home', scrollRef);
  const onScroll = useMemo(
    () => Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: NATIVE_DRIVER }),
    [scrollY],
  );

  const [range, setRange] = useState<RangeKey>('1D');
  const account = useAccount();
  // Transfers: cash added or taken out isn't a gain or a loss on the week and month ranges.
  const bank = useApi('bank', api.getBank);
  const history = useValueHistory(range, account.data, bank.data?.transfers ?? (bank.error ? [] : undefined));
  const approvals = usePendingApprovals();
  const actions = useApprovalActions(approvals.data, me.accountId);
  const permission = useApi('permission', api.getPermission);
  const subs = useApi('subscriptions', api.getSubscriptions);
  const strategies = useApi('strategies', api.getStrategies);
  const rules = useApi('rules', api.getRules);
  const recurring = useApi('recurring', api.getRecurring);
  const paused = me.pause.paused;

  const holdings = useMemo(() => account.data?.holdings ?? [], [account.data]);
  const tints = useMemo(() => coinTints(holdings.map((h) => h.coin)), [holdings]);
  const planets = useMemo(() => planetsFor(holdings, tints), [holdings, tints]);
  const pools = useMemo(() => (account.data ? poolsOf(account.data, strategies.data) : []), [account.data, strategies.data]);
  // Each strategy's value as the holdings below show it (GET /account), so the two always match.
  const sleeveValues = useMemo(
    () => (account.data ? Object.fromEntries(account.data.sleeves.map((s) => [s.subscriptionId, s.valueUsd])) : undefined),
    [account.data],
  );

  const total = account.data?.totalValueUsd ?? null;
  const status = account.error && !account.data
    ? "Couldn't load"
    : account.data && total === null
      ? 'Live prices are offline'
      : history.error
        ? "The chart didn't load"
        : undefined;

  const waiting = approvals.data?.length ?? 0;
  const fresh = nothingSetUp({ subscriptions: subs.data, rules: rules.data, recurring: recurring.data });
  const own = [rules, recurring];
  const ownError = own.find((q) => q.error && q.data === undefined)?.error;

  // Where things sit on the page, so the background can be drawn around them.
  const [width, setWidth] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  const [display, setDisplay] = useState<Box | null>(null);
  const [guardrailsY, setGuardrailsY] = useState<number | null>(null);

  // Section numbers: 01 is the balance.
  const num = fresh
    ? { start: 2, approvals: 3, holdings: 4, guardrails: 5 }
    : { approvals: 2, strategies: 3, own: 4, holdings: 5, guardrails: 6 };

  const getStarted = (
    <Section key="start" n={n2(num.start ?? 0)} title="Get started" meta={<Meta>Nothing set up yet</Meta>}>
      <Card padded>
        <Text style={text.heading}>Put your pretend money to work</Text>
        <Text style={[text.body, styles.gap8]}>
          Pick a strategy to follow, set up your own mix of BTC, ETH and cash, or add a simple rule. You choose whether
          each one trades on its own or asks you first.
        </Text>
        <Button label="Pick a strategy" variant="primary" onPress={() => push({ name: 'strategies' })} style={styles.gap16} />
        <Button label="Set up your own mix" onPress={() => push({ name: 'strategy', slug: 'own-mix' })} style={styles.gap8} />
        <Button label="Add a rule" onPress={() => push({ name: 'rules' })} style={styles.gap8} />
      </Card>
    </Section>
  );

  const approvalsSection = (
    <Section
      key="approvals"
      n={n2(num.approvals)}
      title="Approvals"
      meta={<Meta led={<Led on={waiting > 0 && !paused} blink still={still} />}>{paused && waiting > 0 ? 'On hold' : `${waiting} waiting`}</Meta>}
    >
      <Loaded q={approvals} label="Loading approvals">
        {() =>
          actions.cards.length === 0 ? (
            <Empty
              title="Nothing to approve"
              body="When a strategy, rule or the mix set to Approve each trade suggests a trade, it waits here for your yes or no."
            />
          ) : (
            <View style={styles.stack}>
              {homeCards(actions.cards, HOME_APPROVALS).map((c) => (
                <SignalCard
                  key={c.approval.id}
                  approval={c.approval}
                  outcome={c.outcome}
                  paused={paused}
                  busy={!!actions.busy[c.approval.id]}
                  note={actions.notes[c.approval.id]}
                  onApprove={() => void actions.approve(c.approval)}
                  onSkip={() => void actions.skip(c.approval)}
                  onDismiss={() => actions.dismiss(c.approval.id)}
                />
              ))}
              {waiting > HOME_APPROVALS ? (
                <Button label={`See all ${waiting} waiting`} onPress={() => push({ name: 'approvals' })} />
              ) : null}
            </View>
          )
        }
      </Loaded>
    </Section>
  );

  const strategiesSection = (
    <Section
      key="strategies"
      n={n2(num.strategies ?? 0)}
      title="Strategies"
      meta={subs.data ? <Meta>{strategiesMeta(subs.data, paused, strategies.data, permission.data)}</Meta> : undefined}
    >
      <Loaded q={subs} label="Loading strategies">
        {(list) =>
          list.length === 0 ? (
            <Empty
              title="No strategies yet"
              body="Follow a placeholder strategy with part of your pretend money."
              action={{ label: 'Pick a strategy', onPress: () => push({ name: 'strategies' }) }}
            />
          ) : (
            <>
              <StrategiesCard
                subscriptions={list}
                strategies={strategies.data}
                paused={paused}
                permission={permission.data}
                values={sleeveValues}
                onOpen={(id) => push({ name: 'subscription', id })}
              />
              {anyNeedsPermission(
                list.map((s) => runnableOf(s, strategies.data)),
                paused,
                permission.data,
              ) ? (
                <PermissionWarning />
              ) : null}
            </>
          )
        }
      </Loaded>
    </Section>
  );

  const ownSection = (
    <Section
      key="own"
      n={n2(num.own ?? 0)}
      title="Rules and recurring buys"
      meta={rules.data && recurring.data ? <Meta>{automationsMeta(rules.data, recurring.data)}</Meta> : undefined}
    >
      {rules.data && recurring.data ? (
        <AutomationsCard rules={rules.data} recurring={recurring.data} paused={paused} permission={permission.data} />
      ) : ownError ? (
        <ErrorBox error={ownError} onRetry={() => own.forEach((q) => void q.refresh())} retrying={own.some((q) => q.refreshing)} />
      ) : (
        <Loading label="Loading rules and recurring buys" />
      )}
    </Section>
  );

  return (
    <View style={styles.fill} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <Animated.ScrollView ref={scrollRef} onScroll={onScroll} scrollEventThrottle={16} showsVerticalScrollIndicator={false}>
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
            <AppBar />
            <PillRoom gap={40} />
            <BalanceDisplay
              mode={mode}
              balanceUsd={total}
              period={history.period}
              status={status}
              still={still}
              onLayout={(e) => setDisplay(toBox(e))}
            />
            <RangeKeys value={range} onChange={setRange} />
            {account.error && !account.data ? (
              <View style={styles.gap16}>
                <ErrorBox error={account.error} onRetry={() => void account.refresh()} retrying={account.refreshing} />
              </View>
            ) : history.error ? (
              <View style={styles.gap16}>
                <ErrorBox error={history.error} onRetry={() => void history.refresh()} retrying={history.refreshing} />
              </View>
            ) : null}
            {account.data && account.data.pendingCashOutUsd > 0 ? (
              <Text style={[text.fine, styles.gap8]}>{`${formatUsd(account.data.pendingCashOutUsd)} on its way to your pretend bank.`}</Text>
            ) : null}

            {fresh ? [getStarted, approvalsSection] : [approvalsSection, strategiesSection, ownSection]}

            <Section n={n2(num.holdings)} title="Holdings" meta={<Meta>{holdingsMeta(holdings)}</Meta>}>
              <Loaded q={account} label="Loading holdings">
                {(a) => <HoldingsCard holdings={a.holdings} tints={tints} pools={pools} onOpenPool={(id) => push({ name: 'subscription', id })} />}
              </Loaded>
            </Section>

            <Section
              n={n2(num.guardrails)}
              title="Guardrails"
              meta={<Meta led={<Led on={!paused} tint={paused ? color.loss : color.accent} />}>{paused ? 'Paused' : 'Armed'}</Meta>}
              onLayout={(e) => setGuardrailsY(e.nativeEvent.layout.y + SECTION_HEAD)}
            >
              <GuardrailsCard me={me} account={account.data} />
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
  content: { paddingHorizontal: 16 },
  stack: { gap: 16 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
});
