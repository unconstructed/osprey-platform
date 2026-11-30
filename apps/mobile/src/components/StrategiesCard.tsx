import type { Permission, Strategy, Subscription } from '@osprey/shared';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { formatUsd } from '../lib/format';
import { runState, runText, type Runnable } from '../lib/runState';
import { strategyName } from '../screens/home/summary';
import { color, text } from '../theme';
import { Icon } from './Icon';
import { Card, Led, ModeBadge, NO_BACKTEST, PLACEHOLDER_NOTE, PlaceholderBadge } from './ui';

// The strategies you subscribe to: each one's mode, state and the value of its share. Tap one to manage it.

type PermissionView = Pick<Permission, 'status' | 'allowedCoins'> | undefined;

/** A subscription as something that trades on its own: its status, mode and its strategy's coins. */
export function runnableOf(s: Subscription, strategies: readonly Strategy[] | undefined): Runnable {
  return { status: s.status, mode: s.mode, coins: strategies?.find((x) => x.slug === s.strategy)?.coins };
}

export function strategiesMeta(subscriptions: readonly Subscription[], paused: boolean, strategies?: readonly Strategy[], permission?: PermissionView): string {
  if (paused) return 'All paused';
  const running = subscriptions.filter((s) => runState(runnableOf(s, strategies), paused, permission) === 'running').length;
  return `${running} of ${subscriptions.length} running`;
}

/** "Running", "Paused with everything", "Blocked: Auto-trade needs the auto-trading permission", or why it paused. */
export function subscriptionStatus(s: Subscription, paused: boolean, strategies: readonly Strategy[] | undefined, permission: PermissionView): string {
  return runText(runnableOf(s, strategies), paused, permission, s.pausedReason ?? 'Paused');
}

export function StrategiesCard({
  subscriptions,
  strategies,
  paused,
  permission,
  values,
  onOpen,
}: {
  subscriptions: readonly Subscription[];
  /** For names; slugs show while they load. */
  strategies: readonly Strategy[] | undefined;
  paused: boolean;
  /** The auto-trading permission (undefined while it loads). */
  permission?: PermissionView;
  /** Each sleeve's value from GET /account, so it matches the holdings on the same screen. */
  values?: Readonly<Record<string, number | null>>;
  onOpen: (id: string) => void;
}) {
  return (
    <Card style={styles.list}>
      {subscriptions.map((s, i) => {
        const on = runState(runnableOf(s, strategies), paused, permission) === 'running';
        const status = subscriptionStatus(s, paused, strategies, permission);
        const name = strategyName(s.strategy, strategies);
        const value = values && s.id in values ? values[s.id] : s.sleeve.valueUsd;
        return (
          <Pressable
            key={s.id}
            onPress={() => onOpen(s.id)}
            accessibilityRole="button"
            accessibilityLabel={`${name}, ${status}, ${s.mode === 'auto' ? 'Auto-trade' : 'Approve each trade'}`}
            style={({ pressed }) => [styles.row, i > 0 && styles.divider, pressed && styles.rowPressed]}
          >
            <Led on={on} size={8} />
            <View style={styles.main}>
              <Text style={text.name} numberOfLines={1}>
                {name}
              </Text>
              <View style={styles.badges}>
                <ModeBadge mode={s.mode} />
                <PlaceholderBadge />
              </View>
              <Text style={text.small} numberOfLines={2}>
                {status}
              </Text>
            </View>
            <View style={styles.value}>
              <Text style={text.number}>{value === null ? '—' : formatUsd(value)}</Text>
              <Text style={text.small}>{`of ${formatUsd(s.allocationUsd, 0)}`}</Text>
            </View>
            <Icon name="chevron" color={color.ink2} size={20} />
          </Pressable>
        );
      })}
      <Text style={[text.fine, styles.note]}>{`${PLACEHOLDER_NOTE}. ${NO_BACKTEST}.`}</Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  list: { overflow: 'hidden' },
  row: { minHeight: 80, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  divider: { borderTopWidth: 1, borderTopColor: color.line },
  rowPressed: { backgroundColor: color.sunk },
  main: { flex: 1, minWidth: 0, gap: 6 },
  badges: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  value: { alignItems: 'flex-end', gap: 4 },
  note: { paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderTopColor: color.line },
});
