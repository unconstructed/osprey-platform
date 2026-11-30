import { COIN_NAMES, TRADE_COINS, type Account, type Quote, type TradeCoin } from '@osprey/shared';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useAccount, useApi } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Card, Led, Loaded, Loading, Meta, PRETEND_TRADE, Row, Section } from '../../components/ui';
import { formatPrice, formatQty, formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { usePrices } from '../../state/prices';
import { useSession } from '../../state/session';
import { color, font, text } from '../../theme';
import { OrderPanel } from './OrderPanel';
import { FEE_PCT, freeQty } from './tradeMath';

// Buy and sell any coin with pretend money at the live price, and the ways to trade on a schedule or move cash.

export function TradeScreen() {
  const account = useAccount();
  const { quotes, offline, stale, error: priceError } = usePrices();
  const [open, setOpen] = useState<TradeCoin | null>(null);
  const nav = useNav();

  return (
    <ScreenFrame title="Trade">
      <Section n="01" title="Pretend money" meta={<Meta led={<Led on tint={color.mustard} />}>Demo</Meta>}>
        <Loaded q={account}>{(a) => <MoneyCard account={a} quotes={quotes} onOpenCoin={(coin) => nav.push({ name: 'coin', coin })} />}</Loaded>
      </Section>

      <Section n="02" title="Coins" meta={<Meta led={<Led on={!stale} />}>{offline ? 'Prices offline' : stale ? 'Prices out of date' : 'Live prices'}</Meta>}>
        {offline && priceError ? <Text style={[text.fine, styles.warn]}>{priceError.message}</Text> : null}
        <Card>
          {TRADE_COINS.map((coin, i) => {
            const quote = quotes[coin];
            const isOpen = open === coin;
            const a = account.data;
            return (
              <CoinRow
                key={coin}
                coin={coin}
                quote={quote}
                heldQty={a ? freeQty(a, coin) : 0}
                first={i === 0}
                open={isOpen}
                onPress={() => setOpen(isOpen ? null : coin)}
              >
                {isOpen ? (
                  <View style={styles.panel}>
                    {a ? <TradePanel account={a} coin={coin} quote={quote} stale={stale} /> : <Loading label="Loading your money" />}
                    <Pressable onPress={() => nav.push({ name: 'coin', coin })} accessibilityRole="link" style={styles.more}>
                      <Text style={text.label}>{`More about ${COIN_NAMES[coin]}`}</Text>
                    </Pressable>
                  </View>
                ) : null}
              </CoinRow>
            );
          })}
        </Card>
        <Text style={[text.fine, styles.gap8]}>{`Live prices from Coinbase. Each trade pays a ${FEE_PCT} fee (a placeholder for swap costs). ${PRETEND_TRADE}.`}</Text>
      </Section>

      <Section n="03" title="On a schedule">
        <ScheduleRows />
      </Section>

      <Section n="04" title="Cash" meta={<Meta>Pretend bank</Meta>}>
        <CashRows />
      </Section>
    </ScreenFrame>
  );
}

/** Free cash, the total, and the coins held outside strategies. */
function MoneyCard({ account, quotes, onOpenCoin }: { account: Account; quotes: Partial<Record<TradeCoin, Quote>>; onOpenCoin: (coin: TradeCoin) => void }) {
  const held = TRADE_COINS.filter((c) => freeQty(account, c) > 0);
  const inStrategies = account.sleeves.reduce((sum, s) => sum + (s.valueUsd ?? 0), 0);
  return (
    <Card>
      <View style={styles.cashRow}>
        <View>
          <Text style={text.label}>Free cash</Text>
          <Text style={styles.cash}>{formatUsd(account.free.cash)}</Text>
        </View>
        <View style={styles.end}>
          <Text style={text.label}>Total</Text>
          <Text style={[text.number, styles.total]}>{account.totalValueUsd === null ? 'Waiting for prices' : formatUsd(account.totalValueUsd)}</Text>
        </View>
      </View>
      {account.sleeves.length > 0 || account.pendingCashOutUsd > 0 ? (
        <Text style={[text.fine, styles.note]}>
          {[
            account.sleeves.length > 0 ? `${formatUsd(inStrategies)} in strategies` : null,
            account.pendingCashOutUsd > 0 ? `${formatUsd(account.pendingCashOutUsd)} on its way to your bank` : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      ) : null}
      {held.map((coin) => {
        const qty = freeQty(account, coin);
        const price = quotes[coin]?.price;
        return (
          <Row
            key={coin}
            label={COIN_NAMES[coin]}
            detail={`${formatQty(qty)} ${coin}`}
            value={price ? formatUsd(qty * price) : '—'}
            onPress={() => onOpenCoin(coin)}
          />
        );
      })}
    </Card>
  );
}

function TradePanel({ account, coin, quote, stale }: { account: Account; coin: TradeCoin; quote: Quote | undefined; stale: boolean }) {
  const { me } = useSession();
  return (
    // A new account (Demo reset) starts the panel afresh: no result from the closed one.
    <OrderPanel
      key={me.accountId}
      coin={coin}
      price={quote?.price}
      stale={stale}
      cash={account.free.cash}
      heldQty={freeQty(account, coin)}
      maxPerTradeUsd={me.limits.maxPerTradeUsd}
    />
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
          <Text style={[text.readout, styles.gap4]}>{open ? 'Close' : 'Trade'}</Text>
        </View>
      </Pressable>
      {children}
    </View>
  );
}

function ScheduleRows() {
  const nav = useNav();
  const { me } = useSession();
  const pausedAll = me.pause.paused;
  const recurring = useApi('recurring', api.getRecurring);
  const mix = useApi('holdMix', api.getHoldMix);
  const rb = recurring.data;
  const active = rb?.filter((r) => r.status === 'active').length ?? 0;
  const paused = (rb?.length ?? 0) - active;
  const recurringDetail = !rb
    ? recurring.error
      ? recurring.error.message
      : 'Loading'
    : rb.length === 0
      ? 'Buy a coin every hour, day, week or month'
      : [active ? `${active} active${pausedAll ? ', paused with everything' : ''}` : null, paused ? `${paused} paused` : null].filter(Boolean).join(', ');
  const m = mix.data;
  const mixDetail = !m
    ? mix.error
      ? mix.error.message
      : 'Loading'
    : m.enabled
      ? `${pausedAll ? 'On, paused with everything' : 'On'} · ${m.cryptoSharePct}% crypto · ${m.mode === 'auto' ? 'Auto-trade' : 'Approve each trade'}`
      : 'Off · keep BTC, ETH and cash at a mix you pick';
  return (
    <Card>
      <Row first label="Recurring buys" detail={recurringDetail} onPress={() => nav.push({ name: 'recurring' })} />
      <Row label="Hold this mix" detail={mixDetail} onPress={() => nav.push({ name: 'holdMix' })} />
    </Card>
  );
}

function CashRows() {
  const nav = useNav();
  const bank = useApi('bank', api.getBank);
  const linked = bank.data?.linked;
  const bankDetail = bank.data ? (linked ? `${linked.name} ••${linked.last4} (pretend)` : 'Not linked yet') : bank.error ? bank.error.message : 'Loading';
  return (
    <Card>
      <Row first label="Add cash" detail="From your pretend bank or a pretend card" onPress={() => nav.push({ name: 'deposit' })} />
      <Row label="Cash out" detail="To your pretend bank" onPress={() => nav.push({ name: 'withdraw' })} />
      <Row label="Pretend bank" detail={bankDetail} onPress={() => nav.push({ name: 'bank' })} />
    </Card>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  end: { alignItems: 'flex-end' },
  warn: { marginBottom: 8, color: color.loss },
  pressed: { opacity: 0.7 },
  cashRow: { padding: 16, paddingBottom: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  cash: { marginTop: 4, fontFamily: font.light, fontSize: 31, lineHeight: 40, letterSpacing: -0.6, color: color.ink },
  total: { marginBottom: 6 },
  note: { paddingHorizontal: 16, paddingBottom: 12, marginTop: -4 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  row: { minHeight: 64, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 16 },
  rowName: { flex: 1 },
  panel: { paddingHorizontal: 16, paddingBottom: 16 },
  more: { marginTop: 12, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
