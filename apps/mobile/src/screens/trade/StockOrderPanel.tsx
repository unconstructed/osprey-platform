import type { MarketHours, RealMoneyStatus, Side, StockAccount, StockOrder } from '@osprey/shared';
import { useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { invalidate } from '../../api/hooks';
import { SuccessMark } from '../../components/Celebrate';
import { AmountField, Button, ConfirmSheet, ErrorBox, RealMoneyBadge, Segmented, Skeleton } from '../../components/ui';
import { checkAmount, formatUsd } from '../../lib/format';
import { isReal, realCapProblem, realOrderLine } from '../../lib/realMoney';
import { color, text } from '../../theme';
import { Chip, Readout } from './parts';
import { freeShares, MIN_STOCK_ORDER_USD, orderStatus, stockOrderProblem, whenItFills } from './stocks';

// Buy or sell a stock in dollars (fractions of a share allowed) in the paper account: Review, then Confirm in a
// sheet, then POST /stocks/orders. A market order: placed while the market is closed it waits for the open, and the
// form says so before you confirm. A buy your stock access doesn't allow is off, with why (`locked`); the API's own
// refusals (one trade a day, the holding cap) show in the result line. Like the coin order (OrderPanel), the form and
// its one action come apart. With real money on (the stock account's owner is "real") the sheet says REAL MONEY and
// what it spends, a buy over a real-money cap is off with the server's words, and the order says realMoney: true (the
// server refuses it with 409 if real money changed meanwhile).

const PRESETS = [10, 50, 100];
const SIDES = [
  { value: 'buy', label: 'Buy' },
  { value: 'sell', label: 'Sell' },
] as const;

/** What a stock order changes, so other screens refresh. The profile too: a refusal (locked, one a day, the cap) may
 * mean your level or God mode changed elsewhere, and it isn't polled. */
export const STOCK_ORDER_CHANGES = ['stocks', 'stockOrders', 'activity', 'account', 'stockProfile', 'realMoney'] as const;

export function useStockOrder({
  symbol,
  name,
  price,
  account,
  market,
  maxPerTradeUsd,
  locked,
  realMoney,
}: {
  symbol: string;
  name: string;
  price: number | undefined;
  /** The stock account; undefined while it loads. */
  account: StockAccount | undefined;
  market: MarketHours | undefined;
  maxPerTradeUsd?: number | null;
  /** Why your stock access doesn't let you buy this (access.ts lockedReason), or null. Selling is never locked. */
  locked?: string | null;
  /** Real money's caps and use (the owner only); null for anyone else. */
  realMoney?: RealMoneyStatus | null;
}): { form: ReactNode; action: ReactNode } {
  const [side, setSide] = useState<Side>('buy');
  const [amount, setAmount] = useState('50');
  const [all, setAll] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ order: StockOrder } | { error: string } | null>(null);

  const buying = side === 'buy';
  // Only what isn't in your stock mixes can be sold by hand, and only free stock cash spent.
  const held = freeShares(account, symbol);
  const sellAll = !buying && all;
  const usd = sellAll ? held.usd : checkAmount(amount, { min: MIN_STOCK_ORDER_USD }).usd;
  const cash = account?.freeCash ?? 0;
  const real = isReal(account?.owner);
  const problem = account
    ? (stockOrderProblem({ side, usd, all: sellAll, cash, heldUsd: held.usd, maxPerTradeUsd, locked, inMixes: held.inMixes > 0 }) ??
      realCapProblem({ side, usd, status: real ? (realMoney ?? null) : null }))
    : null;
  const order = result && 'order' in result ? result.order : null;

  const set = (next: string) => {
    setAmount(next);
    setAll(false);
    setResult(null);
  };

  const send = async () => {
    if (busy || usd === null || problem) return;
    setBusy(true);
    try {
      const o = await api.placeStockOrder(sellAll ? { symbol, side: 'sell', usd, all: true, realMoney: real } : { symbol, side, usd, realMoney: real });
      setResult({ order: o });
      setAll(false);
    } catch (e) {
      setResult({ error: api.toApiError(e).message });
    } finally {
      setBusy(false);
      setReviewing(false);
      void invalidate(...STOCK_ORDER_CHANGES);
    }
  };

  const what = sellAll ? (held.inMixes > 0 ? `Sell your free ${symbol}` : `Sell all your ${symbol}`) : usd !== null ? `${buying ? 'Buy' : 'Sell'} ${formatUsd(usd)} of ${symbol}` : `${buying ? 'Buy' : 'Sell'} ${symbol}`;
  const action = (
    <>
      <Button
        label="Review"
        accessibilityLabel={`Review: ${what}`}
        variant="primary"
        onPress={() => {
          setResult(null);
          setReviewing(true);
        }}
        disabled={!account || usd === null || !!problem}
        disabledReason={problem}
      />
      <ConfirmSheet
        visible={reviewing}
        title={real ? `${what} with real money?` : `${what}?`}
        body={
          real
            ? `${realOrderLine(usd ?? 0)} ${whenItFills(market)} A market order in dollars at Alpaca, in your real-money account.`
            : `${whenItFills(market)} A market order in dollars at Alpaca, in ${account?.ownerName ?? 'the paper account'}: pretend money, real prices.`
        }
        confirmLabel="Confirm"
        cancelLabel="Back"
        busy={busy}
        onConfirm={() => void send()}
        onCancel={() => setReviewing(false)}
      >
        {real ? <RealMoneyBadge style={styles.gapBelow} /> : null}
        <Readout
          lines={[
            { label: name, value: price !== undefined ? `${formatUsd(price)} a share now` : 'Price not known yet' },
            sellAll ? { label: 'You sell', value: `${held.inMixes > 0 ? 'every free share' : 'every share'} (about ${formatUsd(held.usd)})`, strong: true } : { label: buying ? 'You spend' : 'You sell', value: formatUsd(usd ?? 0), strong: true },
            { label: 'Fee', value: real ? 'No commission' : 'None (Alpaca paper)' },
          ]}
        />
      </ConfirmSheet>
    </>
  );

  if (!account) {
    return {
      form: (
        <View accessibilityRole="progressbar" accessibilityLabel="Loading your stock cash" aria-busy>
          <Skeleton width="100%" height={52} radius={12} />
          <Skeleton width="100%" height={56} radius={12} style={styles.gap16} />
        </View>
      ),
      action,
    };
  }

  const form = (
    <View>
      <Segmented
        options={SIDES}
        value={side}
        onChange={(s) => {
          setSide(s);
          setAll(false);
          setResult(null);
        }}
        accessibilityLabel="Buy or sell"
        shape="key"
      />
      <View style={styles.gap16}>
        <AmountField
          label={buying ? 'Dollars to spend' : sellAll ? (held.inMixes > 0 ? 'Everything you can sell, about' : 'Everything you hold, about') : 'Dollars to sell'}
          value={sellAll ? held.usd.toFixed(2) : amount}
          onChange={(t) => set(t)}
          min={sellAll ? undefined : MIN_STOCK_ORDER_USD}
        />
      </View>
      <View style={styles.chips}>
        {PRESETS.map((p) => (
          <Chip key={p} label={formatUsd(p, 0)} on={!sellAll && amount === String(p)} onPress={() => set(String(p))} />
        ))}
        {buying ? null : (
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
        {price !== undefined && usd !== null && !problem ? (
          <Readout lines={[{ label: buying ? 'You get about' : 'You sell about', value: `${(usd / price).toFixed(4)} shares`, strong: true }]} />
        ) : null}
        <Text style={[text.fine, styles.gap8]}>
          {buying ? `Free cash ${formatUsd(cash)}. Fractions of a share are fine.` : (held.line ?? `You hold ${held.qty} shares (${formatUsd(held.usd)})`)}
        </Text>
        <Text style={[text.fine, styles.gap4]}>{whenItFills(market)}</Text>
      </View>
      {result && 'error' in result ? (
        <View style={styles.gap16}>
          <ErrorBox error={result.error} />
        </View>
      ) : null}
      {order ? (
        <View style={styles.receipt}>
          <View style={styles.receiptHead}>
            <SuccessMark size={40} />
            <View style={styles.grow}>
              <Text style={text.label}>{orderStatus(order)}</Text>
              <Text style={[text.heading, styles.gap4]}>{`${order.side === 'buy' ? 'Buy' : 'Sell'} ${formatUsd(order.usd)} of ${order.symbol}`}</Text>
            </View>
          </View>
          <Text style={[text.fine, styles.gap16]}>
            {order.status === 'filled' && order.filledQty !== null && order.filledPrice !== null
              ? `${order.filledQty} shares at ${formatUsd(order.filledPrice)}. It's in Activity.`
              : "Sent to Alpaca. Activity shows it when it fills, and the inbox tells you if it waited for the open."}
          </Text>
        </View>
      ) : null}
    </View>
  );
  return { form, action };
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  gapBelow: { marginBottom: 12 },
  grow: { flex: 1 },
  chips: { flexDirection: 'row', gap: 8, marginTop: 8 },
  preview: { marginTop: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: color.line },
  receipt: { marginTop: 16, paddingTop: 16, borderTopWidth: 1, borderTopColor: color.line },
  receiptHead: { flexDirection: 'row', alignItems: 'center', gap: 16 },
});
