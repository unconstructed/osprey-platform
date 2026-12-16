import type { StockRecurringBuy } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun, type ApiKey } from '../../api/hooks';
import { ModeBar } from '../../components/ModeBar';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Notice } from '../../components/StateView';
import { Button, Card, ConfirmSheet, Empty, Led, Loaded, RealMoneyBadge, Section, Skeleton } from '../../components/ui';
import { formatWhen } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { describeStockBuy, describeStockSchedule } from './stockSchedule';

/** What changing a recurring stock buy changes. */
export const STOCK_RECURRING_CHANGES: ApiKey[] = ['stockRecurring', 'activity', 'inbox', 'stocks', 'stockOrders', 'realMoney'];

/** Your recurring stock buys: Approve or Skip a run that waits, switch Auto / Approve, pause, change, delete, add. */
export function StockRecurringScreen() {
  const q = useApi('stockRecurring', api.getStockRecurring, { pollMs: 30_000 });
  const { me } = useSession();
  const nav = useNav();
  const { run, busy } = useRun();
  const [deleting, setDeleting] = useState<StockRecurringBuy | null>(null);
  const [working, setWorking] = useState<string | null>(null);

  const act = async (rb: StockRecurringBuy, fn: () => Promise<unknown>, success: string) => {
    setWorking(rb.id);
    await run(fn, { invalidates: STOCK_RECURRING_CHANGES, success });
    setWorking(null);
  };
  const remove = async () => {
    if (!deleting) return;
    const ok = await run(() => api.deleteStockRecurring(deleting.id), { invalidates: STOCK_RECURRING_CHANGES, success: 'Recurring buy deleted.' });
    if (ok) setDeleting(null);
  };
  const add = () => nav.push({ name: 'stockRecurringEdit' });
  const pinned = q.data && q.data.length > 0 ? <Button label="Add recurring buy" variant="primary" onPress={add} /> : undefined;

  return (
    <ScreenFrame title="Recurring stock buys" pinned={pinned}>
      <Section n="01" title="Your recurring buys">
        {me.pause.paused ? (
          <Notice tone="warn" title="Paused with everything" body="No recurring buy runs until you resume trading in Account." style={styles.gapBelow} />
        ) : null}
        <Loaded q={q} skeleton={<ListSkeleton />}>
          {(list) =>
            list.length === 0 ? (
              <Empty
                icon="refresh"
                title="No recurring stock buys yet"
                body="Buy a stock or fund at the market open every day, week or month."
                action={{ label: 'Set up a recurring buy', onPress: add, variant: 'primary' }}
              />
            ) : (
              <View style={styles.list}>
                {list.map((rb) => (
                  <BuyCard
                    key={rb.id}
                    rb={rb}
                    paused={me.pause.paused}
                    busy={working === rb.id}
                    onApprove={() => void act(rb, () => api.approveStockRecurring(rb.id), `Sent: ${describeStockBuy(rb)}.`)}
                    onSkip={() => void act(rb, () => api.skipStockRecurring(rb.id), 'Skipped. The next one comes as planned.')}
                    onMode={(mode) => run(() => api.updateStockRecurring(rb.id, { mode }), { invalidates: STOCK_RECURRING_CHANGES })}
                    onToggle={() =>
                      void act(
                        rb,
                        () => api.updateStockRecurring(rb.id, { status: rb.status === 'active' ? 'paused' : 'active' }),
                        rb.status === 'active' ? 'Recurring buy paused.' : 'Recurring buy resumed.',
                      )
                    }
                    onEdit={() => nav.push({ name: 'stockRecurringEdit', id: rb.id })}
                    onDelete={() => setDeleting(rb)}
                  />
                ))}
              </View>
            )
          }
        </Loaded>
      </Section>

      <Text style={[text.fine, styles.gap16]}>
        {q.data?.some((rb) => rb.realMoney)
          ? 'The ones marked REAL MONEY buy with real dollars in your Alpaca account; the others with Alpaca paper money. Each run is a market order in dollars, with the same checks as a buy by hand.'
          : 'Alpaca paper money. Each run is a market order in dollars, with the same checks as a buy by hand.'}
      </Text>

      <ConfirmSheet
        visible={deleting !== null}
        title="Delete this recurring buy?"
        body={deleting ? `${describeStockBuy(deleting)}, ${describeStockSchedule(deleting).toLowerCase()}. It stops for good.` : undefined}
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

function BuyCard({
  rb,
  paused,
  busy,
  onApprove,
  onSkip,
  onMode,
  onToggle,
  onEdit,
  onDelete,
}: {
  rb: StockRecurringBuy;
  paused: boolean;
  busy: boolean;
  onApprove: () => void;
  onSkip: () => void;
  onMode: (mode: StockRecurringBuy['mode']) => Promise<unknown>;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const active = rb.status === 'active';
  const w = rb.waiting;
  const status = w
    ? `Waiting for your OK until ${formatWhen(w.until)}`
    : !active
      ? 'Paused'
      : paused
        ? 'Paused with everything'
        : `Next buy ${formatWhen(rb.nextRunAt, undefined, true)}`;
  return (
    <Card padded>
      {rb.realMoney ? <RealMoneyBadge style={styles.gapBelow} /> : null}
      <Text style={text.heading}>{describeStockBuy(rb)}</Text>
      <Text style={[text.body, styles.gap4]}>{describeStockSchedule(rb)}</Text>
      <View style={[styles.status, styles.gap8]}>
        <Led on={active && !paused} tint={w ? color.mustard : color.accent} />
        <Text style={[text.label, styles.grow]}>{status}</Text>
      </View>
      {w ? (
        <View style={styles.gap8}>
          {w.note ? <Text style={text.fine}>{w.note}</Text> : null}
          <View style={[styles.buttons, styles.gap8]}>
            <Button label="Approve" variant="primary" onPress={onApprove} loading={busy} style={styles.grow} />
            <Button label="Skip" onPress={onSkip} style={styles.grow} />
          </View>
        </View>
      ) : null}
      <ModeBar mode={rb.mode} name={describeStockBuy(rb)} onChange={onMode} style={styles.mode} />
      <View style={styles.buttons}>
        <Button label={active ? 'Pause' : 'Resume'} icon={active ? 'pause' : 'play'} onPress={onToggle} style={styles.grow} />
        <Button label="Change" onPress={onEdit} style={styles.grow} />
        <Button label="Delete" variant="ghost" onPress={onDelete} style={styles.grow} />
      </View>
    </Card>
  );
}

function ListSkeleton() {
  return (
    <View style={styles.list} accessibilityRole="progressbar" accessibilityLabel="Loading your recurring stock buys" aria-busy>
      {[0, 1].map((i) => (
        <Card key={i} padded>
          <Skeleton width="60%" height={20} />
          <Skeleton width="80%" height={14} style={styles.gap8} />
          <Skeleton width="100%" height={48} radius={8} style={styles.gap16} />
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
  status: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  buttons: { flexDirection: 'row', gap: 8 },
  mode: { paddingLeft: 0, paddingRight: 0, paddingTop: 16, paddingBottom: 16 },
});
