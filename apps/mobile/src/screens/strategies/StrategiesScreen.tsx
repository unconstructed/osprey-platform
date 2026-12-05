import type { RiskLevel, RiskLevelId, Strategy, Subscription } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi } from '../../api/hooks';
import { Icon } from '../../components/Icon';
import { PermissionWarning } from '../../components/PermissionWarning';
import { runnableOf, strategiesMeta, subscriptionStatus } from '../../components/StrategiesCard';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Appear, Button, Card, Choice, Empty, ErrorBox, Led, Loaded, Meta, NotLoaded, Row, ScrollRow, Section, Skeleton, Tap } from '../../components/ui';
import { useLayout } from '../../hooks/layout';
import { usePriceHealth } from '../../hooks/prices';
import { usePullToRefresh } from '../../hooks/refresh';
import { formatSignedUsd, formatUsd, readsAsLoss } from '../../lib/format';
import { anyNeedsPermission, runState } from '../../lib/runState';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { defaultSettings, isAboveLevel, LEVEL_NAMES, LEVEL_ORDER, levelListText, mixPreview } from './logic';
import { AboveLevelNote, LevelScale, LevelTag, MixBar, RecordStrip, shared } from './parts';
import { raiseText, useLevelPick } from './useLevelPick';
import { StrategyCardsSkeleton } from './skeletons';

type Filter = 'all' | RiskLevelId;

const MODE_SHORT: Record<Subscription['mode'], string> = { auto: 'Auto-trade', approve: 'Approve each' };

/** Your level, your running strategies, the strategy cards (with a level filter) and your rules. */
export function StrategiesScreen() {
  const { me, refreshMe } = useSession();
  const nav = useNav();
  const levels = useApi('riskLevels', api.getRiskLevels);
  const strategies = useApi('strategies', api.getStrategies);
  const subs = useApi('subscriptions', api.getSubscriptions);
  const rules = useApi('rules', api.getRules);
  const permission = useApi('permission', api.getPermission);
  const paused = me.pause.paused;
  const lp = useLevelPick();
  // The list follows the slider: it opens on your level, and shows the level the slider is on as you move it.
  // Tapping a level or All levels below still picks freely until the slider moves again.
  const [filter, setFilter] = useState<Filter>(lp.at);
  const [followed, setFollowed] = useState(lp.at);
  if (followed !== lp.at) {
    setFollowed(lp.at);
    setFilter(lp.at);
  }
  const myLevel = levels.data?.find((l) => l.id === lp.at);
  const nameOf = (slug: string) => strategies.data?.find((s) => s.slug === slug)?.name ?? slug;

  // Pull to refresh (phones): everything on the page asks again.
  const queries = [levels, strategies, subs, rules, permission];
  const refresh = usePullToRefresh(
    () => {
      for (const q of queries) void q.refresh();
      void refreshMe();
    },
    queries.some((q) => q.refreshing),
  );
  // Osprey unreachable, or several lists failed: one message with one Try again (the shell's pill, or the banner
  // below) and each section a quiet "Not loaded." instead of its own box.
  const offline = usePriceHealth() === 'offline';
  const failed = queries.filter((q) => q.error && q.data === undefined);
  const quiet = offline || failed.length > 1;

  return (
    <ScreenFrame title="Strategies" refresh={refresh}>
      {quiet && !offline ? (
        <View style={styles.banner}>
          <ErrorBox
            error={failed[0]?.error ?? "Some of Strategies didn't load."}
            onRetry={() => failed.forEach((q) => void q.refresh())}
            retrying={failed.some((q) => q.refreshing)}
          />
        </View>
      ) : null}
      <Section n="01" title="Your level" meta={lp.changed ? <Meta led={<Led on tint={color.mustard} still />}>Not confirmed yet</Meta> : undefined}>
        <Card padded>
          <View style={shared.between}>
            <Text style={text.title}>{LEVEL_NAMES[lp.at]}</Text>
            <Button label="Compare levels" variant="ghost" onPress={() => nav.push({ name: 'level' })} />
          </View>
          <View style={shared.gap16}>
            <LevelScale mine={lp.mine} picked={lp.at} onPick={lp.pick} />
          </View>
          {myLevel ? (
            <Text style={[text.body, shared.gap16]}>{myLevel.forWho}</Text>
          ) : levels.loading ? (
            <View accessibilityRole="progressbar" accessibilityLabel="Loading your level" aria-busy style={shared.gap16}>
              <Skeleton width="100%" height={16} />
              <Skeleton width="70%" height={16} style={shared.gap8} />
            </View>
          ) : levels.error ? (
            <View style={shared.gap16}>
              {quiet ? (
                <NotLoaded />
              ) : (
                <ErrorBox error={levels.error} onRetry={() => void levels.refresh()} retrying={levels.refreshing} />
              )}
            </View>
          ) : null}
          {lp.changed ? (
            <>
              {myLevel && !lp.raising ? (
                <Text style={[text.body, shared.gap8]}>
                  {`At least ${myLevel.minCashPct}% kept in cash, at most ${myLevel.maxCoinPct}% in one coin, and a biggest fall of ${myLevel.drawdownBudgetPct}% from its best.`}
                </Text>
              ) : null}
              {lp.raising && myLevel ? (
                <View style={shared.gap16}>
                  <AboveLevelNote text={raiseText(myLevel)} />
                </View>
              ) : null}
              <View style={[shared.buttons, shared.gap16]}>
                <Button label={`Keep ${LEVEL_NAMES[lp.mine]}`} variant="secondary" onPress={lp.cancel} disabled={lp.busy} style={shared.grow} />
                <Button label={`Confirm ${LEVEL_NAMES[lp.at]}`} variant="primary" onPress={() => void lp.confirm()} loading={lp.busy} style={shared.grow} />
              </View>
            </>
          ) : (
            <Text style={[text.fine, shared.gap8]}>
              How much up and down you are OK with. The strategies below follow it; one above your level asks you to confirm before it starts. Drag
              the dot or tap a mark, then confirm.
            </Text>
          )}
        </Card>
      </Section>

      <Section
        n="02"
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
                <Text style={[text.body, shared.gap4]}>Pick a strategy below to try it with pretend money. You choose how much and how it trades.</Text>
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

      <Section n="03" title="Strategies">
        <ScrollRow style={styles.chips}>
          <Choice<Filter> options={['all', ...LEVEL_ORDER]} value={filter} onChange={setFilter} format={(f) => (f === 'all' ? 'All levels' : LEVEL_NAMES[f])} />
        </ScrollRow>
        <Text style={[text.fine, styles.filter]}>{levelListText(filter, lp.at, me.riskLevel)}</Text>
        <Loaded q={strategies} label="Loading strategies" skeleton={<StrategyCardsSkeleton />} quiet={quiet}>
          {(list) => {
            const shown = list.filter((s) => !s.own && (filter === 'all' || s.level === filter));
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
                    <StrategyCard strategy={s} mine={me.riskLevel} level={levels.data?.find((l) => l.id === s.level)} onOpen={() => nav.push({ name: 'strategy', slug: s.slug })} />
                  </Appear>
                ))}
              </View>
            );
          }}
        </Loaded>
      </Section>

      <Section n="04" title="Your own mix">
        <Card style={styles.clip}>
          <Row
            first
            label="Build your own mix"
            detail="BTC, ETH and cash in the shares you pick, kept there as prices move. Its risk level comes from your mix."
            onPress={() => nav.push({ name: 'strategy', slug: 'own-mix' })}
          />
        </Card>
      </Section>

      <Section n="05" title="Rules">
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
}: {
  sub: Subscription;
  name: string;
  first: boolean;
  status: string;
  live: ReturnType<typeof runState>;
  onPress: () => void;
}) {
  const value = sub.sleeve.valueUsd;
  const change = value !== null ? formatSignedUsd(value - sub.allocationUsd) : null;
  return (
    <Tap
      onPress={onPress}
      feedback="highlight"
      insetRing
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${status}, ${MODE_SHORT[sub.mode]}${value !== null ? `, ${formatUsd(value)}, ${change} on ${formatUsd(sub.allocationUsd)}` : ''}`}
      style={[styles.subRow, !first && styles.rule]}
    >
      <View style={styles.subLed}>
        <Led on={live === 'running' || live === 'needsPermission'} tint={live === 'running' ? color.accent : color.mustard} />
      </View>
      <View style={shared.grow}>
        <Text style={text.name} numberOfLines={1}>
          {name}
        </Text>
        <Text style={[text.fine, shared.gap4]} numberOfLines={2}>{`${status} · ${MODE_SHORT[sub.mode]}`}</Text>
      </View>
      <View style={styles.subRight}>
        <Text style={text.number}>{formatUsd(value ?? sub.allocationUsd)}</Text>
        <Text style={[text.readout, shared.gap4, change !== null && readsAsLoss(change) && shared.loss]}>{change ?? 'put in'}</Text>
      </View>
      <Icon name="chevron" color={color.ink2} size={20} />
    </Tap>
  );
}

/**
 * An honest card, kept to what helps you choose: its level, what it does, the model account's record on a readout
 * strip, its main risk, and a bar of what it holds on our recommended settings. Above your level says so.
 */
function StrategyCard({ strategy: s, mine, level, onOpen }: { strategy: Strategy; mine: RiskLevelId; level?: RiskLevel; onOpen: () => void }) {
  const { cardPad } = useLayout();
  const above = isAboveLevel(s.level, mine);
  const risk = s.risks[0];
  return (
    <Card style={styles.clip}>
      <Tap
        onPress={onOpen}
        feedback="highlight"
        insetRing
        accessibilityRole="button"
        accessibilityLabel={`${s.name}. ${LEVEL_NAMES[s.level]} level${above ? ', above your level' : ''}${s.halted ? ', on hold' : ''}. ${s.summary} Open`}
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
        {above ? (
          <View style={shared.gap12}>
            <AboveLevelNote level={s.level} mine={mine} compact />
          </View>
        ) : null}
        <RecordStrip ma={s.modelAccount} style={shared.gap16} />
        {risk ? (
          <View style={shared.gap16}>
            <Text style={text.small}>{`Risk 1 of ${s.risks.length}`}</Text>
            <Text style={[text.body, styles.risk]} numberOfLines={2}>
              {risk}
            </Text>
          </View>
        ) : null}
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
  risk: { marginTop: 4, fontSize: 14, lineHeight: 20 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  subRow: { minHeight: 64, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  subLed: { width: 8, alignItems: 'center' },
  subRight: { alignItems: 'flex-end' },
});
