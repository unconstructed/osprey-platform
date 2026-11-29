import { Pressable, StyleSheet, Text, View } from 'react-native';

import { formatCountdown, formatPrice, formatQty, formatUsd } from '../lib/format';
import type { Fill } from '../lib/paper';
import { SIGNAL, SIGNAL_CARD } from '../mock';
import { color, font, text } from '../theme';
import { Icon, type IconName } from './Icon';
import { Button, Card } from './ui';

// One signal waiting for the user's yes or no. The signal is a sample; in Demo,
// Approve fills it at the live price with pretend money.

export type SignalState = 'waiting' | 'approved' | 'skipped' | 'expired';

const amount = formatUsd(SIGNAL_CARD.amountUsd, 0);

type Closed = { icon: IconName; title: string; body: string; meta: string };

function closedView(state: Exclude<SignalState, 'waiting'>, fill: Fill | null): Closed {
  if (state === 'approved' && fill) {
    return {
      icon: 'check',
      title: 'Bought',
      body: `${formatQty(fill.qty)} ${fill.coin} at ${formatPrice(fill.price)}, with pretend money. It's in Activity.`,
      meta: `Order ${fill.id.slice(-6)} · market · ${formatUsd(fill.usd)} · fee ${formatUsd(fill.fee)}`,
    };
  }
  if (state === 'skipped') {
    return { icon: 'dash', title: 'Skipped', body: `${SIGNAL_CARD.strategyName} will wait for the next dip.`, meta: 'Signal closed · nothing bought' };
  }
  return { icon: 'dash', title: 'Expired', body: 'Signals never run late, so nothing was bought.', meta: 'Signal closed · timed out' };
}

export function signalMeta(state: SignalState, paused: boolean): string {
  if (state !== 'waiting') return '0 waiting';
  return paused ? 'On hold' : '1 waiting';
}

export function SignalCard({
  state,
  secondsLeft,
  paused,
  fill,
  note,
  blocked,
  onApprove,
  onSkip,
  onReset,
}: {
  state: SignalState;
  secondsLeft: number;
  paused: boolean;
  /** The trade an approval made. */
  fill: Fill | null;
  /** Why the last approval did nothing, or why Approve is off. */
  note: string | null;
  /** True when Approve can't trade here (Live, for now). */
  blocked: boolean;
  onApprove: () => void;
  onSkip: () => void;
  onReset: () => void;
}) {
  if (state !== 'waiting') {
    const closed = closedView(state, fill);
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
        <Pressable onPress={onReset} accessibilityRole="button" style={styles.textButton}>
          <Text style={styles.textButtonText}>Show the signal again</Text>
        </Pressable>
      </Card>
    );
  }

  return (
    <Card padded>
      <View style={styles.top}>
        <Text style={text.label}>{SIGNAL_CARD.strategyName}</Text>
        <View style={styles.timer}>
          <Icon name="clock" size={12} strokeWidth={2} color={color.ink2} />
          <Text style={text.label}>{paused ? 'Paused' : `Expires ${formatCountdown(secondsLeft)}`}</Text>
        </View>
      </View>
      <Text style={[text.title, styles.title]}>
        {SIGNAL.direction === 'buy' ? 'Buy' : 'Sell'} {amount} of {SIGNAL.coin}
      </Text>
      <View style={styles.why}>
        <Text style={styles.whyKey}>Why</Text>
        <Text style={[text.body, styles.whyText]}>{SIGNAL.reason}</Text>
      </View>
      {/* Skip : Approve is 1 : 1.618, so the bigger target is the one that acts. */}
      <View style={styles.actions}>
        <Button label="Skip" variant="ghost" onPress={onSkip} disabled={paused} style={styles.skip} />
        <Button label="Approve" icon="approve" variant="primary" onPress={onApprove} disabled={paused || blocked} style={styles.approve} />
      </View>
      {note ? <Text style={[text.fine, styles.note]}>{note}</Text> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  top: { height: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  timer: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { marginTop: 16 },
  why: { flexDirection: 'row', gap: 8, marginTop: 8 },
  whyKey: { width: 32, fontFamily: font.monoMedium, fontSize: 10, lineHeight: 24, letterSpacing: 0.8, textTransform: 'uppercase', color: color.ink },
  whyText: { flex: 1 },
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
