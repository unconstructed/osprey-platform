import type { Approval } from '@osprey/shared';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { formatCountdown, formatPrice, formatQty, formatUsd } from '../lib/format';
import { amountChange, approvalTitle, secondsLeft, type Outcome } from '../screens/home/approvalCards';
import { color, font, text } from '../theme';
import { Icon, type IconName } from './Icon';
import { Button, Card, PRETEND_TRADE } from './ui';

// One suggested trade waiting for the person's yes or no (an approval from the API), with a countdown to its
// expiry. After a decision it shows what happened: the fill, a skip, or why nothing was traded.

type Closed = { icon: IconName; title: string; body: string; meta: string };

function closedView(approval: Approval, outcome: Outcome | null): Closed {
  if (outcome?.kind === 'approved') {
    const f = outcome.fill;
    const changed = amountChange(approval, f);
    return {
      icon: 'check',
      title: f.side === 'buy' ? 'Bought' : 'Sold',
      body: `${formatQty(f.qty)} ${f.coin} at ${formatPrice(f.price)}. ${changed ? `${changed} ` : ''}${PRETEND_TRADE}.`,
      meta: `${formatUsd(f.usd)} · fee ${formatUsd(f.fee)} · in Activity`,
    };
  }
  if (outcome?.kind === 'skipped') return { icon: 'dash', title: 'Skipped', body: 'Nothing was traded.', meta: approval.sourceName };
  if (outcome?.kind === 'failed') return { icon: 'dash', title: 'Not traded', body: outcome.message, meta: approval.sourceName };
  return { icon: 'dash', title: 'Expired', body: 'Suggestions never run late, so nothing was traded.', meta: approval.sourceName };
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
}) {
  const now = useNow(outcome === null);
  const left = secondsLeft(approval, now);

  if (outcome !== null || left === 0) {
    const closed = closedView(approval, outcome);
    return (
      <Card padded>
        <View style={styles.done}>
          <View style={styles.doneIcon}>
            <Icon name={closed.icon} color={color.accent} />
          </View>
          <View style={styles.doneText}>
            <Text style={[text.heading, styles.doneTitle]}>{closed.title}</Text>
            <Text style={[text.body, styles.doneBody]}>{closed.body}</Text>
            <Text style={[text.label, styles.doneMeta]}>{closed.meta}</Text>
          </View>
        </View>
        {outcome !== null ? (
          <Pressable onPress={onDismiss} accessibilityRole="button" style={styles.textButton}>
            <Text style={styles.textButtonText}>Done</Text>
          </Pressable>
        ) : null}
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
        Pretend money, filled at the live price once you approve.
      </Text>
      {/* Skip : Approve is 1 : 1.618, so the bigger target is the one that acts. */}
      <View style={styles.actions}>
        <Button label="Skip" variant="ghost" onPress={onSkip} disabled={busy} style={styles.skip} />
        <Button
          label="Approve"
          icon="approve"
          variant="primary"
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
  whyKey: { width: 32, fontFamily: font.monoMedium, fontSize: 10, lineHeight: 24, letterSpacing: 0.8, textTransform: 'uppercase', color: color.ink },
  whyText: { flex: 1 },
  fine: { marginTop: 8 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 16 },
  // No side padding, so the widths follow the 1 : 1.618 ratio exactly.
  skip: { flex: 1, paddingHorizontal: 0 },
  approve: { flex: 1.618, paddingHorizontal: 0 },
  done: { flexDirection: 'row', gap: 16, alignItems: 'flex-start' },
  doneIcon: { width: 40, height: 40, borderRadius: 20, backgroundColor: color.ink, alignItems: 'center', justifyContent: 'center' },
  doneText: { flex: 1 },
  doneTitle: { marginTop: 8 },
  doneBody: { marginTop: 4 },
  doneMeta: { marginTop: 8 },
  note: { marginTop: 8 },
  textButton: { height: 44, marginTop: 8, marginBottom: -8, marginLeft: 56, alignSelf: 'flex-start', justifyContent: 'center' },
  textButtonText: {
    fontFamily: font.monoMedium,
    fontSize: 10,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    textDecorationLine: 'underline',
    color: color.ink,
  },
});
