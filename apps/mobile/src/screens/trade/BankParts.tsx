import type { Transfer } from '@osprey/shared';
import { useEffect, useRef, useState } from 'react';

import * as api from '../../api/client';
import { invalidate, useApi, type ApiKey } from '../../api/hooks';
import { Card, Empty, Row } from '../../components/ui';
import { anyPending, transferAmount, transferStatus, transferTitle } from './bank';

// The pretend bank's shared pieces: the bank (polled while a transfer is on its way) and the transfers list.

/** What moving cash changes. */
export const CASH_CHANGES: ApiKey[] = ['bank', 'account', 'activity', 'inbox', 'history', 'holdMix'];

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
    <Card>
      {shown.map((t, i) => (
        <Row key={t.id} first={i === 0} label={transferTitle(t)} detail={`${transferStatus(t, now)} · pretend`} value={transferAmount(t)} />
      ))}
    </Card>
  );
}
