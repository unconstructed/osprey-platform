import type { Fill, Side, TradeCoin } from '@osprey/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { invalidate } from '../../api/hooks';
import { SuccessMark } from '../../components/Celebrate';
import { AmountField, Button, ErrorBox, Segmented, Skeleton } from '../../components/ui';
import { announce } from '../../lib/announce';
import { checkAmount, formatPrice, formatQty, formatUsd } from '../../lib/format';
import { color, text } from '../../theme';
import { Chip, Readout } from './parts';
import { describeFill, FEE_PCT, MIN_ORDER_USD, orderProblem, previewOrder } from './tradeMath';

// The paper account's order: buy or sell one coin from the free pool at the live price: POST /trades. "Sell all" sends all: true, so the server
// sells the whole holding at its own price. The form and its one action come apart, so a screen can pin the action
// in the thumb zone (above the keyboard while typing) and a sheet can put it in its footer. After a fill the form
// stays as it was, with the receipt under it, so the next trade is one tap away; typing or a preset clears it.

const PRESETS = [25, 100, 500];
const SIDES = [
  { value: 'buy', label: 'Buy' },
  { value: 'sell', label: 'Sell' },
] as const;

/** What a hand trade changes, so other screens refresh. */
export const TRADE_CHANGES = ['account', 'activity', 'history'] as const;

type Result = { fill: Fill } | { error: string };

export type OrderInput = {
  coin: TradeCoin;
  price: number | undefined;
  stale: boolean;
  /** Free cash; null while the account loads. */
  cash: number | null;
  /** What the free pool holds of this coin. */
  heldQty: number;
  /** Your most per trade; null: no limit. */
  maxPerTradeUsd?: number | null;
};

/**
 * The order form (`form`) and its one action (`action`): Buy BTC / Sell ETH. A fill shows
 * its receipt under the form. A new account (a reset) needs a fresh one: key the caller on it.
 */
export function useOrder({ coin, price, stale, cash, heldQty, maxPerTradeUsd }: OrderInput): { form: ReactNode; action: ReactNode } {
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
  const freeCash = cash ?? 0;
  const problem = cash === null ? null : orderProblem({ coin, side, usd, all: sellAll, price, stale, cash: freeCash, heldQty, maxPerTradeUsd });
  const preview = price && usd !== null ? previewOrder({ side, usd, price, all: sellAll, heldQty }) : null;
  const fill = result && 'fill' in result ? result.fill : null;

  useEffect(() => {
    if (fill) announce(describeFill(fill));
  }, [fill]);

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
    if (busy || usd === null || problem) return;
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

  const verb = sellAll ? `Sell all ${coin}` : `${buying ? 'Buy' : 'Sell'} ${coin}`;
  const fullLabel = sellAll ? verb : usd !== null ? `${buying ? 'Buy' : 'Sell'} ${formatUsd(usd)} of ${coin}` : verb;
  const action = (
    <Button
      label={verb}
      accessibilityLabel={fullLabel}
      variant="primary"
      onPress={() => void send()}
      disabled={cash === null || usd === null}
      disabledReason={problem ?? (cash !== null && shown.trim() === '' ? 'Enter an amount of at least $1.' : null)}
      loading={busy}
    />
  );

  if (cash === null) {
    return {
      form: (
        <View accessibilityRole="progressbar" accessibilityLabel="Loading your money" aria-busy>
          <Skeleton width="100%" height={52} radius={12} />
          <Skeleton width="100%" height={56} radius={12} style={styles.gap16} />
          <Skeleton width="100%" height={44} radius={12} style={styles.gap8} />
        </View>
      ),
      action,
    };
  }

  // Nothing to sell: no figures, the button says why.
  const lines = preview && (buying || heldQty > 0)
    ? buying
      ? [
          { label: 'You pay', value: formatUsd(preview.gross) },
          { label: `Fee ${FEE_PCT}`, value: formatUsd(preview.fee) },
          { label: 'You get about', value: `${formatQty(preview.qty)} ${coin}`, strong: true },
        ]
      : [
          { label: sellAll ? 'You sell all' : 'You sell about', value: `${formatQty(preview.qty)} ${coin}` },
          { label: `Fee ${FEE_PCT}`, value: formatUsd(preview.fee) },
          { label: 'You get about', value: formatUsd(preview.net), strong: true },
        ]
    : null;

  const form = (
    <View>
      <Segmented options={SIDES} value={side} onChange={pickSide} accessibilityLabel="Buy or sell" shape="key" />

      <View style={styles.gap16}>
        <AmountField
          label={buying ? 'Amount to spend' : sellAll ? 'Everything you hold, about' : 'Amount to sell'}
          value={shown}
          onChange={(t) => set(t)}
          min={sellAll ? undefined : MIN_ORDER_USD}
        />
      </View>

      <View style={styles.chips}>
        {PRESETS.map((p) => (
          <Chip key={p} label={formatUsd(p, 0)} on={!sellAll && amount === String(p)} onPress={() => set(String(p))} />
        ))}
        {buying ? (
          <Chip label="All cash" onPress={() => set((Math.floor(freeCash * 100) / 100).toFixed(2))} />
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

      <View style={styles.preview}>
        {lines ? <Readout lines={lines} /> : <Text style={text.fine}>{`Each trade pays a ${FEE_PCT} fee. The smallest order is ${formatUsd(MIN_ORDER_USD, 0)}.`}</Text>}
        <Text style={[text.fine, styles.gap8]}>
          {buying ? `Free cash ${formatUsd(freeCash)}` : `You hold ${formatQty(heldQty)} ${coin}${price ? ` (${formatUsd(heldUsd)})` : ''}`}
          {sellAll ? ' · sold at the price when it reaches Osprey' : ''}
        </Text>
      </View>

      {result && 'error' in result ? (
        <View style={styles.gap16}>
          <ErrorBox error={result.error} />
        </View>
      ) : null}
      {fill ? (
        <View style={styles.receipt}>
          <Receipt fill={fill} />
        </View>
      ) : null}
    </View>
  );

  return { form, action };
}

/** After a fill: the drawn check (with a light haptic), what happened, and the figures. */
function Receipt({ fill }: { fill: Fill }) {
  const bought = fill.side === 'buy';
  const got = Math.round((fill.usd - fill.fee) * 100) / 100;
  return (
    <View>
      <View style={styles.receiptHead}>
        <SuccessMark size={40} />
        <View style={styles.grow}>
          <Text style={text.label}>{bought ? 'Bought' : 'Sold'}</Text>
          <Text style={[text.heading, styles.gap4]}>{`${formatQty(fill.qty)} ${fill.coin}`}</Text>
        </View>
      </View>
      <View style={styles.preview}>
        <Readout
          lines={[
            { label: 'Price', value: formatPrice(fill.price) },
            { label: 'Fee', value: formatUsd(fill.fee) },
            bought ? { label: 'You paid', value: formatUsd(fill.usd), strong: true } : { label: 'You got', value: formatUsd(got), strong: true },
          ]}
        />
      </View>
      <Text style={[text.fine, styles.gap16]}>A paper trade. It&apos;s in Activity.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  grow: { flex: 1 },
  chips: { flexDirection: 'row', gap: 8, marginTop: 8 },
  preview: { marginTop: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: color.line },
  receipt: { marginTop: 16, paddingTop: 16, borderTopWidth: 1, borderTopColor: color.line },
  receiptHead: { flexDirection: 'row', alignItems: 'center', gap: 16 },
});
