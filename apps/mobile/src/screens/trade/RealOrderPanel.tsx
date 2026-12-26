import type { RealSwap, Side, TradeCoin } from '@osprey/shared';
import { randomUUID } from 'expo-crypto';
import { useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { invalidate, useCryptoAt, useRealCrypto } from '../../api/hooks';
import { Sheet, SheetActions } from '../../components/Sheet';
import { Notice } from '../../components/StateView';
import { AmountField, Button, ErrorBox, RealMoneyNote, Segmented, Skeleton } from '../../components/ui';
import { checkAmount, formatPrice, formatQty, formatUsd } from '../../lib/format';
import { againText, capDollars, coinbaseFee, cryptoTradeProblem, onTheWayText, priceGuard, reviewKey, sellLegsText, type UnclearReview } from '../../lib/realMoney';
import { color, text } from '../../theme';
import { Chip, Readout } from './parts';
import { SwapStatus, TradeTerms } from './RealSwaps';
import { MIN_ORDER_USD, orderProblem } from './tradeMath';

// A hand swap on Base, or a trade in your own Coinbase: Buy or Sell, then Review, then Confirm. Each Review
// gets a new idempotency key; Confirm sends it with the trade, so trying again after a lost answer can never make a
// second swap. A Review of the same trade after a Confirm with no clear answer keeps that key (even after Not now),
// and the coin's swaps on their way show under the form. Osprey's key signs (no Privy window); the swap shows where it
// is, then Done or why not, with a BaseScan link. The same trade again while one is on its way asks "another?". Buys over the caps are refused here and again by the server; sells are never capped and go out in swaps of
// at most the trade cap.

const PRESETS = [25, 50, 100];
const SIDES = [
  { value: 'buy', label: 'Buy' },
  { value: 'sell', label: 'Sell' },
] as const;

/** What a swap changes, so other screens refresh. */
const SWAP_CHANGES = ['account', 'activity', 'history', 'realCrypto'] as const;

type Review = { key: string; side: Side; usd: number; all: boolean };

export type RealOrderInput = {
  coin: TradeCoin;
  price: number | undefined;
  stale: boolean;
  /** Free cash ; null while it loads. */
  cash: number | null;
  heldQty: number;
  maxPerTradeUsd?: number | null;
};

export function useRealOrder({ coin, price, stale, cash, heldQty, maxPerTradeUsd }: RealOrderInput): { form: ReactNode; action: ReactNode } {
  const crypto = useRealCrypto().data?.crypto ?? null;
  const at = useCryptoAt();
  const [side, setSide] = useState<Side>('buy');
  const [amount, setAmount] = useState('25');
  const [all, setAll] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [swap, setSwap] = useState<RealSwap | null>(null);
  const [unclear, setUnclear] = useState<UnclearReview | null>(null);

  const buying = side === 'buy';
  const heldUsd = price ? Math.round(heldQty * price * 100) / 100 : 0;
  const sellAll = !buying && all;
  const shown = sellAll ? heldUsd.toFixed(2) : amount;
  const usd = sellAll ? heldUsd : checkAmount(amount, { min: MIN_ORDER_USD }).usd;
  const freeCash = cash ?? 0;
  const problem =
    cash === null
      ? null
      : (cryptoTradeProblem({ side, usd, crypto }) ?? orderProblem({ coin, side, usd, all: sellAll, price, stale, cash: freeCash, heldQty, maxPerTradeUsd }));

  const set = (next: string) => {
    setAmount(next);
    setAll(false);
    setError(null);
  };
  const pickSide = (s: Side) => {
    setSide(s);
    setAll(false);
    setError(null);
  };

  const openReview = () => {
    if (usd === null || problem) return;
    setError(null);
    // A new key per Review (Confirm and any retry send it), unless it is the trade whose answer was lost.
    setReview({ key: reviewKey(unclear, { coin, side, usd, all: sellAll }, randomUUID), side, usd, all: sellAll });
  };

  const confirm = async () => {
    if (!review || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.realTrade(
        review.all
          ? { coin, side: 'sell', usd: review.usd, all: true, idempotencyKey: review.key }
          : { coin, side: review.side, usd: review.usd, idempotencyKey: review.key },
      );
      setSwap(r.swap);
      setReview(null);
      setUnclear(null);
      if (review.all) setAll(false);
    } catch (e) {
      const err = api.toApiError(e);
      if (err.status === 0 || err.status >= 500) {
        // No clear answer: the swap may be queued. Confirming again sends the same key, so it can't go twice.
        setUnclear({ ...review, coin });
        setError(`${err.message} Confirm again: the same trade can't be sent twice.`);
      } else {
        setUnclear(null);
        setError(err.message);
        setReview(null);
      }
    } finally {
      setBusy(false);
      void invalidate(...SWAP_CHANGES);
    }
  };

  const verb = sellAll ? `Review: sell all ${coin}` : `Review: ${buying ? 'buy' : 'sell'} ${coin}`;
  const action = (
    <Button
      label={verb}
      variant="primary"
      onPress={openReview}
      disabled={cash === null || usd === null}
      disabledReason={problem ?? (cash !== null && shown.trim() === '' ? 'Enter an amount of at least $1.' : null)}
    />
  );

  if (cash === null || !crypto) {
    return {
      form: (
        <View accessibilityRole="progressbar" accessibilityLabel="Loading your money" aria-busy>
          <Skeleton width="100%" height={52} radius={12} />
          <Skeleton width="100%" height={56} radius={12} style={styles.gap16} />
        </View>
      ),
      action,
    };
  }

  const legs = !buying && usd !== null ? sellLegsText(usd, crypto.caps.maxTradeUsd) : null;
  const onTheWay = onTheWayText(crypto.activeSwaps, coin);
  const r = review;
  // Your last trade counts as on its way until the server lists it; a retry of an unclear one is the same trade.
  const known = [...crypto.activeSwaps, ...crypto.recentSwaps].some((s) => s.id === swap?.id);
  const again = r && r.key !== unclear?.key ? againText(swap && !known ? [...crypto.activeSwaps, swap] : crypto.activeSwaps, coin, r.side) : null;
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
        {buying ? null : (
          <Chip
            label="Sell all"
            on={sellAll}
            onPress={() => {
              setAll(true);
              setError(null);
            }}
          />
        )}
      </View>
      <View style={styles.preview}>
        <Text style={text.fine}>
          {buying
            ? `Free cash ${formatUsd(freeCash)}. Most a trade ${capDollars(crypto.caps.maxTradeUsd)}.`
            : `You hold ${formatQty(heldQty)} ${coin}${price ? ` (${formatUsd(heldUsd)})` : ''}. Sells are never capped.`}
        </Text>
        {legs ? <Text style={[text.fine, styles.gap4]}>{legs}</Text> : null}
        {onTheWay ? <Text style={[text.fine, styles.gap4]}>{onTheWay}</Text> : null}
      </View>
      {error && !r ? (
        <View style={styles.gap16}>
          <ErrorBox error={error} />
        </View>
      ) : null}
      {swap ? (
        <View style={styles.receipt}>
          <SwapStatus swap={swap} />
        </View>
      ) : null}

      <Sheet
        visible={r !== null}
        kind="confirm"
        title={r ? `${r.side === 'buy' ? 'Buy' : 'Sell'} ${r.all ? 'all your' : `${again ? 'another ' : ''}${formatUsd(r.usd)}`} ${r.all ? coin : `of ${coin}`}?` : ''}
        onClose={() => (busy ? undefined : setReview(null))}
        footer={
          <SheetActions>
            <Button label={again ? (r?.side === 'sell' ? 'Sell again' : 'Buy another') : r?.side === 'sell' ? 'Sell now' : 'Buy now'} variant="danger" haptic="warn" onPress={() => void confirm()} loading={busy} />
            <Button label="Not now" variant="secondary" onPress={() => setReview(null)} disabled={busy} />
          </SheetActions>
        }
      >
        {r ? (
          <View>
            <RealMoneyNote body={`This uses real money from ${at.from}, and can't be undone.`} />
            {again ? <Notice tone="warn" body={again} style={styles.gap8} /> : onTheWay ? <Text style={[text.fine, styles.gap4]}>{onTheWay}</Text> : null}
            <View style={styles.gap16}>
              <Readout
                lines={[
                  { label: r.side === 'buy' ? 'You pay' : r.all ? 'You sell' : 'You sell about', value: r.all ? `${formatQty(heldQty)} ${coin}` : formatUsd(r.usd), strong: true },
                  { label: `${coin} on Coinbase`, value: price ? formatPrice(price) : '—' },
                  ...(price && r.side === 'buy' ? [{ label: 'You get about', value: `${formatQty((r.usd - (at.coinbase ? coinbaseFee(r.usd) : 0)) / price)} ${coin}` }] : []),
                  { label: 'Fees', value: at.coinbase ? `About ${formatUsd(coinbaseFee(r.usd))}` : 'Inside the price' },
                ]}
              />
            </View>
            {legs && r.side === 'sell' ? <Text style={[text.fine, styles.gap8]}>{legs}</Text> : null}
            <Text style={[text.fine, styles.gap8]}>{priceGuard(crypto)}</Text>
            <TradeTerms style={styles.gap4} />
            {crypto.dryRun ? <Text style={[text.fine, styles.gap4]}>Practice run: Osprey only checks the price, and nothing is bought or sold.</Text> : null}
            {error ? (
              <View style={styles.gap16}>
                <ErrorBox error={error} />
              </View>
            ) : null}
          </View>
        ) : null}
      </Sheet>
    </View>
  );

  return { form, action };
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  chips: { flexDirection: 'row', gap: 8, marginTop: 8 },
  preview: { marginTop: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: color.line },
  receipt: { marginTop: 16, paddingTop: 16, borderTopWidth: 1, borderTopColor: color.line },
});
