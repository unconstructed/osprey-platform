import type { RiskLevelId, Strategy } from '@osprey/shared';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi } from '../../api/hooks';
import { Icon } from '../../components/Icon';
import { PermissionWarning } from '../../components/PermissionWarning';
import { runnableOf, strategiesMeta, subscriptionStatus } from '../../components/StrategiesCard';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Choice, Empty, Led, Loaded, Meta, ModeBadge, NO_BACKTEST, PlaceholderBadge, Row, Section } from '../../components/ui';
import { formatSignedUsd, formatUsd } from '../../lib/format';
import { anyNeedsPermission } from '../../lib/runState';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { isAboveLevel, LEVEL_NAMES, LEVEL_ORDER } from './logic';
import { AboveLevelNote, LevelTag, ModelRecordView, shared } from './parts';

type Filter = 'all' | RiskLevelId;

/** Your level, your running strategies, the strategy cards (with a level filter) and your rules. */
export function StrategiesScreen() {
  const { me } = useSession();
  const nav = useNav();
  const levels = useApi('riskLevels', api.getRiskLevels);
  const strategies = useApi('strategies', api.getStrategies);
  const subs = useApi('subscriptions', api.getSubscriptions);
  const rules = useApi('rules', api.getRules);
  const permission = useApi('permission', api.getPermission);
  const paused = me.pause.paused;
  const [filter, setFilter] = useState<Filter>('all');
  const myLevel = levels.data?.find((l) => l.id === me.riskLevel);
  const nameOf = (slug: string) => strategies.data?.find((s) => s.slug === slug)?.name ?? slug;

  return (
    <ScreenFrame title="Strategies">
      <Section n="01" title="Your level" meta={myLevel?.placeholderFields.length ? <PlaceholderBadge /> : undefined}>
        <Card padded>
          <View style={shared.between}>
            <Text style={text.title}>{LEVEL_NAMES[me.riskLevel]}</Text>
            <Button label="Change" variant="secondary" onPress={() => nav.push({ name: 'level' })} />
          </View>
          {myLevel ? <Text style={[text.body, shared.gap8]}>{myLevel.forWho}</Text> : null}
          <Text style={[text.fine, shared.gap8]}>Strategies above your level ask you to confirm first.</Text>
        </Card>
      </Section>

      <Section
        n="02"
        title="Running"
        meta={
          subs.data?.length ? (
            <Meta led={<Led on={!paused} tint={paused ? color.loss : color.accent} />}>{strategiesMeta(subs.data, paused, strategies.data, permission.data)}</Meta>
          ) : undefined
        }
      >
        <Loaded q={subs} label="Loading your strategies">
          {(list) =>
            list.length === 0 ? (
              <Card padded>
                <Text style={text.body}>{"You haven't started a strategy yet. Pick one below to try it with pretend money."}</Text>
              </Card>
            ) : (
              <Card>
                {list.map((s, i) => {
                  const value = s.sleeve.valueUsd;
                  return (
                    <Row
                      key={s.id}
                      first={i === 0}
                      label={nameOf(s.strategy)}
                      detail={`${subscriptionStatus(s, paused, strategies.data, permission.data)} · ${value !== null ? `${formatSignedUsd(value - s.allocationUsd)} on ${formatUsd(s.allocationUsd)}` : `${formatUsd(s.allocationUsd)} put in`}`}
                      value={value !== null ? formatUsd(value) : undefined}
                      right={<ModeBadge mode={s.mode} />}
                      onPress={() => nav.push({ name: 'subscription', id: s.id })}
                    />
                  );
                })}
              </Card>
            )
          }
        </Loaded>
        {subs.data && anyNeedsPermission(subs.data.map((s) => runnableOf(s, strategies.data)), paused, permission.data) ? <PermissionWarning /> : null}
      </Section>

      <Section n="03" title="Strategies" meta={<PlaceholderBadge />}>
        <View style={styles.filter}>
          <Choice<Filter>
            options={['all', ...LEVEL_ORDER]}
            value={filter}
            onChange={setFilter}
            format={(f) => (f === 'all' ? 'All' : LEVEL_NAMES[f])}
          />
        </View>
        <Loaded q={strategies} label="Loading strategies">
          {(list) => {
            const shown = list.filter((s) => !s.own && (filter === 'all' || s.level === filter));
            if (!shown.length) {
              return <Empty title="None at this level yet" body={`There's no ${filter === 'all' ? '' : `${LEVEL_NAMES[filter]} `}strategy yet.`} action={{ label: 'Show all', onPress: () => setFilter('all') }} />;
            }
            return (
              <View style={shared.stack}>
                {shown.map((s) => (
                  <StrategyCard key={s.slug} strategy={s} mine={me.riskLevel} onOpen={() => nav.push({ name: 'strategy', slug: s.slug })} />
                ))}
              </View>
            );
          }}
        </Loaded>
      </Section>

      <Section n="04" title="Your own mix">
        <Card>
          <Row
            first
            label="Build your own mix"
            detail="BTC, ETH and cash in the shares you pick, kept there as prices move. Its risk level comes from your mix."
            onPress={() => nav.push({ name: 'strategy', slug: 'own-mix' })}
          />
        </Card>
      </Section>

      <Section n="05" title="Rules" meta={<PlaceholderBadge />}>
        <Loaded q={rules} label="Loading your rules">
          {(list) => {
            const on = list.filter((r) => r.status === 'active').length;
            return (
              <Card>
                <Row
                  first
                  label="Your rules"
                  detail={list.length ? `${list.length} ${list.length === 1 ? 'rule' : 'rules'}, ${on} on` : 'Buy the dip or buy after a fast drop, with a stop-loss'}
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

/** An honest card: placeholder, summary, risks, the model account's live record, no backtest, above-level warning. */
function StrategyCard({ strategy: s, mine, onOpen }: { strategy: Strategy; mine: RiskLevelId; onOpen: () => void }) {
  return (
    <Pressable onPress={onOpen} accessibilityRole="button" accessibilityLabel={`${s.name}, open`}>
      {({ pressed }) => (
        <Card padded style={pressed ? styles.pressed : undefined}>
          <View style={shared.head}>
            <LevelTag level={s.level} />
            <PlaceholderBadge />
            {s.halted ? (
              <View style={shared.head}>
                <Led on tint={color.loss} />
                <Text style={text.label}>On hold</Text>
              </View>
            ) : null}
          </View>
          <View style={[shared.between, shared.gap8]}>
            <Text style={[text.heading, shared.grow]}>{s.name}</Text>
            <Icon name="chevron" color={color.ink2} />
          </View>
          <Text style={[text.body, shared.gap4]}>{s.summary}</Text>
          {isAboveLevel(s.level, mine) ? (
            <View style={shared.gap16}>
              <AboveLevelNote level={s.level} mine={mine} />
            </View>
          ) : null}
          <View style={[styles.rule, shared.gap16]} />
          <View style={shared.gap16}>
            <ModelRecordView ma={s.modelAccount} compact />
          </View>
          <View style={[styles.rule, shared.gap16]} />
          <Text style={[text.label, shared.gap16]}>Risks</Text>
          {s.risks.map((r) => (
            <Text key={r} style={[text.body, styles.risk]}>{`· ${r}`}</Text>
          ))}
          <Text style={[text.label, shared.gap16, shared.ink]}>{`${NO_BACKTEST} · coins ${s.coins.join(', ')}`}</Text>
        </Card>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  filter: { marginBottom: 16 },
  pressed: { backgroundColor: color.sunk },
  rule: { height: 1, backgroundColor: color.line },
  risk: { marginTop: 4, fontSize: 14, lineHeight: 20 },
});
