import type { Transfer } from '@osprey/shared';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { invalidate, useApi, type ApiKey } from '../../api/hooks';
import { SuccessMark } from '../../components/Celebrate';
import { Card, Empty, Led, Row, Skeleton } from '../../components/ui';
import { announce } from '../../lib/announce';
import { text } from '../../theme';
import { anyPending, transferAmount, transferStatus, transferTitle } from './bank';

// The pretend bank's shared pieces: the bank (polled while a transfer is on its way) and the transfers list.

/** What moving cash changes. */
export const CASH_CHANGES: ApiKey[] = ['bank', 'account', 'activity', 'inbox', 'history'];

/** GET /bank, every 3 seconds while a transfer is pending. When one arrives, the account and activity refresh. */
export function useBank() {
  const q = useApi('bank', api.getBank);
  const pending = q.data ? q.data.transfers.filter((t) => t.status === 'pending').length : 0;
  const { refresh } = q;
  useEffect(() => {
    if (pending === 0) return;
    const id = setInterval(() => void refresh(), 3_000);
    return () => clearInterval(id);
  }, [pending, refresh]);
  const before = useRef(pending);
  useEffect(() => {
    if (pending < before.current) void invalidate('account', 'activity', 'inbox', 'history');
    before.current = pending;
  }, [pending]);
  return q;
}

/** The time now, ticking every second while `on`. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 1_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [on]);
  return now;
}

export function TransferList({ transfers, limit }: { transfers: Transfer[]; limit?: number }) {
  const now = useNow(anyPending(transfers));
  if (transfers.length === 0) return <Empty title="No transfers yet" body="Pretend cash you add or take out shows here." />;
  const shown = limit ? transfers.slice(0, limit) : transfers;
  return (
    <Card style={styles.clip}>
      {shown.map((t, i) => (
        <Row
          key={t.id}
          first={i === 0}
          label={transferTitle(t)}
          detail={`${transferStatus(t, now)} · pretend`}
          value={transferAmount(t)}
          // On its way: a blinking light beside the words.
          right={t.status === 'pending' ? <Led on blink /> : undefined}
        />
      ))}
    </Card>
  );
}

/** After cash moves: the drawn check (with a light haptic), what happened, and when it lands. */
export function CashReceipt({ title, body }: { title: string; body: string }) {
  useEffect(() => announce(`${title}. ${body}`), [title, body]);
  return (
    <View>
      <View style={styles.head}>
        <SuccessMark size={40} />
        <Text style={[text.heading, styles.grow]}>{title}</Text>
      </View>
      <Text style={[text.body, styles.gap16]}>{body}</Text>
    </View>
  );
}

/** While the bank loads: a card shaped like the bank line and the amount field, then two transfer rows. */
export function CashSkeleton({ label }: { label: string }) {
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={label} aria-busy>
      <Card padded>
        <Skeleton width={48} height={12} />
        <Skeleton width={180} height={20} style={styles.gap8} />
        <Skeleton width="100%" height={56} radius={12} style={styles.gap16} />
        <Skeleton width={200} height={12} style={styles.gap8} />
      </Card>
      <Card padded style={styles.gap16}>
        <Skeleton width="60%" height={14} />
        <Skeleton width="40%" height={12} style={styles.gap8} />
        <Skeleton width="60%" height={14} style={styles.gap16} />
        <Skeleton width="40%" height={12} style={styles.gap8} />
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  grow: { flex: 1 },
  clip: { overflow: 'hidden' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 16 },
});
