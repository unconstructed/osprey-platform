import { RebalanceCard } from '../../components/RebalanceCard';
import { SignalCard } from '../../components/SignalCard';
import type { AnyCard } from './approvalCards';
import type { ApprovalActions } from './useApprovalActions';
import type { RebalanceActions } from './useRebalanceActions';

/** The approvals cards on Home and in Approvals: a SignalCard per crypto approval, a RebalanceCard per stock rebalance. */
export function WaitingCards({
  cards,
  approvals,
  rebalances,
  paused,
  lead,
}: {
  cards: readonly AnyCard[];
  /** Crypto trades' actions; the Stocks side has none. */
  approvals?: ApprovalActions;
  /** Stock rebalances' actions; the Crypto side has none. */
  rebalances?: RebalanceActions;
  paused: boolean;
  /** The card whose Approve is the screen's one orange action. */
  lead: string | null;
}) {
  return (
    <>
      {cards.map((c) =>
        'approval' in c ? !approvals ? null : (
          <SignalCard
            key={c.approval.id}
            approval={c.approval}
            outcome={c.outcome}
            paused={paused}
            busy={!!approvals.busy[c.approval.id]}
            note={approvals.notes[c.approval.id]}
            primary={c.approval.id === lead}
            onApprove={() => void approvals.approve(c.approval)}
            onSkip={() => void approvals.skip(c.approval)}
            onDismiss={() => approvals.dismiss(c.approval.id)}
          />
        ) : !rebalances ? null : (
          <RebalanceCard
            key={c.rebalance.id}
            rebalance={c.rebalance}
            outcome={c.outcome}
            paused={paused}
            busy={!!rebalances.busy[c.rebalance.id]}
            note={rebalances.notes[c.rebalance.id]}
            primary={c.rebalance.id === lead}
            onApprove={() => void rebalances.approve(c.rebalance)}
            onSkip={() => void rebalances.skip(c.rebalance)}
            onDismiss={() => rebalances.dismiss(c.rebalance.id)}
          />
        ),
      )}
    </>
  );
}
