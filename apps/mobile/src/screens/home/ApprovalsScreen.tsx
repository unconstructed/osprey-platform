import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { usePendingApprovals, useWaitingRebalances } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Empty, Led, Loaded, Meta, Section } from '../../components/ui';
import { useReducedMotion } from '../../hooks/motion';
import { usePullToRefresh } from '../../hooks/refresh';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color } from '../../theme';
import { allCards, leadId } from './approvalCards';
import { ApprovalSkeleton } from './skeletons';
import { useApprovalActions } from './useApprovalActions';
import { useRebalanceActions } from './useRebalanceActions';
import { WaitingCards } from './WaitingCards';

/** Every approval waiting for a yes or no: crypto trades and stock mixes' rebalances. Other tabs push it too. */
export function ApprovalsScreen() {
  const { me } = useSession();
  const { push } = useNav();
  const still = useReducedMotion();
  const approvals = usePendingApprovals();
  const actions = useApprovalActions(approvals.data, me.accountId);
  const rebalances = useWaitingRebalances();
  const stockActions = useRebalanceActions(rebalances.data, me.accountId);
  const refresh = usePullToRefresh(
    () => {
      void approvals.refresh();
      void rebalances.refresh();
    },
    approvals.refreshing || rebalances.refreshing,
  );
  const paused = me.pause.paused;
  const waiting = (approvals.data?.length ?? 0) + (rebalances.data?.length ?? 0);
  const cards = useMemo(() => allCards(actions.cards, stockActions.cards), [actions.cards, stockActions.cards]);
  const lead = leadId(cards);
  // Once something has been decided here, an empty list is a finish, not a first visit.
  const [decidedHere, setDecidedHere] = useState(false);
  if (!decidedHere && cards.some((c) => c.outcome !== null)) setDecidedHere(true);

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
            cards.length === 0 ? (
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
                <WaitingCards cards={cards} approvals={actions} rebalances={stockActions} paused={paused} lead={lead} />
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
