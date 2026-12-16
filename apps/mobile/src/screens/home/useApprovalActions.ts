import type { Approval } from '@osprey/shared';
import { useCallback, useMemo, useState } from 'react';

import * as api from '../../api/client';
import { invalidate, type ApiKey } from '../../api/hooks';
import { confirmWithBiometrics } from '../../lib/biometric';
import { approvalCards, approvalTitle, closesCard, type ApprovalCard, type Decided } from './approvalCards';

// Approve (after Face ID on the phone) and skip, for a list of SignalCards. The result or the error stays on the
// card until the person dismisses it, for at most 5 minutes, and never past a Demo reset (a new account).

const AFTER_DECISION: ApiKey[] = ['approvals', 'account', 'history', 'activity', 'inbox', 'subscriptions', 'rules', 'permission', 'realCrypto'];
/** How long a decided card stays without Done. */
export const DECIDED_MS = 5 * 60_000;

export type ApprovalActions = {
  cards: ApprovalCard[];
  /** Approval ids with a request running. */
  busy: Readonly<Record<string, boolean>>;
  /** Why the last try did nothing (cancelled Face ID, no connection); the card stays open. */
  notes: Readonly<Record<string, string>>;
  approve: (a: Approval) => Promise<void>;
  skip: (a: Approval) => Promise<void>;
  dismiss: (id: string) => void;
};

/** `accountId`: the open account (Me.accountId); when it changes (a Demo reset), the old results go. */
export function useApprovalActions(pending: readonly Approval[] | undefined, accountId: string): ApprovalActions {
  const [decided, setDecided] = useState<Record<string, Decided>>({});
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

  const decide = useCallback(async (a: Approval, call: () => Promise<Decided['outcome']>) => {
    setFor(setNotes, a.id, undefined);
    setFor(setBusy, a.id, true);
    const keep = (d: Decided) => {
      setFor(setDecided, a.id, d);
      setTimeout(() => setFor<Decided>(setDecided, a.id, undefined), DECIDED_MS);
    };
    try {
      keep({ approval: a, outcome: await call() });
    } catch (e) {
      const err = api.toApiError(e);
      if (closesCard(err.status, err.code)) keep({ approval: a, outcome: { kind: 'failed', message: err.message } });
      else setFor(setNotes, a.id, err.message);
    } finally {
      setFor(setBusy, a.id, undefined);
      void invalidate(...AFTER_DECISION);
    }
  }, []);

  const approve = useCallback(
    async (a: Approval) => {
      if (!(await confirmWithBiometrics(`Approve: ${approvalTitle(a)}`))) {
        setFor(setNotes, a.id, 'Not approved: the check was cancelled. Nothing was traded.');
        return;
      }
      await decide(a, async () => {
        const r = await api.approve(a.id);
        // Real money: the swap is on its way to Base; Activity shows how it ends.
        if (r.swap) return { kind: 'sending', swap: r.swap };
        return r.fill ? { kind: 'approved', fill: r.fill } : { kind: 'failed', message: 'Nothing was traded.' };
      });
    },
    [decide],
  );

  const skip = useCallback(
    (a: Approval) =>
      decide(a, async () => {
        await api.skip(a.id);
        return { kind: 'skipped' };
      }),
    [decide],
  );

  const dismiss = useCallback((id: string) => setFor(setDecided, id, undefined), []);
  const cards = useMemo(() => approvalCards(pending ?? [], decided), [pending, decided]);
  return { cards, busy, notes, approve, skip, dismiss };
}
