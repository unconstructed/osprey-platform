import { COIN_NAMES, type TradeCoin } from '@osprey/shared';
import { useRef, useState, type ComponentRef } from 'react';
import { Animated, StyleSheet, Text, TextInput, View } from 'react-native';

import { useLayout } from '../hooks/layout';
import { useFadeIn } from '../hooks/motion';
import { usePriceHealth, type PriceHealth } from '../hooks/prices';
import { announce } from '../lib/announce';
import { change24hPct } from '../lib/coinbase';
import { formatUsd } from '../lib/format';
import { haptics } from '../lib/haptics';
import {
  amountForSide,
  FEE_PCT,
  filledCopy,
  maxAmount,
  orderLabel,
  parseAmount,
  receiptLines,
  sanitizeAmount,
  validateOrder,
} from '../lib/order';
import type { Fill, Side } from '../lib/paper';
import { useDemo } from '../state/demo';
import { STALE_MS, usePrices } from '../state/prices';
import { useSession } from '../state/session';
import { color, font, radius, text } from '../theme';
import { SuccessMark } from './Celebrate';
import { ChangeText, PriceTag } from './CoinList';
import { Field } from './Field';
import { Sheet } from './Sheet';
import { Notice } from './StateView';
import { Button, Segmented, Tap, TextButton } from './ui';

// Buy or sell one coin with pretend money at the live price: a bottom sheet on
// phones, a right-hand drawer from tablet width up. The amount is checked when the
// field is left or the button pressed; once it shows a problem, it is checked as you
// type, so the message goes the moment it's fixed. A filled order turns the sheet into
// its receipt, so a second tap can never place a second order. Late or missing prices
// turn the button off and the receipt says why, with a way to fetch them again. While
// trading is paused (Guardrails) the button rests too, with the way to resume above it.
// Turning to Sell brings the amount down to what you hold, and an amount over the
// most you can trade shows that most in the receipt, never a preview it can't fill.

const PRESETS = [25, 100, 500] as const;
const SIDES = [
  { value: 'buy', label: 'Buy' },
  { value: 'sell', label: 'Sell' },
] as const;
/** Taps this soon after a fill are ignored, so a double tap on Buy can't also close the receipt. */
const SETTLE_MS = 400;

/** `failures`: how many saves had failed before this fill, so the receipt can tell a retry that failed again. */
type Done = { fill: Fill; cash: number; heldQty: number; at: number; failures: number };
/** `failure` is shown only while the prices it was about are still the latest (`failedAt`). */
type Form = { side: Side; amount: string; checking: boolean; failure: string | null; failedAt: number | null; done: Done | null };
const FRESH: Form = { side: 'buy', amount: '100', checking: false, failure: null, failedAt: null, done: null };

type Props = {
  /** The coin to show. Kept while the sheet slides away, so it never empties on the way out. */
  coin: TradeCoin | null;
  visible: boolean;
  onClose: () => void;
  onClosed?: () => void;
  /** Close, then open Activity. */
  onSeeActivity: () => void;
};

export function OrderSheet({ coin, visible, onClose, onClosed, onSeeActivity }: Props) {
  const layout = useLayout();
  const prices = usePrices();
  const health = usePriceHealth();
  const { account, trade, saveFailed, saveFailures, retrySave } = useDemo();
  // The pause stops every trade, these included.
  const { paused, togglePaused } = useSession();
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);

  // A fresh form for each opening and each coin. The form lives here, above the Sheet,
  // so it survives the sheet turning into a drawer when the window crosses a breakpoint.
  const [form, setForm] = useState<Form>(FRESH);
  const [opened, setOpened] = useState({ coin, visible });
  if (opened.coin !== coin || opened.visible !== visible) {
    setOpened({ coin, visible });
    if (opened.coin !== coin || visible) setForm(FRESH);
  }
  const fade = useFadeIn(form.done ? 'done' : 'form');

  if (!coin) return null;

  const quote = prices.quotes[coin];
  const price = quote?.price ?? null;
  const live = health === 'live';
  const cash = account?.cash ?? 0;
  const heldQty = account?.qty[coin] ?? 0;
  const { side } = form;
  // Selling a coin you don't hold: no amount fixes that, so the receipt says it and the button rests.
  const nothingHeld = side === 'sell' && !(heldQty > 0);
  const canTrade = price !== null && live && !nothingHeld && !paused;
  const usd = parseAmount(form.amount);
  const problem = validateOrder({ coin, side, usd, cash, heldQty, price });
  const error = form.checking && !nothingHeld ? problem : null;
  // Once prices are late or missing the receipt says so, so the line above the button steps aside.
  // So does a pause, which says so itself.
  const failure = form.failure !== null && form.failedAt === prices.updatedAt && live && !paused ? form.failure : null;
  const max = maxAmount({ side, cash, heldQty, price });

  const update = (next: Partial<Form>) =>
    setForm((f) => {
      const merged = { ...f, ...next, failure: null };
      // Checking stays on only while there's still a problem; once fixed, the next one waits for a blur.
      const still = validateOrder({ coin, side: merged.side, usd: parseAmount(merged.amount), cash, heldQty, price });
      return { ...merged, checking: merged.checking && still !== null };
    });
  const changeSide = (next: Side) =>
    update({ side: next, amount: amountForSide(form.amount, maxAmount({ side: next, cash, heldQty, price })) });

  const submit = () => {
    if (form.done || !canTrade) return;
    // Prices can go late between two checks (a phone just woken): fetch again rather than be turned down.
    if (prices.updatedAt === null || Date.now() - prices.updatedAt > STALE_MS) {
      setForm((f) => ({ ...f, failure: 'Prices are late. Getting new ones.', failedAt: prices.updatedAt }));
      prices.retry();
      haptics.warn();
      return;
    }
    if (problem) {
      setForm((f) => ({ ...f, checking: true }));
      haptics.warn();
      return;
    }
    if (usd === null) return;
    const result = trade({ coin, side, usd });
    if (!result.ok) {
      setForm((f) => ({ ...f, failure: result.reason, failedAt: prices.updatedAt }));
      haptics.warn();
      return;
    }
    const done: Done = {
      fill: result.fill,
      cash: result.account.cash,
      heldQty: result.account.qty[coin] ?? 0,
      at: Date.now(),
      failures: saveFailures,
    };
    setForm((f) => ({ ...f, done, failure: null }));
    const copy = filledCopy(done.fill, done);
    announce(`${copy.title}. ${copy.insight}`);
  };

  const settled = (fn: () => void) => () => {
    if (form.done && Date.now() - form.done.at < SETTLE_MS) return;
    fn();
  };

  const change = quote ? change24hPct(quote) : null;
  const heldUsd = price !== null ? heldQty * price : null;
  const hint =
    side === 'buy'
      ? account
        ? `Cash to spend ${formatUsd(cash)}`
        : null
      : heldQty > 0 && heldUsd !== null
        ? `You hold ${formatUsd(heldUsd)} of ${coin}`
        : null;

  const body = form.done ? (
    <DoneView done={form.done} unsaved={saveFailed} again={saveFailures - form.done.failures > 1} onRetrySave={retrySave} />
  ) : (
    <View>
      <View style={styles.quote}>
        <PriceTag
          price={quote?.price}
          loading={prices.loading}
          // Dimmed while it can't be traded on, so an old price never looks live.
          style={[styles.price, price !== null && !live && styles.dim]}
          skeleton={{ width: 112, height: 28 }}
          glyphSide="right"
        />
        {change !== null ? (
          <ChangeText pct={change} suffix=" today" />
        ) : !prices.loading ? (
          <Text style={text.readout}>No live price</Text>
        ) : null}
      </View>

      <Segmented
        options={SIDES}
        value={side}
        onChange={changeSide}
        accessibilityLabel="Buy or sell"
        shape="key"
        style={styles.gap24}
      />

      <Field
        label="Amount (USD)"
        nativeID="order-amount"
        prefix="$"
        value={form.amount}
        onChangeText={(t) => update({ amount: sanitizeAmount(t) })}
        onBlur={() => setForm((f) => ({ ...f, checking: problem !== null && !nothingHeld }))}
        error={error}
        hint={hint}
        inputRef={inputRef}
        keyboardType="decimal-pad"
        inputMode="decimal"
        autoComplete="off"
        textContentType="none"
        autoCorrect={false}
        returnKeyType="done"
        selectTextOnFocus
        style={styles.gap24}
      />

      <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel="Amount presets">
        {PRESETS.map((p) => (
          <Chip key={p} label={formatUsd(p, 0)} on={usd === p} onPress={() => update({ amount: String(p) })} />
        ))}
        <Chip
          label="All"
          accessibilityLabel={max >= 1 ? `All, ${formatUsd(max)}` : 'All'}
          on={max >= 1 && usd === max && !PRESETS.some((p) => p === usd)}
          disabled={max < 1}
          onPress={() => update({ amount: max.toFixed(2) })}
        />
      </View>

      <Receipt
        coin={coin}
        side={side}
        usd={usd}
        // Over the most this order can be: the receipt shows that most, not a preview of the impossible.
        upTo={usd !== null && usd > max && problem !== null ? max : null}
        price={price}
        health={health}
        nothingHeld={nothingHeld}
        retrying={prices.fetching}
        onRetry={prices.retry}
        onBuyInstead={() => changeSide('buy')}
      />
    </View>
  );

  const footer = form.done ? (
    <View style={styles.doneActions}>
      <TextButton label="See in Activity" onPress={settled(onSeeActivity)} />
      {/* "Close", not "pick another": the receipt ends the task; it never nudges another trade. */}
      <Button label="Close receipt" variant="secondary" onPress={settled(onClose)} style={styles.flex} />
    </View>
  ) : (
    <View>
      {paused ? (
        // Why the button is off, and the way back, right here (Guardrails is on Home).
        <View style={styles.pausedRow}>
          <Text style={[text.readout, styles.ink]}>Trading is paused.</Text>
          <TextButton label="Resume trading" onPress={togglePaused} haptic="select" />
        </View>
      ) : null}
      {/* Always mounted, so a screen reader is listening before the first message. */}
      <Text style={[text.readout, styles.failure, !failure && styles.empty]} accessibilityLiveRegion="polite" aria-live="polite">
        {failure ?? ''}
      </Text>
      <Button
        label={orderLabel(coin, side)}
        variant="primary"
        onPress={submit}
        disabled={!canTrade}
      />
    </View>
  );

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      onClosed={onClosed}
      kind="panel"
      title={`${COIN_NAMES[coin]} · ${coin}`}
      // Desktops have a real keyboard: start in the amount. Phones and tablets keep the on-screen keyboard down until asked.
      initialFocusRef={layout.kind === 'desktop' ? inputRef : undefined}
      footer={<Animated.View style={{ opacity: fade }}>{footer}</Animated.View>}
    >
      <Animated.View style={{ opacity: fade }}>{body}</Animated.View>
    </Sheet>
  );
}

/** A preset amount: 48 tall, ringed in ink while it is the amount. */
function Chip({
  label,
  on,
  disabled = false,
  onPress,
  accessibilityLabel,
}: {
  label: string;
  on: boolean;
  disabled?: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  return (
    <Tap
      onPress={onPress}
      disabled={disabled}
      haptic="select"
      accessibilityRole="radio"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ checked: on }}
      aria-checked={on}
      style={[styles.chip, disabled && styles.disabled]}
    >
      {({ hovered }) => {
        const hover = hovered && !disabled;
        return (
          <View style={[styles.chipFace, hover ? styles.chipHover : null, on ? styles.chipOn : null]}>
            {/* Ink on the hover tint: ink2 on it is just under 4.5:1. */}
            <Text style={[styles.chipText, hover && styles.ink, on && styles.chipTextOn]}>{label}</Text>
          </View>
        );
      }}
    </Tap>
  );
}

type ReceiptAction = { label: string; onPress: () => void; loading?: boolean; haptic?: 'select' };

/**
 * What the order would give, in two lines, or why it can't be worked out yet, with the
 * one thing that helps: fetch prices again, or switch to Buy.
 */
function Receipt({
  coin,
  side,
  usd,
  upTo,
  price,
  health,
  nothingHeld,
  retrying,
  onRetry,
  onBuyInstead,
}: {
  coin: TradeCoin;
  side: Side;
  usd: number | null;
  /** Set when the amount is over the most the order can be: that most. */
  upTo: number | null;
  price: number | null;
  health: PriceHealth;
  nothingHeld: boolean;
  retrying: boolean;
  onRetry: () => void;
  onBuyInstead: () => void;
}) {
  const retry: ReceiptAction = { label: 'Try again', onPress: onRetry, loading: retrying };
  let lines: [string, string | null];
  let action: ReceiptAction | null = null;
  // Messages read as plain text; a worked-out order reads as a figure.
  let message = true;
  if (health === 'offline') lines = ["You're offline", 'Trades wait for live prices'];
  else if (health === 'late') {
    lines = ['Prices are late', 'Trades wait for live prices'];
    action = retry;
  } else if (price === null) {
    if (health === 'loading') lines = ['Getting the live price…', null];
    else {
      lines = [`No live price for ${coin} yet`, 'Trades wait for live prices'];
      action = retry;
    }
  } else if (nothingHeld) {
    lines = [`You hold no ${coin} yet`, 'Nothing to sell'];
    action = { label: `Buy ${coin} instead`, onPress: onBuyInstead, haptic: 'select' };
  } else {
    message = false;
    if (usd === null || usd < 1) lines = ['You get —', `Fee ${FEE_PCT} of the amount`];
    else if (upTo !== null) lines = ['You get —', upTo >= 1 ? `Up to ${formatUsd(upTo)}` : `Fee ${FEE_PCT} of the amount`];
    else lines = receiptLines(coin, side, usd, price);
  }
  return (
    <View style={styles.receipt}>
      <Text style={message ? [text.readout, styles.ink] : text.number} numberOfLines={message ? 2 : 1}>
        {lines[0]}
      </Text>
      {/* Two lines at most, so a long quantity never cuts the fee off. */}
      {lines[1] ? (
        <Text style={[text.readout, styles.gap4]} numberOfLines={2}>
          {lines[1]}
        </Text>
      ) : null}
      {action ? (
        <TextButton label={action.label} onPress={action.onPress} loading={action.loading} haptic={action.haptic} style={styles.receiptAction} />
      ) : null}
    </View>
  );
}

/**
 * The receipt after a fill: the mark, what changed, and where the account stands. If
 * the device didn't keep the account, it says so here, with a way to try again: a
 * toast can't show over the sheet.
 */
function DoneView({ done, unsaved, again, onRetrySave }: { done: Done; unsaved: boolean; again: boolean; onRetrySave: () => void }) {
  const copy = filledCopy(done.fill, done);
  return (
    <View style={styles.done}>
      <SuccessMark size={40} />
      <Text style={[text.heading, styles.doneTitle]} accessibilityRole="header">
        {copy.title}
      </Text>
      <Text style={[text.body, styles.doneText]}>{copy.insight}</Text>
      <Text style={[text.label, styles.doneText]}>{copy.meta}</Text>
      {unsaved ? (
        <Notice
          tone="error"
          body={again ? 'Still not saved on this device.' : 'Not saved on this device.'}
          action={{ label: 'Try again', onPress: onRetrySave }}
          style={styles.unsaved}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  ink: { color: color.ink },
  dim: { color: color.ink2 },
  gap4: { marginTop: 4 },
  gap24: { marginTop: 24 },
  disabled: { opacity: 0.45 },
  // 24 apart: room for the price's ▲ or ▼ between them.
  quote: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 24, rowGap: 4 },
  price: { fontFamily: font.light, fontSize: 25, lineHeight: 32, letterSpacing: -0.375, color: color.ink, fontVariant: ['tabular-nums'] },
  chips: { flexDirection: 'row', gap: 8, marginTop: 12 },
  chip: { flex: 1, height: 48 },
  chipFace: {
    flex: 1,
    borderRadius: radius.md,
    backgroundColor: color.sunk,
    // A clear border that turns ink when chosen, so the label never moves.
    borderWidth: 1.5,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipHover: { backgroundColor: color.line },
  chipOn: { borderColor: color.ink, backgroundColor: color.surface },
  chipText: { fontFamily: font.mono, fontSize: 13, lineHeight: 16, color: color.ink2, fontVariant: ['tabular-nums'] },
  chipTextOn: { fontFamily: font.monoMedium, color: color.ink },
  receipt: {
    marginTop: 16,
    minHeight: 64,
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    borderStyle: 'dashed',
  },
  // 44 tall: 4 above, and it reaches the receipt's padding below.
  receiptAction: { marginTop: 4, marginBottom: -12 },
  failure: { color: color.loss, marginBottom: 8 },
  pausedRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 16, marginBottom: 8 },
  empty: { height: 0, marginBottom: 0 },
  done: { alignItems: 'center', paddingVertical: 24 },
  doneTitle: { marginTop: 16, textAlign: 'center' },
  doneText: { marginTop: 8, textAlign: 'center', maxWidth: 360 },
  unsaved: { marginTop: 24, alignSelf: 'stretch' },
  doneActions: { flexDirection: 'row', alignItems: 'center', gap: 24 },
});
