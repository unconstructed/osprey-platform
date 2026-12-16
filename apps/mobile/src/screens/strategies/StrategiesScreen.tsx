import type { RiskLevel, RiskLevelId, Strategy, Subscription } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { invalidate, useApi, useRun } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { Icon } from '../../components/Icon';
import { ModeBar } from '../../components/ModeBar';
import { PermissionWarning } from '../../components/PermissionWarning';
import { runnableOf, strategiesMeta, subscriptionStatus } from '../../components/StrategiesCard';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Appear, Button, Card, Choice, Empty, ErrorBox, Led, Loaded, Meta, Row, ScrollRow, Section, Segmented, Tap } from '../../components/ui';
import { useLayout } from '../../hooks/layout';
import { usePriceHealth } from '../../hooks/prices';
import { usePullToRefresh } from '../../hooks/refresh';
import { formatSignedUsd, formatUsd, readsAsLoss } from '../../lib/format';
import { anyNeedsPermission, runState } from '../../lib/runState';
import { useNav } from '../../nav/nav';
import { useRealTradeCoins } from '../../state/coins';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { MARKETS, type Market } from '../trade/stocks';
import { defaultSettings, LEVEL_NAMES, LEVEL_ORDER, mixPreview } from './logic';
import { LevelTag, MixBar, RecordStrip, shared } from './parts';
import { StrategyCardsSkeleton } from './skeletons';
import { StocksElsewhere, useStocksPlace } from '../trade/stocksPlace';
import { StockStrategiesPanel } from './StockStrategiesPanel';

type Filter = 'all' | RiskLevelId;

const MODE_SHORT: Record<Subscription['mode'], string> = { auto: 'Auto-trade', approve: 'Approve each' };

/**
 * Your running strategies, the strategy cards (with a level filter), your own mix and your rules. A Crypto / Stocks
 * switch on top shows stocks instead (StockStrategiesPanel): your stock level from the quiz and the stock mixes.
 */
export function StrategiesScreen() {
  const { me, refreshMe, mode } = useSession();
  const real = mode === 'real';
  const realCoins = useRealTradeCoins(real);
  const nav = useNav();
  const levels = useApi('riskLevels', api.getRiskLevels);
  const strategies = useApi('strategies', api.getStrategies);
  const subs = useApi('subscriptions', api.getSubscriptions);
  const rules = useApi('rules', api.getRules);
  const permission = useApi('permission', api.getPermission);
  const paused = me.pause.paused;
  const { run } = useRun();
  const [filter, setFilter] = useState<Filter>('all');
  const [market, setMarket] = useState<Market>('crypto');
  const stocks = useStocksPlace();
  const nameOf = (slug: string) => strategies.data?.find((s) => s.slug === slug)?.name ?? slug;

  // Pull to refresh (phones): everything on the side shown asks again. The Stocks side's own reads (shared by key).
  const stockQueries = [
    useApi(market === 'stocks' ? 'stockProfile' : null, api.getStockProfile),
    useApi(market === 'stocks' ? 'stockLevels' : null, api.getStockLevels),
    useApi(market === 'stocks' ? 'stockSubscriptions' : null, api.getStockSubscriptions),
    useApi(market === 'stocks' ? 'stockRules' : null, api.getStockRules),
  ];
  const queries = [levels, strategies, subs, rules, permission];
  const refresh = usePullToRefresh(
    () => {
      if (market === 'stocks') {
        void invalidate('stockProfile', 'stockLevels', 'stocks', 'stockMixes', 'stockSubscriptions', 'stockRules', 'stockRebalances');
        return;
      }
      for (const q of queries) void q.refresh();
      void refreshMe();
    },
    (market === 'stocks' ? stockQueries : queries).some((q) => q.refreshing),
  );
  // Osprey unreachable, or several lists failed: one message with one Try again (the shell's pill, or the banner
  // below) and each section a quiet "Not loaded." instead of its own box.
  const offline = usePriceHealth() === 'offline';
  const failed = queries.filter((q) => q.error && q.data === undefined);
  const quiet = offline || failed.length > 1;

  return (
    <ScreenFrame title="Strategies" refresh={refresh}>
      <Segmented options={MARKETS} value={market} onChange={setMarket} accessibilityLabel="Crypto or stocks" style={styles.switch} />
      {market === 'stocks' ? stocks.place === 'here' ? <StockStrategiesPanel /> : <StocksElsewhere place={stocks.place} failed={stocks.failed} /> : null}
      {market === 'crypto' ? (
      <>
      {quiet && !offline ? (
        <View style={styles.banner}>
          <ErrorBox
            error={failed[0]?.error ?? "Some of Strategies didn't load."}
            onRetry={() => failed.forEach((q) => void q.refresh())}
            retrying={failed.some((q) => q.refreshing)}
          />
        </View>
      ) : null}
      <Section
        n="01"
        title="Running"
        meta={
          subs.data?.length ? (
            <Meta led={<Led on={!paused} tint={paused ? color.loss : color.accent} />}>
              {strategiesMeta(subs.data, paused, strategies.data, permission.data)}
            </Meta>
          ) : undefined
        }
      >
        <Loaded q={subs} label="Loading your strategies" skeleton={<RowsSkeleton label="Loading your strategies" rows={1} rowHeight={64} />} quiet={quiet}>
          {(list) =>
            list.length === 0 ? (
              <Card padded>
                <Text style={text.name}>Nothing running yet</Text>
                <Text style={[text.body, shared.gap4]}>
                  {real
                    ? 'Pick a strategy below to run it with real money. You choose how much and how it trades.'
                    : 'Pick a strategy below to try it with pretend money. You choose how much and how it trades.'}
                </Text>
              </Card>
            ) : (
              <Card style={styles.clip}>
                {list.map((s, i) => (
                  <SubscriptionRow
                    key={s.id}
                    sub={s}
                    name={nameOf(s.strategy)}
                    first={i === 0}
                    status={subscriptionStatus(s, paused, strategies.data, permission.data)}
                    live={runState(runnableOf(s, strategies.data), paused, permission.data)}
                    onPress={() => nav.push({ name: 'subscription', id: s.id })}
                    onMode={(mode) => run(() => api.updateSubscription(s.id, { mode }), { invalidates: ['subscriptions', 'activity'] })}
                  />
                ))}
              </Card>
            )
          }
        </Loaded>
        {subs.data &&
        anyNeedsPermission(
          subs.data.map((s) => runnableOf(s, strategies.data)),
          paused,
          permission.data,
        ) ? (
          <PermissionWarning />
        ) : null}
      </Section>

      <Section n="02" title="Strategies" hint={<Hint id="strategies" />}>
        <ScrollRow style={styles.chips}>
          <Choice<Filter> options={['all', ...LEVEL_ORDER]} value={filter} onChange={setFilter} format={(f) => (f === 'all' ? 'All levels' : LEVEL_NAMES[f])} />
        </ScrollRow>
        <Button label="What the levels mean" variant="ghost" onPress={() => nav.push({ name: 'level' })} style={styles.filter} />
        <Loaded q={strategies} label="Loading strategies" skeleton={<StrategyCardsSkeleton />} quiet={quiet}>
          {(list) => {
            // Real money: only strategies whose coins are all real coins can run on it.
            const shown = list.filter((s) => !s.own && (filter === 'all' || s.level === filter) && (!real || s.coins.every((c) => realCoins.includes(c))));
            if (!shown.length) {
              return filter === 'all' ? (
                <Empty title="No strategies yet" body="Strategies show up here once the lab offers them." />
              ) : (
                <Empty
                  title={`No ${LEVEL_NAMES[filter]} strategies yet`}
                  body="Other levels have some. Your own mix below works at any level."
                  action={{
                    label: 'Show all levels',
                    onPress: () => setFilter('all'),
                    variant: 'ghost',
                  }}
                />
              );
            }
            return (
              <View style={shared.stack}>
                {shown.map((s, i) => (
                  <Appear key={s.slug} index={i}>
                    <StrategyCard strategy={s} level={levels.data?.find((l) => l.id === s.level)} onOpen={() => nav.push({ name: 'strategy', slug: s.slug })} />
                  </Appear>
                ))}
              </View>
            );
          }}
        </Loaded>
      </Section>

      <Section n="03" title="Your own mix" hint={<Hint id="ownMix" />}>
        <Card style={styles.clip}>
          <Row
            first
            label="Build your own mix"
            detail="Any coins and cash in the shares you pick, kept there as prices move. Its risk level comes from your mix."
            onPress={() => nav.push({ name: 'strategy', slug: 'own-mix' })}
          />
        </Card>
      </Section>

      <Section n="04" title="Rules" hint={<Hint id="rules" />}>
        <Loaded q={rules} label="Loading your rules" skeleton={<RowsSkeleton label="Loading your rules" rows={1} />} quiet={quiet}>
          {(list) => {
            const on = list.filter((r) => r.status === 'active').length;
            return (
              <Card style={styles.clip}>
                <Row
                  first
                  label="Your rules"
                  detail={
                    list.length ? `${list.length} ${list.length === 1 ? 'rule' : 'rules'}, ${on} on` : 'Buy the dip or buy after a fast drop, with a stop-loss'
                  }
                  onPress={() => nav.push({ name: 'rules' })}
                />
              </Card>
            );
          }}
        </Loaded>
      </Section>
      </>
      ) : null}
    </ScreenFrame>
  );
}

/** One running strategy: a light (orange while it trades), its name and status, its value and change. */
function SubscriptionRow({
  sub,
  name,
  first,
  status,
  live,
  onPress,
  onMode,
}: {
  sub: Subscription;
  name: string;
  first: boolean;
  status: string;
  live: ReturnType<typeof runState>;
  onPress: () => void;
  onMode: (mode: Subscription['mode']) => Promise<unknown>;
}) {
  const value = sub.sleeve.valueUsd;
  const change = value !== null ? formatSignedUsd(value - sub.allocationUsd) : null;
  return (
    <View style={!first && styles.rule}>
      <Tap
        onPress={onPress}
        feedback="highlight"
        insetRing
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${status}, ${MODE_SHORT[sub.mode]}${value !== null ? `, ${formatUsd(value)}, ${change} on ${formatUsd(sub.allocationUsd)}` : ''}`}
        style={styles.subRow}
      >
        <View style={styles.subLed}>
          <Led on={live === 'running' || live === 'needsPermission'} tint={live === 'running' ? color.accent : color.mustard} />
        </View>
        <View style={shared.grow}>
          <Text style={text.name} numberOfLines={1}>
            {name}
          </Text>
          <Text style={[text.fine, shared.gap4]} numberOfLines={2}>{status}</Text>
        </View>
        <View style={styles.subRight}>
          <Text style={text.number}>{formatUsd(value ?? sub.allocationUsd)}</Text>
          <Text style={[text.readout, shared.gap4, change !== null && readsAsLoss(change) && shared.loss]}>{change ?? 'put in'}</Text>
        </View>
        <Icon name="chevron" color={color.ink2} size={20} />
      </Tap>
      <ModeBar mode={sub.mode} name={name} onChange={onMode} />
    </View>
  );
}

/**
 * A short card, kept to what helps you choose: its level, what it does, the model account's record on a readout
 * strip, and a bar of what it holds on our recommended settings. Its risks are on its own page.
 */
function StrategyCard({ strategy: s, level, onOpen }: { strategy: Strategy; level?: RiskLevel; onOpen: () => void }) {
  const { cardPad } = useLayout();
  return (
    <Card style={styles.clip}>
      <Tap
        onPress={onOpen}
        feedback="highlight"
        insetRing
        accessibilityRole="button"
        accessibilityLabel={`${s.name}. ${LEVEL_NAMES[s.level]} level${s.halted ? ', on hold' : ''}. ${s.summary} Open`}
        style={{ padding: cardPad }}
      >
        <View style={shared.between}>
          <View style={[shared.head, shared.grow]}>
            <LevelTag level={s.level} />
            {s.halted ? (
              <View style={shared.head}>
                <Led on tint={color.loss} still />
                <Text style={[text.label, shared.ink]}>On hold</Text>
              </View>
            ) : null}
          </View>
          <Icon name="chevron" color={color.ink2} />
        </View>
        <Text style={[text.heading, shared.gap12]}>{s.name}</Text>
        <Text style={[text.body, styles.summary]} numberOfLines={2}>
          {s.summary}
        </Text>
        <RecordStrip ma={s.modelAccount} style={shared.gap16} />
        <MixBar preview={mixPreview(s, defaultSettings(s), level)} style={shared.gap16} />
      </Tap>
    </Card>
  );
}

const styles = StyleSheet.create({
  switch: { marginBottom: 8 },
  banner: { marginBottom: 16 },
  chips: { marginBottom: 8 },
  filter: { marginBottom: 16 },
  clip: { overflow: 'hidden' },
  summary: { marginTop: 4, fontSize: 14, lineHeight: 20 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  subRow: { minHeight: 64, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  subLed: { width: 8, alignItems: 'center' },
  subRight: { alignItems: 'flex-end' },
});
