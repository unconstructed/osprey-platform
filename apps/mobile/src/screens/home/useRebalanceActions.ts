import type { StockRebalance } from '@osprey/shared';
import { useCallback, useMemo, useState } from 'react';

import * as api from '../../api/client';
import { invalidate, type ApiKey } from '../../api/hooks';
import { confirmWithBiometrics } from '../../lib/biometric';
import { rebalanceTitle } from '../strategies/stockMixes';
import { closesRebalance, rebalanceCards, type RebalanceCardData, type RebalanceDecided } from './approvalCards';
import { DECIDED_MS } from './useApprovalActions';

// Approve (after Face ID on the phone) and skip, for a list of RebalanceCards: the stock mixes' rebalances, shown with
// the crypto approvals (useApprovalActions). The result or the error stays on the card until the person dismisses
// it, for at most 5 minutes, and never past a new account.

const AFTER_DECISION: ApiKey[] = ['stockRebalances', 'stockSubscriptions', 'stockRules', 'stocks', 'stockOrders', 'activity', 'inbox'];

export type RebalanceActions = {
  cards: RebalanceCardData[];
  busy: Readonly<Record<string, boolean>>;
  notes: Readonly<Record<string, string>>;
  approve: (r: StockRebalance) => Promise<void>;
  skip: (r: StockRebalance) => Promise<void>;
  dismiss: (id: string) => void;
};

export function useRebalanceActions(waiting: readonly StockRebalance[] | undefined, accountId: string): RebalanceActions {
  const [decided, setDecided] = useState<Record<string, RebalanceDecided>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});

  // A new account: the old results go (set while rendering, as React suggests for state that follows a prop).
  const [shownFor, setShownFor] = useState(accountId);
  if (shownFor !== accountId) {
    setShownFor(accountId);
    setDecided({});
    setNotes({});
  }

  const setFor = <T>(set: (fn: (m: Record<string, T>) => Record<string, T>) => void, id: string, value: T | undefined) =>
    set((m) => {
      const next = { ...m };
      if (value === undefined) delete next[id];
      else next[id] = value;
      return next;
    });

  const decide = useCallback(async (r: StockRebalance, call: () => Promise<RebalanceDecided['outcome']>) => {
    setFor(setNotes, r.id, undefined);
    setFor(setBusy, r.id, true);
    const keep = (d: RebalanceDecided) => {
      setFor(setDecided, r.id, d);
      setTimeout(() => setFor<RebalanceDecided>(setDecided, r.id, undefined), DECIDED_MS);
    };
    try {
      keep({ rebalance: r, outcome: await call() });
    } catch (e) {
      const err = api.toApiError(e);
      if (closesRebalance(err.status, err.code)) keep({ rebalance: r, outcome: { kind: 'failed', message: err.message } });
      else setFor(setNotes, r.id, err.message);
    } finally {
      setFor(setBusy, r.id, undefined);
      void invalidate(...AFTER_DECISION);
    }
  }, []);

  const approve = useCallback(
    async (r: StockRebalance) => {
      if (!(await confirmWithBiometrics(`Approve: ${rebalanceTitle(r)}`))) {
        setFor(setNotes, r.id, 'Not approved: the check was cancelled. Nothing was traded.');
        return;
      }
      await decide(r, async () => ({ kind: 'approved', rebalance: await api.approveRebalance(r.id) }));
    },
    [decide],
  );

  const skip = useCallback(
    (r: StockRebalance) =>
      decide(r, async () => {
        await api.skipRebalance(r.id);
        return { kind: 'skipped' };
      }),
    [decide],
  );

  const dismiss = useCallback((id: string) => setFor(setDecided, id, undefined), []);
  const cards = useMemo(() => rebalanceCards(waiting ?? [], decided), [waiting, decided]);
  return { cards, busy, notes, approve, skip, dismiss };
}
