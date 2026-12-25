import type { StockRule } from '@osprey/shared';
import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useRun, useStockRebalances, useStockRules } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { RebalanceCard } from '../../components/RebalanceCard';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, Empty, Led, Loaded, ModeBadge, MoneyText, RealMoneyBadge, Row, Section, StaleNote } from '../../components/ui';
import { formatSignedUsd, formatUsd, formatWhen, readsAsLoss } from '../../lib/format';
import { isReal } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { useRebalanceActions } from '../home/useRebalanceActions';
import { sharesText } from '../trade/stocks';
import { formatDay, ruleBuys } from './logic';
import { StockRunMoney } from './MoneyCard';
import { MODE_NAMES, shared } from './parts';
import { EXAMPLE_USD, rulePicture } from './picture';
import { ValueSkeleton } from './skeletons';
import { AFTER_RULE_CHANGE } from './StockRuleNewScreen';
import { checkedText, deleteRuleText, openBuyTexts, ruleStatusText, stockRuleSummary, stoppedText } from './stockRules';
import { RulePicture, WhatItDoes } from './WhatItDoes';

/** A stock rule you made: its value and money (or your shares it watches), what it does, its holdings and open buys, a
 * trade waiting for you, Pause or Resume, and Delete. Its settings never change: delete it and make a new one. */
export function StockRuleScreen({ id }: { id: string }) {
  const nav = useNav();
  const rules = useStockRules();
  const found = rules.data?.find((r) => r.id === id);
  if (found) return <RulePage rule={found} stale={rules.error} />;
  return (
    <ScreenFrame title="Your stock rule">
      <Loaded q={rules} label="Loading your stock rule" skeleton={<ValueSkeleton />}>
        {() => <Empty title="We can’t find this rule" body="It may have been deleted a while ago. Your stock rules are under Strategies." action={{ label: 'Back', onPress: nav.back }} />}
      </Loaded>
    </ScreenFrame>
  );
}

function RulePage({ rule, stale }: { rule: StockRule; stale?: { message: string } }) {
  const nav = useNav();
  const { me } = useSession();
  const { run: call, busy } = useRun();
  const [deleting, setDeleting] = useState(false);
  const rebalances = useStockRebalances();
  const mine = useMemo(() => rebalances.data?.filter((r) => r.subscriptionId === rule.id) ?? [], [rebalances.data, rule.id]);
  const waiting = useMemo(() => mine.filter((r) => r.status === 'waiting'), [mine]);
  const actions = useRebalanceActions(waiting, me.accountId);
  const placing = mine.some((r) => r.status === 'placing');
  const buys = ruleBuys(rule.template);
  const stopped = rule.status === 'stopped';
  const paused = rule.status === 'paused';
  const status = ruleStatusText(rule, { allPaused: me.pause.paused, placing });
  const card = actions.cards[0];
  const value = rule.valueUsd;
  const held = rule.holdings.filter((h) => h.qty > 0);
  const change = value !== null ? formatSignedUsd(value - rule.allocationUsd) : null;
  const takeProfit = rule.params.takeProfitPct !== undefined;
  const picture = rulePicture(rule.template, rule.params, rule.allocationUsd || EXAMPLE_USD);
  let section = 0;
  const n = () => String(++section).padStart(2, '0');

  const setPaused = (p: boolean) =>
    call(() => api.updateStockRule(rule.id, { paused: p }), { invalidates: AFTER_RULE_CHANGE, success: p ? 'Rule paused' : 'Rule on again' });
  async function remove() {
    const done = await call(() => api.deleteStockRule(rule.id), { invalidates: AFTER_RULE_CHANGE, success: 'Rule deleted' });
    setDeleting(false);
    if (done) nav.back();
  }

  return (
    <ScreenFrame title={rule.name}>
      {stale ? <StaleNote error={stale} /> : null}
      <Section n={n()} title={buys && !stopped ? 'Value' : 'Status'} hint={<Hint id="stockRuleCheck" />} meta={isReal(rule.owner) ? <RealMoneyBadge /> : undefined}>
        <Card padded>
          <View style={shared.between}>
            <View style={[shared.head, shared.grow]}>
              <Led on={!stopped && !paused && !me.pause.paused} tint={color.accent} />
              <Text style={[text.label, shared.grow]}>{status}</Text>
            </View>
            {stopped ? null : <ModeBadge mode={rule.mode} />}
          </View>
          {!stopped && buys ? (
            <>
              {value !== null ? <MoneyText value={value} format={formatUsd} style={[text.cash, shared.gap12]} /> : <Text style={[text.heading, shared.gap12]}>No price right now</Text>}
              <Text style={[text.readout, shared.gap4]}>
                {change !== null ? (
                  <>
                    <Text style={readsAsLoss(change) ? shared.loss : shared.ink}>{change}</Text>
                    {` on the ${formatUsd(rule.allocationUsd)} you put in`}
                  </>
                ) : (
                  `${formatUsd(rule.allocationUsd)} put in`
                )}
              </Text>
            </>
          ) : null}
          {stopped ? null : <Text style={[text.body, shared.gap12]}>{checkedText(buys)}</Text>}
          <Text style={[text.fine, shared.gap12]}>
            {[`Made ${formatDay(rule.createdAt)}`, rule.lastTradeAt ? `last traded ${formatWhen(rule.lastTradeAt)}` : 'no trades yet', `runs in ${rule.ownerName}`].join(' · ')}
          </Text>
          {stopped ? (
            <Text style={[text.body, shared.gap8, shared.ink]}>
              {stoppedText(rule, buys)}
            </Text>
          ) : null}
        </Card>
      </Section>

      {!stopped && buys ? (
        <Section n={n()} title="Money">
          <StockRunMoney run={rule} />
        </Section>
      ) : null}

      <WhatItDoes
        summary={stockRuleSummary(rule.template, rule.symbols, rule.params)}
        picture={picture ? <RulePicture picture={picture} /> : undefined}
        style={styles.does}
      />

      {!stopped && held.length ? (
        <Section n={n()} title="Holdings">
          <Card style={styles.clip}>
            {held.map((h, i) => (
              <Row key={h.symbol} first={i === 0} label={h.symbol} detail={`${sharesText(h.qty)} shares`} value={h.valueUsd !== null ? formatUsd(h.valueUsd) : '—'} />
            ))}
          </Card>
        </Section>
      ) : null}

      {!stopped && !buys ? (
        <Section n={n()} title="Your shares it watches">
          <Card style={styles.clip}>
            {rule.symbols.map((symbol, i) => {
              const qty = rule.yourShares.find((s) => s.symbol === symbol)?.qty ?? 0;
              return <Row key={symbol} first={i === 0} label={symbol} value={qty > 0 ? `${sharesText(qty)} shares` : 'None now'} />;
            })}
          </Card>
          <Text style={[text.fine, shared.gap8]}>Your own shares only: never a stock mix’s or another rule’s. It sells nothing while you hold none.</Text>
        </Section>
      ) : null}

      {!stopped && buys ? (
        <Section n={n()} title="Open buys">
          {rule.lots.length ? (
            <Card style={styles.clip}>
              {openBuyTexts(rule).map((line, i) => (
                <View key={i} style={[styles.lot, i > 0 && styles.rule]}>
                  <Text style={text.body}>{line}</Text>
                </View>
              ))}
            </Card>
          ) : (
            <Card padded>
              <Text style={text.body}>{`No open buys. Each buy opens one; it is sold at the stop-loss${takeProfit ? ' or the take-profit' : ''}.`}</Text>
            </Card>
          )}
        </Section>
      ) : null}

      {card ? (
        <Section n={n()} title="Waiting for you">
          <RebalanceCard
            rebalance={card.rebalance}
            outcome={card.outcome}
            paused={me.pause.paused}
            busy={!!actions.busy[card.rebalance.id]}
            note={actions.notes[card.rebalance.id]}
            onApprove={() => void actions.approve(card.rebalance)}
            onSkip={() => void actions.skip(card.rebalance)}
            onDismiss={() => actions.dismiss(card.rebalance.id)}
          />
        </Section>
      ) : null}

      {!stopped ? (
        <Section n={n()} title="Pause or delete">
          <Card padded>
            <Text style={text.body}>
              {paused
                ? `Paused: it doesn’t look at prices, and ${buys ? 'its stop-losses don’t sell' : 'it doesn’t sell'}, until you resume.`
                : `Pause stops its looks at prices${buys ? ', and its stop-loss sales,' : ' and its sales'} until you resume. A trade waiting for your OK is skipped.`}
            </Text>
            <Text style={[text.fine, shared.gap4]}>{`How it trades: ${MODE_NAMES[rule.mode]}.`}</Text>
            <Button label={paused ? 'Resume' : 'Pause'} icon={paused ? 'play' : 'pause'} variant="secondary" onPress={() => void setPaused(!paused)} loading={busy && !deleting} style={shared.gap16} />
            <Button label="Delete this rule" accessibilityLabel={`Delete ${rule.name}`} variant="danger" onPress={() => setDeleting(true)} style={shared.gap16} />
            <Text style={[text.fine, shared.gap8]}>To change its settings, delete it and make a new one.</Text>
          </Card>
        </Section>
      ) : null}

      <ConfirmSheet
        visible={deleting}
        title={`Delete “${rule.name}”?`}
        body={deleteRuleText(rule, buys)}
        confirmLabel="Delete rule"
        cancelLabel="Keep rule"
        danger
        busy={busy}
        onCancel={() => setDeleting(false)}
        onConfirm={() => void remove()}
      />
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  lot: { paddingHorizontal: 16, paddingVertical: 12 },
  does: { marginTop: 16 },
});
