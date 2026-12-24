import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import { useStockAccount, useStockRules, useStockSubscriptions, useWaitingRebalances } from '../../api/hooks';
import { GuardrailsCard } from '../../components/GuardrailsCard';
import { Hint } from '../../components/Hint';
import { MoneyBadge } from '../../components/Money';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Card, Empty, Led, Loaded, Meta, Row, Section } from '../../components/ui';
import { useReducedMotion } from '../../hooks/motion';
import { usePullToRefresh } from '../../hooks/refresh';
import { formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color } from '../../theme';
import { MoneySkeleton } from '../trade/parts';
import { StockMoneyCard, StocksOff } from '../trade/StocksPanel';
import { stocksBlocked } from '../trade/stocks';
import { allCards, leadId } from './approvalCards';
import { ApprovalSkeleton, RowsSkeleton } from './skeletons';
import { useRebalanceActions } from './useRebalanceActions';
import { WaitingCards } from './WaitingCards';

/** Home on the Stocks side: your Alpaca account's money and holdings, trades waiting for you, what runs, guardrails. */
export function StocksHome() {
  const { me } = useSession();
  const { push } = useNav();
  const still = useReducedMotion();
  const account = useStockAccount();
  const waiting = useWaitingRebalances();
  const mixes = useStockSubscriptions();
  const rules = useStockRules();
  const actions = useRebalanceActions(waiting.data, me.accountId);
  const cards = useMemo(() => allCards([], actions.cards), [actions.cards]);
  const paused = me.pause.paused;
  const queries = [account, waiting, mixes, rules];
  const refresh = usePullToRefresh(() => queries.forEach((q) => void q.refresh()), queries.some((q) => q.refreshing));
  const nWaiting = waiting.data?.length ?? 0;
  const liveMixes = mixes.data?.filter((m) => m.status !== 'stopped') ?? [];
  const liveRules = rules.data?.filter((r) => r.status !== 'stopped') ?? [];

  if (stocksBlocked(account.error)) {
    return (
      <ScreenFrame title="Home" refresh={refresh}>
        <Section n="01" title="Your stocks">
          <StocksOff />
        </Section>
      </ScreenFrame>
    );
  }
  return (
    <ScreenFrame title="Home" refresh={refresh}>
      <Section n="01" title="Your stocks" meta={<MoneyBadge />}>
        <Loaded q={account} label="Loading your stock account" skeleton={<MoneySkeleton />}>
          {(a) => <StockMoneyCard account={a} />}
        </Loaded>
      </Section>

      <Section
        n="02"
        title="Approvals"
        hint={<Hint id="approvals" />}
        meta={waiting.data ? <Meta led={<Led on={nWaiting > 0 && !paused} tint={color.ink} blink still={still} />}>{paused && nWaiting > 0 ? 'On hold' : `${nWaiting} waiting`}</Meta> : undefined}
      >
        <Loaded q={waiting} label="Loading approvals" skeleton={<ApprovalSkeleton />}>
          {() =>
            cards.length === 0 ? (
              <Empty title="Nothing to approve" body="Mixes and rules set to Approve each trade ask here first, for your yes or no." />
            ) : (
              <View style={styles.stack}>
                <WaitingCards cards={cards} rebalances={actions} paused={paused} lead={leadId(cards)} />
              </View>
            )
          }
        </Loaded>
      </Section>

      <Section n="03" title="Mixes and rules">
        <Loaded q={mixes} label="Loading your stock mixes" skeleton={<RowsSkeleton label="Loading your stock mixes" rows={2} />}>
          {() =>
            liveMixes.length + liveRules.length === 0 ? (
              <Empty title="Nothing running yet" body="Start a stock mix or a rule with part of your stock cash." action={{ label: 'Pick a mix', onPress: () => push({ name: 'strategies' }) }} />
            ) : (
              <Card style={styles.clip}>
                {liveMixes.map((m, i) => (
                  <Row key={m.id} first={i === 0} label={m.name} detail={m.status === 'paused' ? 'Mix, paused' : 'Mix'} value={formatUsd(m.valueUsd ?? m.allocationUsd)} onPress={() => push({ name: 'stockRun', id: m.id })} />
                ))}
                {liveRules.map((r, i) => (
                  <Row key={r.id} first={i === 0 && liveMixes.length === 0} label={r.name} detail={r.status === 'paused' ? 'Rule, paused' : 'Rule'} onPress={() => push({ name: 'stockRule', id: r.id })} />
                ))}
              </Card>
            )
          }
        </Loaded>
      </Section>

      <Section n="04" title="Guardrails" meta={<Meta led={<Led on={!paused} tint={paused ? color.loss : color.accent} />}>{paused ? 'Paused' : 'Armed'}</Meta>}>
        <GuardrailsCard me={me} stocks />
      </Section>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  clip: { overflow: 'hidden' },
});
