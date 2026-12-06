import type { Permission, RecurringBuy } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun, type ApiKey } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { PermissionWarning } from '../../components/PermissionWarning';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Notice } from '../../components/StateView';
import { Button, Card, ConfirmSheet, Empty, Led, Loaded, ModeBadge, Section, Skeleton } from '../../components/ui';
import { formatWhen } from '../../lib/format';
import { runState, runText } from '../../lib/runState';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { describeBuy, describeSchedule, localOffsetMinutes } from './schedule';

/** What changing a recurring buy changes. */
export const RECURRING_CHANGES: ApiKey[] = ['recurring', 'activity', 'approvals'];

/** Your recurring buys: pause or resume, change, delete, add. */
export function RecurringScreen() {
  const q = useApi('recurring', api.getRecurring);
  const permission = useApi('permission', api.getPermission);
  const { me } = useSession();
  const nav = useNav();
  const { run, busy } = useRun();
  const [deleting, setDeleting] = useState<RecurringBuy | null>(null);
  const [working, setWorking] = useState<string | null>(null);

  const setStatus = async (rb: RecurringBuy, status: RecurringBuy['status']) => {
    setWorking(rb.id);
    await run(() => api.updateRecurring(rb.id, { status }), {
      invalidates: RECURRING_CHANGES,
      success: status === 'paused' ? 'Recurring buy paused.' : 'Recurring buy resumed.',
    });
    setWorking(null);
  };

  const remove = async () => {
    if (!deleting) return;
    const ok = await run(() => api.deleteRecurring(deleting.id), { invalidates: RECURRING_CHANGES, success: 'Recurring buy deleted.' });
    if (ok) setDeleting(null);
  };

  // With buys listed, Add is the screen's one action, pinned in the thumb zone. With none, the empty state offers it.
  const pinned =
    q.data && q.data.length > 0 ? <Button label="Add recurring buy" variant="primary" onPress={() => nav.push({ name: 'recurringEdit' })} /> : undefined;

  return (
    <ScreenFrame title="Recurring buys" pinned={pinned}>
      <Section n="01" title="Your recurring buys" hint={<Hint id="recurring" />}>
        {me.pause.paused ? (
          <Notice
            tone="warn"
            title="Paused with everything"
            body="No recurring buy runs until you resume trading in Account. A buy that falls due while paused is skipped, not made up later."
            style={styles.gapBelow}
          />
        ) : null}
        <Loaded q={q} skeleton={<RecurringSkeleton />}>
          {(list) =>
            list.length === 0 ? (
              <Empty
                icon="refresh"
                title="No recurring buys yet"
                body="Buy a coin with pretend money every hour, day, week or month, on its own or after your OK each time."
                action={{ label: 'Set up a recurring buy', onPress: () => nav.push({ name: 'recurringEdit' }), variant: 'primary' }}
              />
            ) : (
              <View style={styles.list}>
                {list.some((rb) => runState({ ...rb, coins: [rb.coin] }, me.pause.paused, permission.data) === 'needsPermission') ? (
                  <PermissionWarning />
                ) : null}
                {list.map((rb) => (
                  <RecurringCard
                    key={rb.id}
                    rb={rb}
                    paused={me.pause.paused}
                    permission={permission.data}
                    busy={working === rb.id}
                    onToggle={() => void setStatus(rb, rb.status === 'active' ? 'paused' : 'active')}
                    onEdit={() => nav.push({ name: 'recurringEdit', id: rb.id })}
                    onDelete={() => setDeleting(rb)}
                  />
                ))}
              </View>
            )
          }
        </Loaded>
      </Section>

      <Text style={[text.fine, styles.gap16]}>
        Pretend money. Each run is a buy at the live price with the 0.3% fee. Auto-trade needs the auto-trading permission in Account;
        Approve each trade waits 30 minutes for your OK on Home.
      </Text>

      <ConfirmSheet
        visible={deleting !== null}
        title="Delete this recurring buy?"
        body={deleting ? `${describeBuy(deleting)}: ${describeSchedule(deleting, localOffsetMinutes())}. It stops for good, and anything waiting for your OK is cancelled.` : undefined}
        confirmLabel="Delete buy"
        cancelLabel="Keep buy"
        danger
        busy={busy}
        onConfirm={() => void remove()}
        onCancel={() => setDeleting(null)}
      />
    </ScreenFrame>
  );
}

function RecurringCard({
  rb,
  paused,
  permission,
  busy,
  onToggle,
  onEdit,
  onDelete,
}: {
  rb: RecurringBuy;
  /** Pause everything (or a loss limit). */
  paused: boolean;
  permission: Pick<Permission, 'status' | 'allowedCoins'> | undefined;
  busy: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const active = rb.status === 'active';
  const item = { ...rb, coins: [rb.coin] };
  const state = runState(item, paused, permission);
  const status = state === 'running' ? `Next run ${formatWhen(rb.nextRunAt, undefined, true)} your time` : runText(item, paused, permission);
  return (
    <Card padded>
      <View style={styles.head}>
        <Text style={[text.heading, styles.grow]}>{describeBuy(rb)}</Text>
        <ModeBadge mode={rb.mode} />
      </View>
      <Text style={[text.body, styles.gap4]}>{describeSchedule(rb, localOffsetMinutes())}</Text>
      <View style={[styles.status, styles.gap8]}>
        <Led on={state === 'running' || state === 'needsPermission'} tint={state === 'needsPermission' ? color.mustard : color.accent} />
        <Text style={[text.label, styles.grow]}>{status}</Text>
      </View>
      <View style={[styles.buttons, styles.gap16]}>
        <Button label={active ? 'Pause' : 'Resume'} icon={active ? 'pause' : 'play'} onPress={onToggle} loading={busy} style={styles.grow} />
        <Button label="Change" onPress={onEdit} style={styles.grow} />
        <Button label="Delete" variant="ghost" onPress={onDelete} style={styles.grow} />
      </View>
    </Card>
  );
}

/** While the list loads: two buy cards, sized like the real ones. */
function RecurringSkeleton() {
  return (
    <View style={styles.list} accessibilityRole="progressbar" accessibilityLabel="Loading your recurring buys" aria-busy>
      {[0, 1].map((i) => (
        <Card key={i} padded>
          <Skeleton width="60%" height={20} />
          <Skeleton width="80%" height={14} style={styles.gap8} />
          <Skeleton width="50%" height={12} style={styles.gap16} />
          <View style={[styles.buttons, styles.gap16]}>
            {[0, 1, 2].map((k) => (
              <Skeleton key={k} width="31%" height={48} radius={8} />
            ))}
          </View>
        </Card>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  gapBelow: { marginBottom: 8 },
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  grow: { flex: 1 },
  list: { gap: 8 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  buttons: { flexDirection: 'row', gap: 8 },
});
