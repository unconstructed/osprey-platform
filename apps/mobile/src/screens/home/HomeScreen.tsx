import type { Coin, Holding } from '@osprey/shared';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View, type LayoutChangeEvent, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import * as api from '../../api/client';
import { useAccount, useApi, usePendingApprovals, useStockAccount, useWaitingRebalances } from '../../api/hooks';
import { AppBar, RealBar } from '../../components/AppBar';
import { BalanceDisplay } from '../../components/BalanceDisplay';
import { Footer } from '../../components/Footer';
import { GuardrailsCard } from '../../components/GuardrailsCard';
import { Hint } from '../../components/Hint';
import { HoldingsCard, holdingsMeta, withShares } from '../../components/HoldingsCard';
import { OrreryBackground, type Box, type Planet } from '../../components/OrreryBackground';
import { PermissionWarning } from '../../components/PermissionWarning';
import { RangeKeys } from '../../components/RangeKeys';
import { PillRoom, refreshControl } from '../../components/ScreenFrame';
import { runnableOf, StrategiesCard, strategiesMeta } from '../../components/StrategiesCard';
import { TAB_BAR_HEIGHT } from '../../components/TabBar';
import { Button, Empty, ErrorBox, Led, Loaded, Meta, NotLoaded, Section, SECTION_HEAD, Segmented } from '../../components/ui';
import { NATIVE_DRIVER, useReducedMotion } from '../../hooks/motion';
import { usePriceHealth } from '../../hooks/prices';
import { usePullToRefresh } from '../../hooks/refresh';
import { useScrollToTop } from '../../hooks/scrollTop';
import { RANGES, useValueHistory, type RangeKey } from '../../hooks/useValueHistory';
import { formatUsd } from '../../lib/format';
import { anyNeedsPermission } from '../../lib/runState';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { coinTints, color, text } from '../../theme';
import { StockHoldingsCard } from '../trade/StocksPanel';
import { combinedTotal, MARKETS, stocksAreOff, type Market } from '../trade/stocks';
import { useStocksPlace } from '../trade/stocksPlace';
import { AutomationsCard, automationsMeta } from './AutomationsCard';
import { BalanceSplit } from './BalanceSplit';
import { allCards, homeCards, leadId } from './approvalCards';
import { GetStartedCard, SetUpDone, startMeta } from './GetStartedCard';
import { HoldingsSkeleton, ApprovalSkeleton, RowsSkeleton } from './skeletons';
import { cashByPool, cryptoAndCash, justSetUp, poolsOf, setUpState, startSteps, type SetUpState } from './summary';
import { useApprovalActions } from './useApprovalActions';
import { useRebalanceActions } from './useRebalanceActions';
import { WaitingCards } from './WaitingCards';

// Home: what the pretend account is worth, approvals waiting, what runs on its own, holdings and guardrails. The
// balance is one total of crypto Demo and the stock paper account, split on tap; holdings switch between the two.
// With real money on (the owner only) the stock account is real money: never added to the total (combinedTotal), it
// shows on its own line in the split, under REAL MONEY.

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
  const { me, mode, refreshMe } = useSession();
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
  const real = mode === 'real';
  // The pretend bank is Demo's; the real book's money comes and goes on Base.
  const bank = useApi(real ? null : 'bank', api.getBank);
  const history = useValueHistory(range, account.data, real ? [] : (bank.data?.transfers ?? (bank.error ? [] : undefined)));
  const approvals = usePendingApprovals();
  const actions = useApprovalActions(approvals.data, me.accountId);
  // Stock mixes' rebalances wait here too, with the crypto approvals (none while stocks are off).
  // The owner's stocks show under the mode their money is in (real or paper); everyone else's here, as before.
  const stocksHere = useStocksPlace().place === 'here';
  const waitingRebalances = useWaitingRebalances();
  const rebalances = stocksHere ? waitingRebalances : { ...waitingRebalances, data: [] };
  const stockActions = useRebalanceActions(rebalances.data, me.accountId);
  const permission = useApi('permission', api.getPermission);
  const subs = useApi('subscriptions', api.getSubscriptions);
  const strategies = useApi('strategies', api.getStrategies);
  const rules = useApi('rules', api.getRules);
  const recurring = useApi('recurring', api.getRecurring);
  const paused = me.pause.paused;
  const stockAccount = useStockAccount();
  const stocksOff = stocksAreOff(stockAccount.error) || !stocksHere;
  const [holdingsOf, setHoldingsOf] = useState<Market>('crypto');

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
  // Stocks that didn't load (not switched off) leave the total at crypto only, and the split says so.
  const stocksFailed = !stocksOff && !!stockAccount.error && !stockAccount.data;
  const shownTotal = combinedTotal(total, stockAccount.data, stocksOff || stocksFailed);
  const status = account.error && !account.data
    ? "Couldn't load"
    : account.data && total === null
      ? 'Live prices are offline'
      : history.error
        ? "The chart didn't load"
        : undefined;

  const waiting = (approvals.data?.length ?? 0) + (rebalances.data?.length ?? 0);
  const setUp = setUpState({ subscriptions: subs.data, rules: rules.data, recurring: recurring.data });
  const fresh = setUp === 'fresh';
  // Something set up while Home watched: a short "You're set up" (set while rendering, as React suggests for state
  // that follows other state). A reload in between (login, Demo reset) never counts.
  const [lastSetUp, setLastSetUp] = useState<SetUpState | null>(null);
  const [celebrate, setCelebrate] = useState(false);
  if (setUp !== lastSetUp) {
    setLastSetUp(setUp);
    setCelebrate(justSetUp(lastSetUp, setUp) || (celebrate && setUp === 'set'));
  }
  const endCelebration = useCallback(() => setCelebrate(false), []);
  const own = [rules, recurring];
  const ownError = own.find((q) => q.error && q.data === undefined)?.error;
  // When Osprey can't be reached, or several sections failed, one message says so with one Try again (the shell's
  // pill, or the banner under the range keys) and each section shows a quiet "Not loaded." instead of its own box.
  const offline = usePriceHealth() === 'offline';
  const failed = [account, approvals, subs, ...own].filter((q) => q.error && q.data === undefined);
  const historyFailed = !!history.error;
  const quiet = offline || failed.length + (historyFailed ? 1 : 0) > 1;
  const retryAll = () => {
    failed.forEach((q) => void q.refresh());
    if (historyFailed) void history.refresh();
  };

  // Pull to refresh (phones): everything on the page asks again.
  const queries = [account, bank, approvals, rebalances, permission, subs, strategies, rules, recurring, stockAccount];
  const refresh = usePullToRefresh(
    () => {
      for (const q of queries) void q.refresh();
      void history.refresh();
      void refreshMe();
    },
    queries.some((q) => q.refreshing) || history.refreshing,
  );
  // The first card still waiting gets the orange Approve; the others are ink.
  const cards = useMemo(() => allCards(actions.cards, stockActions.cards), [actions.cards, stockActions.cards]);
  const shownApprovals = homeCards(cards, HOME_APPROVALS);
  const lead = leadId(shownApprovals);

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
    <Section key="start" n={n2(num.start ?? 0)} title="Get started" meta={<Meta>{startMeta(startSteps(total, me.limits.dailyLossLimitPct))}</Meta>}>
      <GetStartedCard valueUsd={total} dailyLossLimitPct={me.limits.dailyLossLimitPct} />
    </Section>
  );

  const approvalsSection = (
    <Section
      key="approvals"
      n={n2(num.approvals)}
      title="Approvals" hint={<Hint id="approvals" />}
      meta={
        approvals.data ? (
          <Meta led={<Led on={waiting > 0 && !paused} tint={color.ink} blink still={still} />}>{paused && waiting > 0 ? 'On hold' : `${waiting} waiting`}</Meta>
        ) : undefined
      }
    >
      <Loaded q={approvals} label="Loading approvals" skeleton={<ApprovalSkeleton />} quiet={quiet}>
        {() =>
          cards.length === 0 ? (
            <Empty title="Nothing to approve" body="Anything set to Approve each trade asks here first, for your yes or no." />
          ) : (
            <View style={styles.stack}>
              <WaitingCards cards={shownApprovals} approvals={actions} rebalances={stockActions} paused={paused} lead={lead} />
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
      title="Strategies" hint={<Hint id="myStrategies" />}
      meta={subs.data ? <Meta>{strategiesMeta(subs.data, paused, strategies.data, permission.data)}</Meta> : undefined}
    >
      <Loaded q={subs} label="Loading strategies" skeleton={<RowsSkeleton label="Loading strategies" rows={1} rowHeight={80} />} quiet={quiet}>
        {(list) =>
          list.length === 0 ? (
            <Empty
              title="No strategies yet"
              body={real ? 'Follow a strategy with part of your money on Base.' : 'Follow a strategy with part of your pretend money.'}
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
      title="Rules and recurring buys" hint={<Hint id="myRules" />}
      meta={rules.data && recurring.data ? <Meta>{automationsMeta(rules.data, recurring.data)}</Meta> : undefined}
    >
      {rules.data && recurring.data ? (
        <AutomationsCard rules={rules.data} recurring={recurring.data} paused={paused} permission={permission.data} />
      ) : ownError ? (
        quiet ? (
          <NotLoaded />
        ) : (
          <ErrorBox error={ownError} onRetry={() => own.forEach((q) => void q.refresh())} retrying={own.some((q) => q.refreshing)} />
        )
      ) : (
        <RowsSkeleton label="Loading rules and recurring buys" rows={2} />
      )}
    </Section>
  );

  return (
    <View style={styles.fill} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <Animated.ScrollView
        ref={scrollRef}
        onScroll={onScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        refreshControl={refreshControl(refresh, insets.top + 8)}
      >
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
            <RealBar />
            <PillRoom gap={40} />
            <BalanceDisplay
              mode={mode}
              balanceUsd={shownTotal}
              period={history.period}
              status={status}
              still={still}
              onLayout={(e) => setDisplay(toBox(e))}
            />
            {stocksOff || real ? null : (
              <BalanceSplit
                cryptoUsd={total}
                stocks={stockAccount.data}
                stocksError={stocksFailed ? `Stocks didn't load, so the total is crypto only. ${stockAccount.error?.message ?? ''}` : undefined}
              />
            )}
            <RangeKeys options={RANGES} value={range} onChange={setRange} />
            {quiet ? (
              offline ? null : (
                <View style={styles.gap16}>
                  <ErrorBox
                    error={(failed[0]?.error ?? history.error)?.message ?? "Some of Home didn't load."}
                    onRetry={retryAll}
                    retrying={failed.some((q) => q.refreshing) || history.refreshing}
                  />
                </View>
              )
            ) : history.error ? (
              <View style={styles.gap16}>
                <ErrorBox error={history.error} onRetry={() => void history.refresh()} retrying={history.refreshing} />
              </View>
            ) : null}
            {account.data && account.data.pendingCashOutUsd > 0 ? (
              <Text style={[text.fine, styles.gap8]}>{`${formatUsd(account.data.pendingCashOutUsd)} on its way to your pretend bank.`}</Text>
            ) : null}

            {!fresh && celebrate ? <SetUpDone onDone={endCelebration} /> : null}
            {fresh ? [getStarted, approvalsSection] : [approvalsSection, strategiesSection, ownSection]}

            <Section n={n2(num.holdings)} title="Holdings" hint={<Hint id="holdings" />} meta={account.data ? <Meta>{holdingsMeta(holdings)}</Meta> : undefined}>
              {stocksOff ? null : (
                <Segmented options={MARKETS} value={holdingsOf} onChange={setHoldingsOf} accessibilityLabel="Crypto or stocks holdings" style={styles.switch} />
              )}
              {holdingsOf === 'stocks' && !stocksOff ? (
                <StockHoldingsCard />
              ) : (
              <Loaded q={account} label="Loading holdings" skeleton={<HoldingsSkeleton />} quiet={quiet}>
                {(a) => (
                  <HoldingsCard
                    holdings={a.holdings}
                    tints={tints}
                    cash={cashByPool(a, strategies.data)}
                    totals={cryptoAndCash(a)}
                    pools={pools}
                    onOpenPool={(id) => push({ name: 'subscription', id })}
                  />
                )}
              </Loaded>
              )}
            </Section>

            <Section
              n={n2(num.guardrails)}
              title="Guardrails" hint={<Hint id="guardrails" />}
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
  switch: { marginBottom: 8 },
});
