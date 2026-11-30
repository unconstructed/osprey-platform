import { StyleSheet, View } from 'react-native';

import { usePendingApprovals } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { SignalCard } from '../../components/SignalCard';
import { Empty, Led, Loaded, Meta, Section } from '../../components/ui';
import { useReducedMotion } from '../../hooks/motion';
import { useSession } from '../../state/session';
import { useApprovalActions } from './useApprovalActions';

/** Every approval waiting for a yes or no. Other tabs push it too. */
export function ApprovalsScreen() {
  const { me } = useSession();
  const still = useReducedMotion();
  const approvals = usePendingApprovals();
  const actions = useApprovalActions(approvals.data, me.accountId);
  const paused = me.pause.paused;
  const waiting = approvals.data?.length ?? 0;
  return (
    <ScreenFrame title="Approvals">
      <Section
        n="01"
        title="Waiting for you"
        meta={<Meta led={<Led on={waiting > 0 && !paused} blink still={still} />}>{paused && waiting > 0 ? 'On hold' : `${waiting} waiting`}</Meta>}
      >
        <Loaded q={approvals} label="Loading approvals">
          {() =>
            actions.cards.length === 0 ? (
              <Empty
                title="Nothing to approve"
                body="When a strategy, rule or the mix set to Approve each trade suggests a trade, it waits here for your yes or no. Each one expires if you don't answer in time."
              />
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
