import type { Fill, Side, TradeCoin } from '@osprey/shared';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { invalidate } from '../../api/hooks';
import { AmountField, Button, PRETEND_TRADE } from '../../components/ui';
import { checkAmount, formatQty, formatUsd } from '../../lib/format';
import { color, font, radius, text } from '../../theme';
import { describeFill, FEE_PCT, MIN_ORDER_USD, orderProblem, previewOrder } from './tradeMath';

// Buy or sell one coin from the free pool at the live price: POST /trades. "Sell all" sends all: true, so the server
// sells the whole holding at its own price.

const PRESETS = [25, 100, 500];

/** What a hand trade changes, so other screens refresh. */
export const TRADE_CHANGES = ['account', 'activity', 'history', 'holdMix'] as const;

type Result = { fill: Fill } | { error: string };

export function OrderPanel({
  coin,
  price,
  stale,
  cash,
  heldQty,
  maxPerTradeUsd,
}: {
  coin: TradeCoin;
  price: number | undefined;
  stale: boolean;
  /** Free cash. */
  cash: number;
  /** What the free pool holds of this coin. */
  heldQty: number;
  /** Your most per trade; null: no limit. */
  maxPerTradeUsd?: number | null;
}) {
  const [side, setSide] = useState<Side>('buy');
  const [amount, setAmount] = useState('100');
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  const buying = side === 'buy';
  const heldUsd = price ? Math.round(heldQty * price * 100) / 100 : 0;
  const sellAll = !buying && all;
  // Sell all follows the price, so the field always shows what the holding is worth now.
  const shown = sellAll ? heldUsd.toFixed(2) : amount;
  const usd = sellAll ? heldUsd : checkAmount(amount, { min: MIN_ORDER_USD }).usd;
  const problem = orderProblem({ coin, side, usd, all: sellAll, price, stale, cash, heldQty, maxPerTradeUsd });
  const preview = price && usd !== null ? previewOrder({ side, usd, price, all: sellAll, heldQty }) : null;

  const set = (next: string) => {
    setAmount(next);
    setAll(false);
    setResult(null);
  };
  const pickSide = (s: Side) => {
    setSide(s);
    setAll(false);
    setResult(null);
  };

  const send = async () => {
    if (usd === null || problem) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await api.trade(sellAll ? { coin, side: 'sell', usd, all: true } : { coin, side, usd });
      setResult({ fill: r.fill });
      if (sellAll) setAll(false);
    } catch (e) {
      setResult({ error: api.toApiError(e).message });
    } finally {
      setBusy(false);
      void invalidate(...TRADE_CHANGES);
    }
  };

  const label = sellAll ? `Sell all ${coin}` : usd !== null ? `${buying ? 'Buy' : 'Sell'} ${formatUsd(usd)} of ${coin}` : `${buying ? 'Buy' : 'Sell'} ${coin}`;

  return (
    <View>
      <View style={styles.sides} accessibilityRole="radiogroup" accessibilityLabel="Buy or sell">
        {(['buy', 'sell'] as const).map((s) => (
          <Pressable
            key={s}
            onPress={() => pickSide(s)}
            accessibilityRole="radio"
            accessibilityState={{ checked: side === s }}
            style={[styles.side, side === s && styles.sideOn]}
          >
            <Text style={[styles.sideText, side === s && styles.sideTextOn]}>{s === 'buy' ? 'Buy' : 'Sell'}</Text>
          </Pressable>
        ))}
      </View>

      <View style={styles.gap8}>
        <AmountField
          label={buying ? 'Amount to spend' : sellAll ? 'Everything you hold, about' : 'Amount to sell'}
          value={shown}
          onChange={(t) => set(t)}
          min={sellAll ? undefined : MIN_ORDER_USD}
        />
      </View>

      <View style={styles.chips}>
        {PRESETS.map((p) => (
          <Chip key={p} label={formatUsd(p, 0)} onPress={() => set(String(p))} />
        ))}
        {buying ? (
          <Chip label="All cash" onPress={() => set((Math.floor(cash * 100) / 100).toFixed(2))} />
        ) : (
          <Chip
            label="Sell all"
            on={sellAll}
            onPress={() => {
              setAll(true);
              setResult(null);
            }}
          />
        )}
      </View>

      <Text style={[text.fine, styles.gap8]}>
        {preview
          ? buying
            ? `About ${formatQty(preview.qty)} ${coin} · fee ${formatUsd(preview.fee)} (${FEE_PCT}) · you pay ${formatUsd(preview.gross)}`
            : `${sellAll ? 'All' : 'About'} ${formatQty(preview.qty)} ${coin} · fee ${formatUsd(preview.fee)} (${FEE_PCT}) · you get about ${formatUsd(preview.net)}`
          : `Each trade pays a ${FEE_PCT} fee. The smallest order is ${formatUsd(MIN_ORDER_USD, 0)}.`}
      </Text>
      <Text style={[text.fine, styles.gap4]}>
        {buying ? `Free cash ${formatUsd(cash)}` : `You hold ${formatQty(heldQty)} ${coin}${price ? ` (${formatUsd(heldUsd)})` : ''}`}
        {sellAll ? ' · sold at the price when it reaches Osprey' : ''}
      </Text>

      <Button
        label={label}
        variant="primary"
        onPress={() => void send()}
        disabled={usd === null}
        disabledReason={problem ?? (shown.trim() === '' ? 'Enter an amount.' : null)}
        loading={busy}
        style={styles.gap16}
      />

      {result ? (
        <View style={styles.result} accessibilityLiveRegion="polite">
          {'fill' in result ? (
            <>
              <Text style={[text.body, styles.ink]}>{describeFill(result.fill)}</Text>
              <Text style={[text.fine, styles.gap4]}>{PRETEND_TRADE}.</Text>
            </>
          ) : (
            <Text style={[text.body, styles.loss]}>{result.error}</Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

function Chip({ label, onPress, on = false }: { label: string; onPress: () => void; on?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      style={({ pressed }) => [styles.chip, on && styles.chipOn, pressed && styles.pressed]}
    >
      <Text style={[styles.chipText, on && styles.chipTextOn]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  ink: { color: color.ink },
  loss: { color: color.loss },
  pressed: { opacity: 0.7 },
  sides: { flexDirection: 'row', padding: 2, borderRadius: radius.key, backgroundColor: color.sunk },
  side: { flex: 1, height: 44, borderRadius: radius.key - 2, alignItems: 'center', justifyContent: 'center' },
  sideOn: { backgroundColor: color.ink },
  sideText: { fontFamily: font.monoMedium, fontSize: 10, letterSpacing: 0.8, textTransform: 'uppercase', color: color.ink2 },
  sideTextOn: { color: color.onDisplay },
  chips: { flexDirection: 'row', gap: 8, marginTop: 8 },
  chip: { flex: 1, height: 44, borderRadius: radius.key, backgroundColor: color.sunk, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  chipOn: { backgroundColor: color.ink },
  chipText: { fontFamily: font.mono, fontSize: 13, color: color.ink },
  chipTextOn: { color: color.onDisplay },
  result: { marginTop: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: color.line },
});
