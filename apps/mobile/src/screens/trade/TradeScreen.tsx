import { COINS, type Account, type Quote, type RecurringBuy, type TradeCoin } from '@osprey/shared';
import { useId, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { coinName } from '../../state/coins';
import * as api from '../../api/client';
import { invalidate, useAccount, useApi, useCryptoAt, useStockAccount, type ApiQuery } from '../../api/hooks';
import { AddPaperCash } from '../../components/AddPaperCash';
import { SearchField } from '../../components/Field';
import { Hint } from '../../components/Hint';
import { MoneyBadge } from '../../components/Money';
import { Icon } from '../../components/Icon';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Appear, Card, CoinMark, Empty, Loaded, Meta, MoneyText, Row, Section, Tap } from '../../components/ui';
import { usePriceHealth } from '../../hooks/prices';
import { usePullToRefresh } from '../../hooks/refresh';
import { formatPrice, formatQty, formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { usePrices } from '../../state/prices';
import { useSession, useTradeCoins } from '../../state/session';
import { color, text } from '../../theme';
import { visibleCoins } from './coinList';
import { MoneySkeleton, PriceMeta, PriceTag } from './parts';
import { StocksPanel } from './StocksPanel';
import { freeQty } from './tradeMath';

// Crypto: buy and sell the coins that trade on Base, each on its own page with Review (RealOrderPanel), the ways to
// trade on a schedule, and your wallet. In the paper account: every coin Coinbase prices, with paper money (OrderPanel).
// Stocks: StocksPanel.

export function TradeScreen() {
  return useSession().side === 'stocks' ? <StocksTrade /> : <CryptoTrade />;
}

function StocksTrade() {
  const account = useStockAccount();
  const refresh = usePullToRefresh(() => void invalidate('stocks', 'stockProfile', 'stockLevels', 'stockSearch', 'realMoney'), account.refreshing);
  return (
    <ScreenFrame title="Trade" refresh={refresh}>
      <StocksPanel />
    </ScreenFrame>
  );
}

function CryptoTrade() {
  const { paper } = useSession();
  const at = useCryptoAt();
  const account = useAccount();
  const recurring = useApi('recurring', api.getRecurring);
  const tradeCoins = useTradeCoins();
  // Late or offline prices: the light above goes out and the shell's pill says why, with Try again.
  const { quotes } = usePrices();
  const health = usePriceHealth();
  const nav = useNav();
  const searchId = useId();
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);

  const refresh = usePullToRefresh(
    () => {
      for (const q of [account, recurring]) void q.refresh();
      void invalidate('prices');
    },
    account.refreshing || recurring.refreshing,
  );

  const { shown, hidden } = visibleCoins(tradeCoins, query, expanded);
  const a = account.data;
  const openCoin = (coin: TradeCoin) => nav.push({ name: 'coin', coin });

  return (
    <ScreenFrame title="Trade" refresh={refresh}>
      <Section n="01" title={paper ? 'Your paper money' : at.money} meta={<MoneyBadge />}>
        <Loaded q={account} skeleton={<MoneySkeleton />}>
          {(acc) => <MoneyCard account={acc} quotes={quotes} onOpenCoin={openCoin} />}
        </Loaded>
      </Section>

      <Section n="02" title="Coins" hint={<Hint id="coins" />} meta={<PriceMeta />}>
        <SearchField label="Find a coin" nativeID={`coins${searchId}`} value={query} onChangeText={setQuery} placeholder="Name or symbol, like BTC" />
        <View style={styles.gap8}>
          {shown.length === 0 ? (
            <Empty
              title={`No matches for “${query.trim()}”`}
              body="Try a name like Bitcoin or a symbol like ETH."
              action={{ label: 'Clear search', onPress: () => setQuery(''), variant: 'ghost' }}
            />
          ) : (
            <Card style={styles.clip}>
              {shown.map((coin, i) => (
                <CoinRow
                  key={coin}
                  index={i}
                  coin={coin}
                  quote={quotes[coin]}
                  loading={health === 'loading'}
                  heldQty={a ? freeQty(a, coin) : 0}
                  first={i === 0}
                  onPress={() => openCoin(coin)}
                />
              ))}
              {!query.trim() && (expanded || hidden > 0) ? (
                <Tap
                  feedback="highlight"
                  insetRing
                  haptic="select"
                  onPress={() => setExpanded(!expanded)}
                  accessibilityRole="button"
                  accessibilityState={{ expanded }}
                  style={[styles.more, styles.rule]}
                >
                  <Text style={text.action}>{expanded ? 'Show fewer' : `Show ${hidden} more`}</Text>
                  <View style={expanded && styles.flip}>
                    <Icon name="chevronDown" size={20} color={color.ink2} />
                  </View>
                </Tap>
              ) : null}
            </Card>
          )}
          {hidden > 0 && (expanded || query.trim()) ? (
            <Text style={[text.fine, styles.gap8]}>{`${hidden} more ${hidden === 1 ? 'coin' : 'coins'}: search by name or symbol to find them.`}</Text>
          ) : null}
        </View>
        <Text style={[text.fine, styles.gap8]}>
          {paper
            ? 'Live prices from Coinbase. A paper trade fills at the live price with a 0.3% fee, standing in for a real swap’s costs.'
            : `Live prices from Coinbase. ${at.prices}`}
        </Text>
      </Section>

      <Section n="03" title="On a schedule" hint={<Hint id="recurring" />}>
        <ScheduleRows recurring={recurring} />
      </Section>

      {paper ? null : (
      <Section n="04" title="Cash" meta={<Meta>{at.coinbase ? 'Dollars and USDC' : 'USDC on Base'}</Meta>}>
        <Card style={styles.clip}>
          {at.coinbase ? <Row first label="Your Coinbase" detail="Add or take out money in the Coinbase app" onPress={() => nav.push({ name: 'realWallet' })} /> : (
          <>
          <Row first label="Deposit" detail="Send USDC, or pay by bank or card" onPress={() => nav.push({ name: 'cryptoDeposit' })} />
          <Row label="Withdraw" detail="To Coinbase, then your bank" onPress={() => nav.push({ name: 'cryptoWithdraw' })} />
          </>
          )}
        </Card>
      </Section>
      )}
    </ScreenFrame>
  );
}

/** Free cash (gliding to each new value), the total, and the coins held outside strategies. */
function MoneyCard({ account, quotes, onOpenCoin }: { account: Account; quotes: Partial<Record<TradeCoin, Quote>>; onOpenCoin: (coin: TradeCoin) => void }) {
  const featured = (c: TradeCoin) => (COINS.includes(c) ? COINS.indexOf(c) : COINS.length);
  const held = Object.keys(account.free.qty)
    .filter((c) => freeQty(account, c) > 0)
    .sort((a, b) => featured(a) - featured(b) || a.localeCompare(b));
  const inStrategies = account.sleeves.reduce((sum, s) => sum + (s.valueUsd ?? 0), 0);
  return (
    <Card>
      <View style={styles.cashRow}>
        <View style={styles.shrink}>
          <Text style={text.label}>Free cash</Text>
          <MoneyText value={account.free.cash} format={(n) => formatUsd(n)} style={[text.cash, styles.gap4]} numberOfLines={1} />
        </View>
        <View style={styles.end}>
          <Text style={text.label}>Total</Text>
          {account.totalValueUsd === null ? (
            <Text style={[text.fine, styles.total]}>Waiting for prices</Text>
          ) : (
            <MoneyText value={account.totalValueUsd} format={(n) => formatUsd(n)} style={[text.number, styles.total]} />
          )}
        </View>
      </View>
      <AddPaperCash style={styles.addCash} />
      {account.sleeves.length > 0 ? (
        <Text style={[text.fine, styles.note]}>
          {`${formatUsd(inStrategies)} in strategies`}
        </Text>
      ) : null}
      {held.map((coin) => {
        const qty = freeQty(account, coin);
        const price = quotes[coin]?.price;
        return (
          <Row key={coin} label={coinName(coin)} detail={`${formatQty(qty)} ${coin}`} value={price ? formatUsd(qty * price) : '—'} onPress={() => onOpenCoin(coin)} />
        );
      })}
    </Card>
  );
}

/** One coin: its mark (ringed in ink when you hold some), name, what you hold, and the live price. */
function CoinRow({
  coin,
  quote,
  loading,
  heldQty,
  first,
  index,
  onPress,
}: {
  coin: TradeCoin;
  quote: Quote | undefined;
  loading: boolean;
  heldQty: number;
  first: boolean;
  index: number;
  onPress: () => void;
}) {
  const heldUsd = quote && heldQty > 0 ? heldQty * quote.price : null;
  const label = [coinName(coin), quote ? formatPrice(quote.price) : null, heldUsd !== null ? `you hold ${formatUsd(heldUsd)}` : null].filter(Boolean).join(', ');
  return (
    <Appear index={index} style={!first && styles.rule}>
      <Tap
        feedback="highlight"
        insetRing
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint="Opens buy and sell"
        style={styles.row}
      >
        <CoinMark coin={coin} size={32} ring={heldQty > 0 ? color.ink : undefined} />
        <View style={styles.grow}>
          <Text style={text.name} numberOfLines={1}>
            {coinName(coin)}
          </Text>
          <Text style={[text.small, styles.gap4]} numberOfLines={1}>
            {heldUsd !== null ? `${coin} · you hold ${formatUsd(heldUsd)}` : coin}
          </Text>
        </View>
        <PriceTag price={quote?.price} loading={loading} style={text.number} />
      </Tap>
    </Appear>
  );
}

function ScheduleRows({ recurring }: { recurring: ApiQuery<RecurringBuy[]> }) {
  const nav = useNav();
  const { me } = useSession();
  const pausedAll = me.pause.paused;
  const rb = recurring.data;
  const active = rb?.filter((r) => r.status === 'active').length ?? 0;
  const paused = (rb?.length ?? 0) - active;
  const recurringDetail = !rb
    ? recurring.error
      ? `${recurring.error.message} Open to try again.`
      : 'Checking your recurring buys'
    : rb.length === 0
      ? 'Buy a coin every hour, day, week or month'
      : [active ? `${active} active${pausedAll ? ', paused with everything' : ''}` : null, paused ? `${paused} paused` : null].filter(Boolean).join(', ');
  return (
    <Card style={styles.clip}>
      <Row first label="Recurring buys" detail={recurringDetail} onPress={() => nav.push({ name: 'recurring' })} />
      <Row label="Your own mix" detail="Keep any coins and cash at shares you pick, as a strategy" onPress={() => nav.push({ name: 'strategy', slug: 'own-mix' })} />
    </Card>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  grow: { flex: 1 },
  shrink: { flexShrink: 1 },
  end: { alignItems: 'flex-end' },
  clip: { overflow: 'hidden' },
  cashRow: { padding: 16, paddingBottom: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', gap: 16 },
  total: { marginTop: 4, marginBottom: 6 },
  addCash: { marginLeft: 8, marginTop: -8, marginBottom: 8 },
  note: { paddingHorizontal: 16, paddingBottom: 12, marginTop: -4 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  row: { minHeight: 64, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  more: { minHeight: 48, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  flip: { transform: [{ rotate: '180deg' }] },
});
