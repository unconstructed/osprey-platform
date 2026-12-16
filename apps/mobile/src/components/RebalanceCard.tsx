import type { StockRebalance } from '@osprey/shared';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { isReal } from '../lib/realMoney';
import type { RebalanceOutcome } from '../screens/home/approvalCards';
import { PrintedTag } from '../screens/strategies/parts';
import { approvedView, approveByText, askAgainText, expiredText, legStatusText, legText, rebalanceTitle } from '../screens/strategies/stockMixes';
import { color, font, text } from '../theme';
import { SuccessMark } from './Celebrate';
import { Appear, Button, Card, RealMoneyBadge, TextButton } from './ui';

// A stock mix's rebalance, or a stock rule's trades (kind 'rule'), waiting for the person's OK: several trades at once,
// sells first, then buys when the sells have filled. Shown with the crypto approvals (SignalCard) on Home and in
// Approvals, with a STOCKS tag. After a decision it shows what happened. It waits until 15 minutes before the close
// (expiresAt). A run on the owner's real-money account (owner "real") says REAL MONEY beside the tag and never "paper".

type Closed = { glyph: 'check' | 'dash'; title: string; body: string; meta: string; haptic: boolean };

function closedView(rb: StockRebalance, outcome: RebalanceOutcome | null): Closed {
  if (outcome?.kind === 'approved') return { ...approvedView(outcome.rebalance), meta: `${rb.mixName} · ${isReal(rb.owner) ? 'Real money at Alpaca' : 'Alpaca paper'}` };
  const meta = rb.mixName;
  if (outcome?.kind === 'skipped') return { glyph: 'dash', title: 'Skipped', body: `Nothing was traded. ${askAgainText(rb)}`, meta, haptic: false };
  if (outcome?.kind === 'failed') return { glyph: 'dash', title: 'Not traded', body: outcome.message, meta, haptic: false };
  return { glyph: 'dash', title: 'Expired', body: `Nothing was traded. ${expiredText(rb)}`, meta, haptic: false };
}

/** A clock that ticks every 30 seconds while `on`: enough for an expiry hours away. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

export function RebalanceCard({
  rebalance: rb,
  outcome,
  paused,
  busy,
  note,
  onApprove,
  onSkip,
  onDismiss,
  primary = true,
}: {
  rebalance: StockRebalance;
  /** Set once decided on this screen. */
  outcome: RebalanceOutcome | null;
  /** Everything is paused: approving would be refused. */
  paused: boolean;
  busy: boolean;
  /** Why the last try did nothing; the card stays open. */
  note?: string;
  onApprove: () => void;
  onSkip: () => void;
  onDismiss: () => void;
  /** The screen's one orange action. In a list only the first waiting card's Approve is; the rest are ink. */
  primary?: boolean;
}) {
  const now = useNow(outcome === null);
  const expired = Date.parse(rb.expiresAt) <= now;

  if (outcome !== null || expired) {
    const closed = closedView(rb, outcome);
    const approved = outcome?.kind === 'approved';
    return (
      <Card padded>
        <View style={styles.done} accessibilityLiveRegion="polite" aria-live="polite">
          <SuccessMark glyph={closed.glyph} play={outcome !== null} haptic={closed.haptic} />
          <Appear style={styles.doneText}>
            <Text style={[text.heading, styles.doneTitle]}>{closed.title}</Text>
            <Text style={[text.body, styles.doneBody]}>{closed.body}</Text>
            {approved && outcome.rebalance.legs.length ? (
              <View style={styles.doneLegs}>
                {outcome.rebalance.legs.map((leg, i) => (
                  <Text key={`${leg.symbol}${leg.side}${i}`} style={text.fine}>{`${legText(leg)}: ${legStatusText(leg).toLowerCase()}`}</Text>
                ))}
              </View>
            ) : null}
            <Text style={[text.label, styles.doneMeta]}>{closed.meta}</Text>
          </Appear>
        </View>
        {outcome !== null ? <TextButton label="Done" onPress={onDismiss} style={styles.dismiss} /> : null}
      </Card>
    );
  }

  // Sells go first, so they're listed first.
  const legs = [...rb.legs].sort((a, b) => (a.side === b.side ? 0 : a.side === 'sell' ? -1 : 1));
  const approveReason = paused ? 'Trading is paused. Resume it under Guardrails to approve.' : null;
  const real = isReal(rb.owner);
  return (
    <Card padded>
      <View style={styles.top}>
        <View style={styles.tags}>
          <PrintedTag label="Stocks" />
          {real ? <RealMoneyBadge /> : null}
        </View>
        <Text style={[text.label, styles.source]} numberOfLines={1}>
          {legs.length === 1 ? '1 trade' : `${legs.length} trades`}
        </Text>
      </View>
      <Text style={[text.title, styles.title]}>{rebalanceTitle(rb)}</Text>
      <View style={styles.why}>
        <Text style={styles.whyKey}>Why</Text>
        <Text style={[text.body, styles.whyText]}>{rb.why}</Text>
      </View>
      <View style={styles.legs}>
        {legs.map((leg, i) => (
          <View key={`${leg.symbol}${leg.side}${i}`} style={styles.leg}>
            <Text style={[text.readout, styles.bullet]}>·</Text>
            <Text style={[text.body, styles.grow]}>{legText(leg)}</Text>
          </View>
        ))}
      </View>
      {rb.statusReason ? <Text style={[text.body, styles.fine, styles.ink]}>{rb.statusReason}</Text> : null}
      <Text style={[text.fine, styles.fine]}>{`${approveByText(rb.expiresAt, new Date(now), rb.legs)} ${real ? 'Real money, in your real-money account at Alpaca.' : 'Pretend money at real prices, in Alpaca paper.'}`}</Text>
      {/* Skip : Approve is 1 : 1.618, so the bigger target is the one that acts. */}
      <View style={styles.actions}>
        <Button label="Skip" accessibilityLabel={`Skip: ${rebalanceTitle(rb)}`} variant="secondary" onPress={onSkip} disabled={busy} style={styles.skip} />
        <Button
          label="Approve"
          accessibilityLabel={`Approve${real ? ' with real money' : ''}: ${rebalanceTitle(rb)}`}
          icon="approve"
          variant={primary ? 'primary' : 'ink'}
          onPress={onApprove}
          loading={busy}
          disabled={!!approveReason}
          style={styles.approve}
        />
      </View>
      {approveReason || note ? <Text style={[text.fine, styles.note]}>{note ?? approveReason}</Text> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  top: { minHeight: 24, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  tags: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  source: { flexShrink: 1 },
  title: { marginTop: 16 },
  why: { flexDirection: 'row', gap: 8, marginTop: 8 },
  whyKey: { width: 36, fontFamily: font.monoMedium, fontSize: 11, lineHeight: 24, letterSpacing: 0.88, textTransform: 'uppercase', color: color.ink },
  whyText: { flex: 1 },
  legs: { marginTop: 12, gap: 4 },
  leg: { flexDirection: 'row', gap: 8 },
  bullet: { width: 36, paddingTop: 4 },
  grow: { flex: 1 },
  fine: { marginTop: 8 },
  ink: { color: color.ink },
  actions: { flexDirection: 'row', gap: 8, marginTop: 16 },
  skip: { flex: 1 },
  approve: { flex: 1.618 },
  done: { flexDirection: 'row', gap: 16, alignItems: 'flex-start' },
  doneText: { flex: 1 },
  doneTitle: { marginTop: 8 },
  doneBody: { marginTop: 4 },
  doneLegs: { marginTop: 8, gap: 2 },
  doneMeta: { marginTop: 8 },
  note: { marginTop: 8 },
  dismiss: { marginTop: 8, marginBottom: -8, marginLeft: 48 },
});
