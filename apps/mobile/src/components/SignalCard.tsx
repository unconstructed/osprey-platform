import type { Approval } from '@osprey/shared';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { formatCountdown, formatPrice, formatQty, formatUsd } from '../lib/format';
import { amountChange, approvalTitle, secondsLeft, type Outcome } from '../screens/home/approvalCards';
import { color, font, text } from '../theme';
import { SuccessMark } from './Celebrate';
import { Icon } from './Icon';
import { useSession } from '../state/session';
import { Appear, Button, Card, PRETEND_TRADE, TextButton } from './ui';

// One suggested trade waiting for the person's yes or no (an approval from the API), with a countdown to its
// expiry. After a decision it shows what happened: the fill, a skip, or why nothing was traded.

type Closed = { glyph: 'check' | 'dash'; title: string; body: string; meta: string };

function closedView(approval: Approval, outcome: Outcome | null, real: boolean): Closed {
  if (outcome?.kind === 'approved') {
    const f = outcome.fill;
    const changed = amountChange(approval, f);
    return {
      glyph: 'check',
      title: f.side === 'buy' ? 'Bought' : 'Sold',
      body: `${formatQty(f.qty)} ${f.coin} at ${formatPrice(f.price)}. ${changed ? `${changed} ` : ''}${real ? 'Recorded on Base.' : `${PRETEND_TRADE}.`}`,
      meta: `${formatUsd(f.usd)} · fee ${formatUsd(f.fee)} · in Activity`,
    };
  }
  if (outcome?.kind === 'sending') {
    return {
      glyph: 'check',
      title: 'Sending',
      body: "Approved. The swap is on its way to Base, signed by Osprey's key. Activity shows it once it's done, or why not.",
      meta: `${formatUsd(outcome.swap.usd)} · ${approval.sourceName}`,
    };
  }
  if (outcome?.kind === 'skipped') return { glyph: 'dash', title: 'Skipped', body: 'Nothing was traded.', meta: approval.sourceName };
  if (outcome?.kind === 'failed') return { glyph: 'dash', title: 'Not traded', body: outcome.message, meta: approval.sourceName };
  return { glyph: 'dash', title: 'Expired', body: 'Suggestions never run late, so nothing was traded.', meta: approval.sourceName };
}

/** A clock that ticks every second while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

export function SignalCard({
  approval,
  outcome,
  paused,
  busy,
  note,
  onApprove,
  onSkip,
  onDismiss,
  primary = true,
}: {
  approval: Approval;
  /** Set once decided on this screen. */
  outcome: Outcome | null;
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
  const narrow = useWindowDimensions().width < 340;
  const real = useSession().mode === 'real';
  const now = useNow(outcome === null);
  const left = secondsLeft(approval, now);

  if (outcome !== null || left === 0) {
    const closed = closedView(approval, outcome, real);
    // A trade you approved here draws its check with a light tap you can feel; the rest just show.
    const filled = outcome?.kind === 'approved';
    return (
      <Card padded>
        <View style={styles.done} accessibilityLiveRegion="polite" aria-live="polite">
          <SuccessMark glyph={closed.glyph} play={outcome !== null} haptic={filled} />
          <Appear style={styles.doneText}>
            <Text style={[text.heading, styles.doneTitle]}>{closed.title}</Text>
            <Text style={[text.body, styles.doneBody]}>{closed.body}</Text>
            <Text style={[text.label, styles.doneMeta]}>{closed.meta}</Text>
          </Appear>
        </View>
        {outcome !== null ? <TextButton label="Done" onPress={onDismiss} style={styles.dismiss} /> : null}
      </Card>
    );
  }

  const approveReason = paused ? 'Trading is paused. Resume it under Guardrails to approve.' : null;
  return (
    <Card padded>
      <View style={styles.top}>
        <Text style={[text.label, styles.source]} numberOfLines={2}>
          {approval.sourceName}
        </Text>
        <View style={styles.timer} accessible accessibilityLabel={`Expires in ${Math.ceil(left / 60)} minutes`}>
          <Icon name="clock" size={12} strokeWidth={2} color={color.ink2} />
          <Text style={text.label}>{`${formatCountdown(left)} left`}</Text>
        </View>
      </View>
      <Text style={[text.title, styles.title]}>{approvalTitle(approval)}</Text>
      <View style={styles.why}>
        <Text style={styles.whyKey}>Why</Text>
        <Text style={[text.body, styles.whyText]}>{approval.why}</Text>
      </View>
      <Text style={[text.fine, styles.fine]}>
        {approval.priceAtDecision !== null ? `Suggested at ${formatPrice(approval.priceAtDecision)}. ` : ''}
        {real ? "Real money: a swap on Base, signed by Osprey's key once you approve." : 'Pretend money, filled at the live price once you approve.'}
      </Text>
      {/* Skip : Approve is 1 : 1.618, so the bigger target is the one that acts. Under 340 wide "Skip trade" won't fit. */}
      <View style={styles.actions}>
        <Button label={narrow ? 'Skip' : 'Skip trade'} accessibilityLabel="Skip trade" variant="secondary" onPress={onSkip} disabled={busy} style={styles.skip} />
        <Button
          label="Approve trade"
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
  top: { minHeight: 16, flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 },
  source: { flex: 1 },
  timer: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { marginTop: 16 },
  why: { flexDirection: 'row', gap: 8, marginTop: 8 },
  whyKey: { width: 36, fontFamily: font.monoMedium, fontSize: 11, lineHeight: 24, letterSpacing: 0.88, textTransform: 'uppercase', color: color.ink },
  whyText: { flex: 1 },
  fine: { marginTop: 8 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 16 },
  // No side padding, so the widths follow the 1 : 1.618 ratio exactly.
  skip: { flex: 1 },
  approve: { flex: 1.618 },
  done: { flexDirection: 'row', gap: 16, alignItems: 'flex-start' },
  doneText: { flex: 1 },
  doneTitle: { marginTop: 8 },
  doneBody: { marginTop: 4 },
  doneMeta: { marginTop: 8 },
  note: { marginTop: 8 },
  // Lined up with the text, clear of the mark.
  dismiss: { marginTop: 8, marginBottom: -8, marginLeft: 48 },
});
