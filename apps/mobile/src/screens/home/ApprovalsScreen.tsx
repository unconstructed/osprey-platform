import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { usePendingApprovals } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { SignalCard } from '../../components/SignalCard';
import { Empty, Led, Loaded, Meta, Section } from '../../components/ui';
import { useReducedMotion } from '../../hooks/motion';
import { usePullToRefresh } from '../../hooks/refresh';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color } from '../../theme';
import { leadId } from './approvalCards';
import { ApprovalSkeleton } from './skeletons';
import { useApprovalActions } from './useApprovalActions';

/** Every approval waiting for a yes or no. Other tabs push it too. */
export function ApprovalsScreen() {
  const { me } = useSession();
  const { push } = useNav();
  const still = useReducedMotion();
  const approvals = usePendingApprovals();
  const actions = useApprovalActions(approvals.data, me.accountId);
  const refresh = usePullToRefresh(() => void approvals.refresh(), approvals.refreshing);
  const paused = me.pause.paused;
  const waiting = approvals.data?.length ?? 0;
  const lead = leadId(actions.cards);
  // Once something has been decided here, an empty list is a finish, not a first visit.
  const [decidedHere, setDecidedHere] = useState(false);
  if (!decidedHere && actions.cards.some((c) => c.outcome !== null)) setDecidedHere(true);

  return (
    <ScreenFrame title="Approvals" refresh={refresh}>
      <Section
        n="01"
        title="Waiting for you"
        meta={
          approvals.data ? (
            <Meta led={<Led on={waiting > 0 && !paused} tint={color.ink} blink still={still} />}>{paused && waiting > 0 ? 'On hold' : `${waiting} waiting`}</Meta>
          ) : undefined
        }
      >
        <Loaded q={approvals} label="Loading approvals" skeleton={<ApprovalSkeleton />}>
          {() =>
            actions.cards.length === 0 ? (
              decidedHere ? (
                <Empty icon="check" title="All caught up" body="Nothing else waits for your yes or no. New suggestions show up here and in your inbox." />
              ) : (
                <Empty
                  icon="approve"
                  title="Nothing to approve"
                  body="Anything set to Approve each trade asks here first. Each suggestion expires if you don't answer in time."
                  action={{ label: 'See strategies', onPress: () => push({ name: 'strategies' }) }}
                />
              )
            ) : (
              <View style={styles.stack}>
                {actions.cards.map((c) => (
                  <SignalCard
                    key={c.approval.id}
                    approval={c.approval}
                    outcome={c.outcome}
                    paused={paused}
                    busy={!!actions.busy[c.approval.id]}
                    note={actions.notes[c.approval.id]}
                    primary={c.approval.id === lead}
                    onApprove={() => void actions.approve(c.approval)}
                    onSkip={() => void actions.skip(c.approval)}
                    onDismiss={() => actions.dismiss(c.approval.id)}
                  />
                ))}
              </View>
            )
          }
        </Loaded>
      </Section>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
});
