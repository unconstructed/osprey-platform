import type { HoldMix, Permission, RecurringBuy, Rule, TradeCoin } from '@osprey/shared';
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { PermissionWarning } from '../../components/PermissionWarning';
import { Card, ModeBadge, PlaceholderBadge, Row } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { anyNeedsPermission, runText, type Runnable } from '../../lib/runState';
import { useNav } from '../../nav/nav';
import type { Route } from '../../nav/routes';
import { color, text } from '../../theme';
import { describeSchedule, localOffsetMinutes } from '../trade/schedule';
import { holdMixText } from './summary';

// Your own tools on the free pool: rules, hold this mix and recurring buys, each with its mode. Tap to change one.

type Line = { key: string; label: string; detail: string; mode: 'auto' | 'approve'; route: Route; placeholder?: boolean };
type PermissionView = Pick<Permission, 'status' | 'allowedCoins'> | undefined;

const mixItem = (m: HoldMix): Runnable => ({ status: 'active', mode: m.mode, coins: ['BTC', 'ETH'] });
const ruleItem = (r: Rule): Runnable => ({ status: r.status, mode: r.mode, coins: typeof r.params.coin === 'string' ? [r.params.coin as TradeCoin] : [] });
const buyItem = (b: RecurringBuy): Runnable => ({ status: b.status, mode: b.mode, coins: [b.coin] });

/** Rules, recurring buys and the mix as things that trade on their own (the mix only while it is on). */
export function automationRunnables(rules: readonly Rule[], holdMix: HoldMix | undefined, recurring: readonly RecurringBuy[]): Runnable[] {
  return [...(holdMix?.enabled ? [mixItem(holdMix)] : []), ...rules.map(ruleItem), ...recurring.map(buyItem)];
}

/** "On", "Paused by you", "Paused with everything", or blocked for want of the permission. */
function state(item: Runnable, paused: boolean, permission: PermissionView): string {
  const t = runText(item, paused, permission, 'Paused by you');
  return t === 'Running' ? 'On' : t;
}

export function automationsMeta(rules: readonly Rule[], holdMix: HoldMix | undefined, recurring: readonly RecurringBuy[]): string {
  const n = rules.length + recurring.length + (holdMix?.enabled ? 1 : 0);
  return n === 0 ? 'None yet' : `${n} set up`;
}

export function AutomationsCard({
  rules,
  holdMix,
  recurring,
  paused,
  permission,
}: {
  rules: readonly Rule[];
  holdMix: HoldMix | undefined;
  recurring: readonly RecurringBuy[];
  paused: boolean;
  /** The auto-trading permission (undefined while it loads). */
  permission?: PermissionView;
}) {
  const { push } = useNav();
  const mixOn = !!holdMix?.enabled;
  const offset = localOffsetMinutes();
  const lines: Line[] = [
    ...(holdMix?.enabled
      ? [{ key: 'mix', label: 'Hold this mix', detail: `${holdMixText(holdMix)} · ${state(mixItem(holdMix), paused, permission)}`, mode: holdMix.mode, route: { name: 'holdMix' } as Route }]
      : []),
    ...rules.map((r) => ({
      key: r.id,
      label: r.name,
      detail: `${state(ruleItem(r), paused, permission)}${r.lots.length ? ` · ${r.lots.length} open ${r.lots.length === 1 ? 'buy' : 'buys'}` : ''}`,
      mode: r.mode,
      route: { name: 'rule', id: r.id } as Route,
      placeholder: true,
    })),
    ...recurring.map((b) => ({
      key: b.id,
      label: `${formatUsd(b.usd)} of ${b.coin}`,
      detail: `${describeSchedule(b, offset)} · ${state(buyItem(b), paused, permission)}`,
      mode: b.mode,
      route: { name: 'recurringEdit', id: b.id } as Route,
    })),
  ];
  const blocked = anyNeedsPermission(automationRunnables(rules, holdMix, recurring), paused, permission);
  const badges = (l: Line): ReactNode => (
    <View style={styles.badges}>
      {l.placeholder ? <PlaceholderBadge /> : null}
      <ModeBadge mode={l.mode} />
    </View>
  );

  return (
    <Card style={styles.card}>
      {lines.map((l, i) => (
        <Row key={l.key} first={i === 0} label={l.label} detail={l.detail} right={badges(l)} onPress={() => push(l.route)} />
      ))}
      {lines.length === 0 ? (
        <View style={styles.empty}>
          <Text style={text.body}>No rules, mix or recurring buys yet.</Text>
        </View>
      ) : null}
      {blocked ? <PermissionWarning style={styles.warning} /> : null}
      <View style={styles.links}>
        {mixOn ? null : <Row first label="Set a mix" detail="Hold BTC, ETH and cash at a mix you pick" onPress={() => push({ name: 'holdMix' })} />}
        <Row first={mixOn} label="Rules" detail="Buy the dip or a price drop, with a stop-loss" onPress={() => push({ name: 'rules' })} />
        <Row label="Recurring buys" detail="Buy a set amount on a schedule" onPress={() => push({ name: 'recurring' })} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { overflow: 'hidden' },
  badges: { alignItems: 'flex-end', gap: 4 },
  empty: { padding: 16 },
  warning: { marginHorizontal: 16, marginBottom: 16 },
  links: { borderTopWidth: 1, borderTopColor: color.line, backgroundColor: color.sunk },
});
