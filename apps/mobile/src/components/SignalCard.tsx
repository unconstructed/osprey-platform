import { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';

import { useLayout } from '../hooks/layout';
import { NATIVE_DRIVER, useFadeIn, useReducedMotion } from '../hooks/motion';
import { announce } from '../lib/announce';
import { formatCountdown, formatUsd } from '../lib/format';
import type { Fill } from '../lib/paper';
import { lastMinute, orderRef, windowLeft } from '../lib/signal';
import { SIGNAL, SIGNAL_CARD } from '../mock';
import type { SignalState } from '../state/session';
import { color, font, radius, text } from '../theme';
import { SuccessMark } from './Celebrate';
import { Icon } from './Icon';
import { Button, Card, TextButton } from './ui';

// One signal waiting for the person's yes or no. The signal is a sample; in Demo,
// Approve fills it at the live price with pretend money. Reviewing it (approve or
// skip) is what counts and gets the small celebration, never the buying. Skipping
// trades nothing, so it works everywhere: in Live, and while trading is paused.

export type { SignalState };

const ACTION = `${SIGNAL.direction === 'buy' ? 'Buy' : 'Sell'} ${formatUsd(SIGNAL_CARD.amountUsd, 0)} of ${SIGNAL.coin}`;

export function signalMeta(state: SignalState, paused: boolean): string {
  if (state !== 'waiting') return '0 waiting';
  return paused ? 'On hold' : '1 waiting';
}

type Props = {
  state: SignalState;
  secondsLeft: number;
  paused: boolean;
  /** The trade an approval made. */
  fill: Fill | null;
  /** Why this signal, from the market now. */
  why: string;
  /** Live: no trades yet, so Approve gives way to a note and a way to Demo. */
  live: boolean;
  /** Live prices are in, so Approve can fill. */
  priced: boolean;
  /** After an approval: what the account holds now. */
  bought: string | null;
  onApprove: () => void;
  onSkip: () => void;
  onReset: () => void;
  onSwitchToDemo: () => void;
  onSeeActivity: () => void;
  /** Resume trading (the same switch as Guardrails'), offered while paused. */
  onResume: () => void;
  /** The card's expected width, so its first frame already has the right layout. */
  cardWidth?: number;
};

export function SignalCard(props: Props) {
  const { state, live } = props;
  // Only a signal that closes here, in the same account, while this card watches, gets
  // the celebration (and is read out). Coming back to one reviewed earlier, or switching
  // between Live and Demo, just shows it done.
  const [seen, setSeen] = useState({ live, state, justClosed: false });
  if (seen.live !== live || seen.state !== state) {
    setSeen({ live, state, justClosed: seen.live === live && seen.state === 'waiting' && state !== 'waiting' });
  }
  const fade = useFadeIn(state);
  return (
    <Animated.View style={{ opacity: fade }}>
      {state === 'waiting' ? <Waiting {...props} /> : <Closed {...props} state={state} justClosed={seen.justClosed} />}
    </Animated.View>
  );
}

/** Narrower than this inside, the card puts Why in line, so nothing is cut. */
const TIGHT = 312;

function Waiting({ secondsLeft, paused, why, live, priced, onApprove, onSkip, onSwitchToDemo, onResume, cardWidth }: Props) {
  const hot = lastMinute(secondsLeft, paused);
  const { cardPad } = useLayout();
  // Measured once laid out; until then, worked out from the width it will have (less padding and border).
  const [measured, setMeasured] = useState(0);
  const inner = measured || (cardWidth ? cardWidth - 2 * cardPad - 2 : 0);
  const tight = inner > 0 && inner < TIGHT;
  const countdown = formatCountdown(secondsLeft);
  return (
    <Card padded style={styles.card}>
      <Hairline left={windowLeft(secondsLeft, SIGNAL_CARD.windowSecs)} hot={hot} />
      <View style={styles.top} onLayout={(e) => setMeasured(e.nativeEvent.layout.width)}>
        <View style={styles.source}>
          <Text style={[text.label, styles.name]} numberOfLines={1}>
            {SIGNAL_CARD.strategyName}
          </Text>
          <View style={styles.tag}>
            <Text style={[text.label, styles.tagText]}>Sample</Text>
          </View>
        </View>
        <View style={styles.timer} accessible accessibilityLabel={paused ? 'Paused' : `Expires in ${countdown}`}>
          {/* Orange on the icon and the hairline only: small orange text is too faint to read. */}
          <Icon name="clock" size={12} strokeWidth={2} color={hot ? color.accent : color.ink2} />
          {/* "13:55 left", never "Expires 13:55", which reads like a time of day. */}
          <Text style={[text.label, styles.tabular, hot && styles.hot]}>{paused ? 'Paused' : `${countdown} left`}</Text>
        </View>
      </View>
      <Text style={[text.title, styles.title]}>{ACTION}</Text>
      {tight ? (
        // Three lines here: the "Why" in front takes room the sentence needs.
        <Text style={[text.body, styles.whyInline]} numberOfLines={3}>
          <Text style={styles.whyKey}>{'Why  '}</Text>
          {why}
        </Text>
      ) : (
        <View style={styles.why}>
          <Text style={[styles.whyKey, styles.whyCol]}>Why</Text>
          <Text style={[text.body, styles.whyText]} numberOfLines={2}>
            {why}
          </Text>
        </View>
      )}
      {live ? (
        // WalletPrompt's "Log in with email" is this view's one orange button.
        <>
          <Button label="Skip signal" variant="ghost" onPress={onSkip} fit style={styles.gap16} />
          <View style={styles.noteRow}>
            <Text style={[text.readout, styles.ink]}>Live trades come later.</Text>
            <TextButton label="Switch to Demo" onPress={onSwitchToDemo} haptic="select" />
          </View>
        </>
      ) : (
        <>
          {/* Skip : Approve is 1 : 1.618, so the bigger target is the one that acts. */}
          <View style={styles.actions}>
            <Button label="Skip signal" variant="ghost" onPress={onSkip} style={styles.skip} />
            <Button
              label="Approve signal"
              icon="approve"
              variant="primary"
              onPress={onApprove}
              disabled={paused || !priced}
              style={styles.approve}
            />
          </View>
          {paused ? (
            // Why Approve is off, and the way back, right here (Guardrails may be a long scroll away).
            <View style={styles.noteRow}>
              <Text style={[text.readout, styles.ink]}>Trading is paused.</Text>
              <TextButton label="Resume trading" onPress={onResume} haptic="select" />
            </View>
          ) : !priced ? (
            <Text style={[text.readout, styles.note]}>Approve needs live prices</Text>
          ) : null}
        </>
      )}
    </Card>
  );
}

/** A 2 pt line along the card's top edge that runs down with the approval window. */
function Hairline({ left, hot }: { left: number; hot: boolean }) {
  const reduced = useReducedMotion();
  const [scale] = useState(() => new Animated.Value(left));
  useEffect(() => {
    if (reduced) {
      scale.setValue(left);
      return;
    }
    // Each second glides to the next, so the line drains smoothly.
    const a = Animated.timing(scale, { toValue: left, duration: 1000, easing: Easing.linear, useNativeDriver: NATIVE_DRIVER });
    a.start();
    return () => a.stop();
  }, [left, reduced, scale]);
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={[styles.hairline, hot ? styles.hairlineHot : styles.hairlineCalm, { transform: [{ scaleX: scale }] }]}
    />
  );
}

type ClosedCopy = { glyph: 'check' | 'dash'; title: string; body: string; meta: string | null };

function closedCopy(state: Exclude<SignalState, 'waiting'>, fill: Fill | null, bought: string | null, live: boolean): ClosedCopy {
  if (state === 'approved') {
    return {
      glyph: 'check',
      title: 'Signal reviewed: bought',
      body: bought ?? 'Bought with pretend money. It’s in Activity.',
      meta: fill ? `Order ${orderRef(fill.id)} · fee ${formatUsd(fill.fee)}` : null,
    };
  }
  if (state === 'skipped') {
    return { glyph: 'dash', title: 'Signal reviewed: skipped', body: `Nothing changed in your ${live ? 'Live' : 'Demo'} account.`, meta: null };
  }
  return { glyph: 'dash', title: 'Expired', body: 'Signals never run late, so nothing was bought.', meta: 'Signal closed · timed out' };
}

function Closed({
  state,
  fill,
  bought,
  live,
  justClosed,
  onReset,
  onSeeActivity,
}: Props & { state: Exclude<SignalState, 'waiting'>; justClosed: boolean }) {
  const copy = closedCopy(state, fill, bought, live);
  // Reviewing is the thing done: approved and skipped both get the mark. Running out of time doesn't.
  const play = justClosed && state !== 'expired';
  // Read out once, when it closes here. Decided on mount, like the mark.
  const [said] = useState(() => (justClosed ? `${copy.title}. ${copy.body}` : null));
  useEffect(() => {
    if (said) announce(said);
  }, [said]);
  return (
    <Card padded>
      <View style={styles.done}>
        <SuccessMark glyph={copy.glyph} play={play} haptic={play} />
        <View style={styles.doneText}>
          <Text style={text.heading} accessibilityRole="header">
            {copy.title}
          </Text>
          <Text style={[text.body, styles.doneBody]}>{copy.body}</Text>
          {copy.meta ? (
            <Text style={[text.label, styles.doneMeta]} numberOfLines={1}>
              {copy.meta}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={styles.links}>
        {state === 'approved' ? <TextButton label="See in Activity" onPress={onSeeActivity} /> : null}
        <TextButton label="Show signal again" onPress={onReset} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  // Clips the hairline to the card's rounded top edge.
  card: { overflow: 'hidden' },
  hairline: { position: 'absolute', top: 0, left: 0, right: 0, height: 2, transformOrigin: 'left' },
  hairlineCalm: { backgroundColor: color.ink2, opacity: 0.3 },
  hairlineHot: { backgroundColor: color.accent },
  // On the narrowest phones the timer wraps under the name rather than cutting it.
  top: { minHeight: 16, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 4 },
  source: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  name: { flexShrink: 1 },
  // The outline is drawn inside, so the tag stays 16 tall, like the line it sits on.
  tag: { boxShadow: `inset 0 0 0 1px ${color.borderStrong}`, borderRadius: radius.full, paddingHorizontal: 4 },
  tagText: { lineHeight: 16 },
  timer: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  tabular: { fontVariant: ['tabular-nums'] },
  hot: { fontFamily: font.monoMedium, color: color.ink },
  title: { marginTop: 16 },
  why: { flexDirection: 'row', gap: 8, marginTop: 8 },
  whyKey: { fontFamily: font.monoMedium, fontSize: 11, lineHeight: 24, letterSpacing: 0.88, textTransform: 'uppercase', color: color.ink },
  whyCol: { width: 32 },
  whyText: { flex: 1 },
  whyInline: { marginTop: 8 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 16 },
  // No side padding, so the widths follow the 1 : 1.618 ratio exactly.
  skip: { flex: 1, paddingHorizontal: 0 },
  approve: { flex: 1.618, paddingHorizontal: 0 },
  note: { marginTop: 8 },
  gap16: { marginTop: 16 },
  // The text button reaches 8 into the gap, so its label sits 16 from the note (or under it,
  // when wrapped). 8 above, so its tap area stays 8 clear of Skip and Approve.
  noteRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 16, marginTop: 8 },
  ink: { color: color.ink },
  done: { flexDirection: 'row', gap: 16, alignItems: 'flex-start' },
  doneText: { flex: 1 },
  doneBody: { marginTop: 4 },
  doneMeta: { marginTop: 8 },
  // The text buttons line up with the words above them, 16 apart.
  // Wrapped onto two lines, the targets keep 8 between them.
  links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 32, rowGap: 8, marginTop: 8, marginBottom: -8, marginLeft: 56 },
});
