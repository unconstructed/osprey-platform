import { COINS, type Account, type Bank, type Quote, type RecurringBuy, type TradeCoin } from '@osprey/shared';
import { useId, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { coinName } from '../../state/coins';
import * as api from '../../api/client';
import { invalidate, useAccount, useApi, type ApiQuery } from '../../api/hooks';
import { SearchField } from '../../components/Field';
import { Hint } from '../../components/Hint';
import { Icon } from '../../components/Icon';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Sheet } from '../../components/Sheet';
import { Appear, Card, CoinMark, Empty, Led, Loaded, Meta, MoneyText, PRETEND_TRADE, RealMoneyBadge, Row, Section, Segmented, Tap, TextButton, webOnly } from '../../components/ui';
import { usePriceHealth } from '../../hooks/prices';
import { usePullToRefresh } from '../../hooks/refresh';
import { formatPrice, formatQty, formatUsd, formatWhen } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { usePrices } from '../../state/prices';
import { useSession, useTradeCoins } from '../../state/session';
import { color, text } from '../../theme';
import { visibleCoins } from './coinList';
import { useOrder } from './OrderPanel';
import { MoneySkeleton, PriceMeta, PriceTag } from './parts';
import { StocksPanel } from './StocksPanel';
import { StocksElsewhere, useStocksPlace } from './stocksPlace';
import { MARKETS, type Market } from './stocks';
import { FEE_PCT, freeQty } from './tradeMath';

// Buy and sell any coin with pretend money at the live price, and the ways to trade on a schedule or move cash. A
// Crypto / Stocks switch on top shows stocks instead (StocksPanel): an Alpaca paper account, with its own cash.
// A coin opens its order in a bottom sheet (a drawer on wider screens), with Buy or Sell in the sheet's footer.
// In REAL MONEY mode (the owner only): the real coins only, each on its own page with Review (RealOrderPanel), and
// your wallet on Base instead of the pretend bank.

const DIALOG = webOnly({ 'aria-haspopup': 'dialog' });

export function TradeScreen() {
  const account = useAccount();
  const recurring = useApi('recurring', api.getRecurring);
  const { me, mode } = useSession();
  const real = mode === 'real';
  const tradeCoins = useTradeCoins();
  const bank = useApi(real ? null : 'bank', api.getBank);
  const stocks = useStocksPlace();
  // Late or offline prices: the light above goes out and the shell's pill says why, with Try again.
  const { quotes } = usePrices();
  const health = usePriceHealth();
  const nav = useNav();
  const searchId = useId();
  const [market, setMarket] = useState<Market>('crypto');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  // The sheet's coin stays while it slides away, so it never empties mid-exit.
  const [open, setOpen] = useState<TradeCoin | null>(null);
  const [sheetCoin, setSheetCoin] = useState<TradeCoin | null>(null);

  const refresh = usePullToRefresh(
    () => {
      if (market === 'stocks') {
        void invalidate('stocks', 'stockProfile', 'stockLevels', 'stockSearch');
        return;
      }
      for (const q of [account, recurring, bank]) void q.refresh();
      void invalidate('prices');
    },
    account.refreshing || recurring.refreshing || bank.refreshing,
  );

  const { shown, hidden } = visibleCoins(tradeCoins, query, expanded);
  const a = account.data;
  const openCoin = (coin: TradeCoin) => {
    // Real money: the coin's own page, where Review opens its own sheet.
    if (real) {
      nav.push({ name: 'coin', coin });
      return;
    }
    setSheetCoin(coin);
    setOpen(coin);
  };

  return (
    <ScreenFrame title="Trade" refresh={refresh}>
      <Segmented options={MARKETS} value={market} onChange={setMarket} accessibilityLabel="Crypto or stocks" style={styles.switch} />
      {market === 'stocks' ? stocks.place === 'here' ? <StocksPanel /> : <StocksElsewhere place={stocks.place} failed={stocks.failed} /> : null}
      {market === 'crypto' ? (
      <>
      <Section
        n="01"
        title={real ? 'Your money on Base' : 'Pretend money'}
        hint={real ? undefined : <Hint id="pretendMoney" />}
        meta={real ? <RealMoneyBadge /> : <Meta led={<Led on tint={color.mustard} still />}>Demo</Meta>}
      >
        <Loaded q={account} skeleton={<MoneySkeleton />}>
          {(acc) => <MoneyCard account={acc} quotes={quotes} onOpenCoin={(coin) => nav.push({ name: 'coin', coin })} />}
        </Loaded>
      </Section>

      <Section n="02" title="Coins" hint={real ? undefined : <Hint id="coins" />} meta={<PriceMeta />}>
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
          {real
            ? "Live prices from Coinbase. Real money trades the coins listed here, each as its token on Base (BTC as cbBTC, ETH as WETH): swaps through 0x, signed by Osprey's key within your caps. The network fee is about a cent or two; no Osprey fee."
            : `Live prices from Coinbase, for every coin it prices in dollars. Each trade pays a ${FEE_PCT} fee (a placeholder for swap costs). ${PRETEND_TRADE}.`}
        </Text>
      </Section>

      <Section n="03" title="On a schedule" hint={<Hint id="recurring" />}>
        <ScheduleRows recurring={recurring} />
      </Section>

      {real ? (
        <Section n="04" title="Cash" meta={<Meta>USDC on Base</Meta>}>
          <Card style={styles.clip}>
            <Row first label="Add cash" detail="Send USDC on Base to your wallet's address" onPress={() => nav.push({ name: 'realWallet' })} />
            <Row label="Send USDC out" detail="From your wallet, signed by you in Privy" onPress={() => nav.push({ name: 'realWallet' })} />
          </Card>
        </Section>
      ) : (
        <Section n="04" title="Cash" hint={<Hint id="cash" />} meta={<Meta>Pretend bank</Meta>}>
          <CashRows bank={bank} />
        </Section>
      )}
      </>
      ) : null}

      {sheetCoin ? (
        <OrderSheet
          // A new account (Demo reset) or another coin starts the order afresh.
          key={`${sheetCoin}-${me.accountId}`}
          coin={sheetCoin}
          visible={open !== null}
          account={a}
          onClose={() => setOpen(null)}
          onClosed={() => setSheetCoin(null)}
          onMore={() => {
            setOpen(null);
            nav.push({ name: 'coin', coin: sheetCoin });
          }}
        />
      ) : null}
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
        {...DIALOG}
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

/** The order in a sheet: the live price, the form, and Buy or Sell in the footer (Done once it has filled). */
function OrderSheet({
  coin,
  visible,
  account,
  onClose,
  onClosed,
  onMore,
}: {
  coin: TradeCoin;
  visible: boolean;
  account: Account | undefined;
  onClose: () => void;
  onClosed: () => void;
  onMore: () => void;
}) {
  const { quotes, stale } = usePrices();
  const health = usePriceHealth();
  const { me } = useSession();
  const quote = quotes[coin];
  const order = useOrder({
    coin,
    price: quote?.price,
    stale,
    cash: account ? account.free.cash : null,
    heldQty: account ? freeQty(account, coin) : 0,
    maxPerTradeUsd: me.limits.maxPerTradeUsd,
  });
  return (
    <Sheet visible={visible} kind="panel" title={coinName(coin)} onClose={onClose} onClosed={onClosed} footer={order.action}>
      <View style={styles.sheetPrice}>
        <CoinMark coin={coin} size={40} />
        <View style={styles.grow}>
          <PriceTag price={quote?.price} loading={health === 'loading'} style={text.heading} glyphSide="right" skeleton={{ width: 120, height: 24 }} />
          <Text style={[text.fine, styles.gap4]} numberOfLines={1}>
            {quote ? `From Coinbase, as of ${formatWhen(quote.at)}` : 'Waiting for the live price'}
          </Text>
        </View>
      </View>
      <View style={styles.gap16}>{order.form}</View>
      <TextButton label={`${coinName(coin)} price chart`} onPress={onMore} style={styles.gap8} />
    </Sheet>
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

function CashRows({ bank }: { bank: ApiQuery<Bank> }) {
  const nav = useNav();
  const linked = bank.data?.linked;
  const bankDetail = bank.data
    ? linked
      ? `${linked.name} ••${linked.last4} (pretend)`
      : 'Not linked yet'
    : bank.error
      ? `${bank.error.message} Open to try again.`
      : 'Checking your pretend bank';
  return (
    <Card style={styles.clip}>
      <Row first label="Add cash" detail="From your pretend bank or a pretend card" onPress={() => nav.push({ name: 'deposit' })} />
      <Row label="Cash out" detail="To your pretend bank" onPress={() => nav.push({ name: 'withdraw' })} />
      <Row label="Pretend bank" detail={bankDetail} onPress={() => nav.push({ name: 'bank' })} />
    </Card>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  switch: { marginBottom: 8 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  grow: { flex: 1 },
  shrink: { flexShrink: 1 },
  end: { alignItems: 'flex-end' },
  clip: { overflow: 'hidden' },
  cashRow: { padding: 16, paddingBottom: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', gap: 16 },
  total: { marginTop: 4, marginBottom: 6 },
  note: { paddingHorizontal: 16, paddingBottom: 12, marginTop: -4 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  row: { minHeight: 64, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  more: { minHeight: 48, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  flip: { transform: [{ rotate: '180deg' }] },
  sheetPrice: { flexDirection: 'row', alignItems: 'center', gap: 12 },
});
