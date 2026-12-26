import type { RiskLevel, RiskLevelId, Strategy } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { invalidate, useApi, useWaitingRebalances } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { Icon } from '../../components/Icon';
import { useOpenOnSide } from '../../components/AppBar';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Appear, Button, Card, Choice, Empty, ErrorBox, Led, Loaded, Row, ScrollRow, Section, Tap } from '../../components/ui';
import { useLayout } from '../../hooks/layout';
import { usePriceHealth } from '../../hooks/prices';
import { usePullToRefresh } from '../../hooks/refresh';
import { placeFor } from '../../lib/places';
import { useNav } from '../../nav/nav';
import { useBookCoins, useSession, useTradeCoins } from '../../state/session';
import { color, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { defaultSettings, LEVEL_NAMES, LEVEL_ORDER, mixPreview } from './logic';
import { LevelTag, MixBar, RecordStrip, shared } from './parts';
import { Running, useRunning } from './Running';
import { StrategyCardsSkeleton } from './skeletons';
import { StockStrategiesPanel } from './StockStrategiesPanel';

type Filter = 'all' | RiskLevelId;

/**
 * What you run in every account, then for crypto the strategy cards (with a level filter), your own mix and your rules. The
 * stocks side shows StockStrategiesPanel instead: your stock level from the quiz and the stock mixes.
 */
export function StrategiesScreen() {
  const { side, paper, cryptoBook } = useSession();
  const stocks = side === 'stocks';
  const tradable = useTradeCoins();
  const there = useBookCoins();
  const nav = useNav();
  const openOnSide = useOpenOnSide();
  const running = useRunning();
  const waiting = useWaitingRebalances().data?.length ?? 0;
  const levels = useApi(stocks ? null : 'riskLevels', api.getRiskLevels);
  const strategies = useApi(stocks ? null : 'strategies', api.getStrategies);
  const rules = useApi(stocks ? null : 'rules', api.getRules);
  const [filter, setFilter] = useState<Filter>('all');

  // Pull to refresh (phones): everything on the side shown asks again. The Stocks side's own reads (shared by key).
  const stockQueries = [
    useApi(stocks ? 'stockProfile' : null, api.getStockProfile),
    useApi(stocks ? 'stockLevels' : null, api.getStockLevels),
  ];
  const queries = [levels, strategies, rules];
  const refresh = usePullToRefresh(
    () => {
      running.refresh();
      if (stocks) void invalidate('stockProfile', 'stockLevels', 'stockMixes', 'stockRebalances');
      else for (const q of queries) void q.refresh();
    },
    running.refreshing || (stocks ? stockQueries : queries).some((q) => q.refreshing),
  );
  // Osprey unreachable, or several lists failed: one message with one Try again (the shell's pill, or the banner
  // below) and each section a quiet "Not loaded." instead of its own box.
  const offline = usePriceHealth() === 'offline';
  const failed = queries.filter((q) => q.error && q.data === undefined);
  const quiet = offline || failed.length > 1;

  // On Stocks your level comes first until something runs.
  const showRunning = !stocks || running.items.length > 0 || running.failed.length > 0;
  /** Opens a strategy in the account shown, or in your other one when only that one trades its coins. */
  const openStrategy = (s: Strategy) => {
    const at = paper ? cryptoBook : placeFor(s.coins, cryptoBook, there);
    if (paper || !at) nav.push({ name: 'strategy', slug: s.slug });
    else void openOnSide({ name: 'strategy', slug: s.slug }, 'crypto', at);
  };

  return (
    <ScreenFrame title="Strategies" refresh={refresh}>
      {stocks ? (
        <>
          {showRunning ? <Running n="01" list={running} waiting={waiting} quiet={offline} /> : null}
          <StockStrategiesPanel from={showRunning ? 2 : 1} />
        </>
      ) : (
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
      <Running n="01" list={running} quiet={quiet} />

      <Section n="02" title="Strategies" hint={<Hint id="strategies" />}>
        <ScrollRow style={styles.chips}>
          <Choice<Filter> options={['all', ...LEVEL_ORDER]} value={filter} onChange={setFilter} format={(f) => (f === 'all' ? 'All levels' : LEVEL_NAMES[f])} />
        </ScrollRow>
        <Button label="What the levels mean" variant="ghost" onPress={() => nav.push({ name: 'level' })} style={styles.filter} />
        <Loaded q={strategies} label="Loading strategies" skeleton={<StrategyCardsSkeleton />} quiet={quiet}>
          {(list) => {
            // Only strategies whose coins all trade in one of your accounts can run.
            const runs = (s: Strategy) => s.coins.every((c) => tradable.includes(c)) || (!paper && placeFor(s.coins, cryptoBook, there) !== null);
            const shown = list.filter((s) => !s.own && (filter === 'all' || s.level === filter) && runs(s));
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
                    <StrategyCard strategy={s} level={levels.data?.find((l) => l.id === s.level)} onOpen={() => openStrategy(s)} />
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
      )}
    </ScreenFrame>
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
  banner: { marginBottom: 16 },
  chips: { marginBottom: 8 },
  filter: { marginBottom: 16 },
  clip: { overflow: 'hidden' },
  summary: { marginTop: 4, fontSize: 14, lineHeight: 20 },
});
