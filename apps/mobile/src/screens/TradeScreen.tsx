import { COIN_NAMES, TRADE_COINS, type AccountMode, type TradeCoin } from '@osprey/shared';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { ScreenFrame } from '../components/ScreenFrame';
import { Button, Card, Led, Meta, Section } from '../components/ui';
import { change24hPct, type Quote } from '../lib/coinbase';
import { formatPrice, formatQty, formatSignedPct, formatUsd } from '../lib/format';
import { accountValue, FEE_RATE, MIN_ORDER_USD, type OrderResult, type Side } from '../lib/paper';
import { useDemo } from '../state/demo';
import { pricesOf, usePrices } from '../state/prices';
import { color, font, radius, text } from '../theme';

// Buy and sell any coin with pretend money at the live price. Live trades come later.

const PRESETS = [25, 100, 500];
const FEE_PCT = `${(FEE_RATE * 100).toFixed(1)}%`;

type Props = { mode: AccountMode; onModeChange: (mode: AccountMode) => void };

export function TradeScreen({ mode, onModeChange }: Props) {
  const { quotes, offline } = usePrices();
  const { account, trade } = useDemo();
  const [open, setOpen] = useState<TradeCoin | null>(null);

  if (mode === 'live') {
    return (
      <ScreenFrame name="Trade" mode={mode} onModeChange={onModeChange}>
        <Section n="01" title="Trade" meta={<Meta>Live</Meta>}>
          <Card padded>
            <Text style={text.heading}>Live trades come later</Text>
            <Text style={[text.body, styles.gap8]}>They will use test money on Base Sepolia. Until then, practise with pretend money in Demo.</Text>
            <Button label="Switch to Demo" variant="ink" onPress={() => onModeChange('demo')} style={styles.gap16} />
          </Card>
        </Section>
      </ScreenFrame>
    );
  }

  const total = account ? accountValue(account.cash, account.qty, pricesOf(quotes)) : null;

  return (
    <ScreenFrame name="Trade" mode={mode} onModeChange={onModeChange}>
      <Section n="01" title="Pretend money" meta={<Meta led={<Led on tint={color.mustard} />}>Demo</Meta>}>
        <Card padded>
          <View style={styles.cashRow}>
            <View>
              <Text style={text.label}>Cash to spend</Text>
              <Text style={styles.cash}>{account ? formatUsd(account.cash) : '—'}</Text>
            </View>
            <View style={styles.end}>
              <Text style={text.label}>Total</Text>
              <Text style={[text.number, styles.total]}>{total === null ? '—' : formatUsd(total)}</Text>
            </View>
          </View>
          <Text style={[text.fine, styles.gap8]}>Real prices from Coinbase. Each trade pays a {FEE_PCT} fee, like a real swap.</Text>
        </Card>
      </Section>

      <Section n="02" title="Coins" meta={<Meta led={<Led on={!offline} />}>{offline ? 'Prices offline' : 'Live prices'}</Meta>}>
        <Card>
          {TRADE_COINS.map((coin, i) => {
            const quote = quotes[coin];
            const heldQty = account?.qty[coin] ?? 0;
            const isOpen = open === coin;
            return (
              <CoinRow key={coin} coin={coin} quote={quote} heldQty={heldQty} first={i === 0} open={isOpen} onPress={() => setOpen(isOpen ? null : coin)}>
                {isOpen ? <OrderPanel coin={coin} price={quote?.price} heldQty={heldQty} cash={account?.cash ?? 0} trade={trade} /> : null}
              </CoinRow>
            );
          })}
        </Card>
      </Section>
    </ScreenFrame>
  );
}

function CoinRow({
  coin,
  quote,
  heldQty,
  first,
  open,
  onPress,
  children,
}: {
  coin: TradeCoin;
  quote: Quote | undefined;
  heldQty: number;
  first: boolean;
  open: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  const change = quote ? change24hPct(quote) : null;
  const held = quote && heldQty > 0 ? ` · you hold ${formatUsd(heldQty * quote.price)}` : '';
  return (
    <View style={!first && styles.rule}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${COIN_NAMES[coin]}${quote ? `, ${formatPrice(quote.price)}` : ''}${held}`}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <View style={styles.rowName}>
          <Text style={text.name} numberOfLines={1}>
            {COIN_NAMES[coin]}
          </Text>
          <Text style={[text.small, styles.gap4]} numberOfLines={1}>
            {coin}
            {held}
          </Text>
        </View>
        <View style={styles.end}>
          <Text style={text.number}>{quote ? formatPrice(quote.price) : '—'}</Text>
          <Text style={[text.readout, styles.gap4, change !== null && change < 0 && styles.loss]}>
            {change === null ? ' ' : formatSignedPct(change, 2)}
          </Text>
        </View>
      </Pressable>
      {children}
    </View>
  );
}

function OrderPanel({
  coin,
  price,
  heldQty,
  cash,
  trade,
}: {
  coin: TradeCoin;
  price: number | undefined;
  heldQty: number;
  cash: number;
  trade: (order: { coin: TradeCoin; side: Side; usd: number }) => OrderResult;
}) {
  const [side, setSide] = useState<Side>('buy');
  const [amount, setAmount] = useState('100');
  const [result, setResult] = useState<OrderResult | null>(null);

  const usd = Number(amount);
  const valid = Number.isFinite(usd) && usd >= MIN_ORDER_USD;
  const fee = usd * FEE_RATE;
  const buying = side === 'buy';
  const all = buying ? cash : price ? heldQty * price : 0;
  const preview = !valid
    ? `At least ${formatUsd(MIN_ORDER_USD, 0)}`
    : !price
      ? 'Waiting for the live price'
      : buying
        ? `About ${formatQty((usd - fee) / price)} ${coin} · fee ${formatUsd(fee)}`
        : `About ${formatQty(usd / price)} ${coin} · you get ${formatUsd(usd - fee)}`;

  const set = (next: string) => {
    setAmount(next);
    setResult(null);
  };

  return (
    <View style={styles.panel}>
      <View style={styles.sides} accessibilityRole="radiogroup" accessibilityLabel="Buy or sell">
        {(['buy', 'sell'] as const).map((s) => (
          <Pressable
            key={s}
            onPress={() => {
              setSide(s);
              setResult(null);
            }}
            accessibilityRole="radio"
            accessibilityState={{ checked: side === s }}
            style={[styles.side, side === s && styles.sideOn]}
          >
            <Text style={[styles.sideText, side === s && styles.sideTextOn]}>{s === 'buy' ? 'Buy' : 'Sell'}</Text>
          </Pressable>
        ))}
      </View>

      <View style={styles.amount}>
        <Text style={styles.dollar}>$</Text>
        <TextInput
          value={amount}
          onChangeText={(t) => set(t.replace(/[^0-9.]/g, ''))}
          keyboardType="decimal-pad"
          inputMode="decimal"
          accessibilityLabel="Amount in dollars"
          style={styles.input}
        />
      </View>

      <View style={styles.chips}>
        {PRESETS.map((p) => (
          <Chip key={p} label={formatUsd(p, 0)} onPress={() => set(String(p))} />
        ))}
        <Chip label="All" onPress={() => set((Math.floor(all * 100) / 100).toFixed(2))} />
      </View>

      <Text style={[text.fine, styles.gap8]}>{preview}</Text>
      <Button
        label={valid ? `${buying ? 'Buy' : 'Sell'} ${formatUsd(usd)} of ${coin}` : `${buying ? 'Buy' : 'Sell'} ${coin}`}
        variant="primary"
        onPress={() => setResult(trade({ coin, side, usd }))}
        disabled={!valid || !price}
        style={styles.gap8}
      />
      {result ? (
        <Text style={[text.body, styles.gap8, !result.ok && styles.loss]} accessibilityLiveRegion="polite">
          {result.ok
            ? `${result.fill.side === 'buy' ? 'Bought' : 'Sold'} ${formatQty(result.fill.qty)} ${coin} at ${formatPrice(result.fill.price)}. Fee ${formatUsd(result.fill.fee)}.`
            : result.reason}
        </Text>
      ) : null}
    </View>
  );
}

function Chip({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [styles.chip, pressed && styles.pressed]}>
      <Text style={styles.chipText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  end: { alignItems: 'flex-end' },
  loss: { color: color.loss },
  pressed: { opacity: 0.7 },
  cashRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  cash: { marginTop: 4, fontFamily: font.light, fontSize: 31, lineHeight: 40, letterSpacing: -0.6, color: color.ink },
  total: { marginBottom: 6 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  row: { minHeight: 64, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 16 },
  rowName: { flex: 1 },
  panel: { paddingHorizontal: 16, paddingBottom: 16 },
  sides: { flexDirection: 'row', padding: 2, borderRadius: radius.key, backgroundColor: color.sunk },
  side: { flex: 1, height: 44, borderRadius: radius.key - 2, alignItems: 'center', justifyContent: 'center' },
  sideOn: { backgroundColor: color.ink },
  sideText: { fontFamily: font.monoMedium, fontSize: 10, letterSpacing: 0.8, textTransform: 'uppercase', color: color.ink2 },
  sideTextOn: { color: color.onDisplay },
  amount: {
    marginTop: 8,
    height: 56,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: radius.key,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.surface,
  },
  dollar: { fontFamily: font.light, fontSize: 25, color: color.ink2, marginRight: 4 },
  input: { flex: 1, height: 56, fontFamily: font.light, fontSize: 25, color: color.ink },
  chips: { flexDirection: 'row', gap: 8, marginTop: 8 },
  chip: { flex: 1, height: 44, borderRadius: radius.key, backgroundColor: color.sunk, alignItems: 'center', justifyContent: 'center' },
  chipText: { fontFamily: font.mono, fontSize: 13, color: color.ink },
});
