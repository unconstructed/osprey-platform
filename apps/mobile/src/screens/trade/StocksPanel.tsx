import type { StockAccount, StockLevels, StockProfile, StockQuote } from '@osprey/shared';
import { useId, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, usePaper, useRealMoney, useStockAccount, useStockLevels, useStockProfile } from '../../api/hooks';
import { SearchField } from '../../components/Field';
import { Card, Empty, ErrorBox, Led, Loaded, Meta, RealMoneyBadge, Row, Section } from '../../components/ui';
import { formatPrice, formatSignedUsd, formatUsd } from '../../lib/format';
import { isReal, realMoneyFor } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, radius, shadow, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { accessNote, levelMeta, splitPopular, unlocksAt } from './access';
import { MoneySkeleton } from './parts';
import { recurringDetail } from './stockSchedule';
import { marketText, needsPaperAccount, noStockAccount, sharesText, stocksAreOff, stocksBlocked } from './stocks';

// The Trade tab's Stocks side: the market's hours, the stock account's cash and holdings, and search (funds, then
// stocks, before anything is typed). What your stock access doesn't allow yet says where it unlocks (access.ts). A
// stock opens its own page, with Buy and Sell. The account is your own real-money one at Alpaca; until it is
// connected and turned on, StocksOff says what to do next and prices still show. In the paper account it is your own
// Alpaca paper account, which only has to be connected.

export function StocksPanel() {
  const account = useStockAccount();
  const paper = usePaper();
  const searchId = useId();
  const [query, setQuery] = useState('');
  const trimmed = query.trim();
  const found = useApi(`stockSearch:${trimmed.toUpperCase()}`, () => api.searchStocks(trimmed));
  const profile = useStockProfile().data;
  const guide = useStockLevels().data;
  const recurring = useApi('stockRecurring', api.getStockRecurring);
  const nav = useNav();

  if (stocksAreOff(account.error)) return <StocksOff />;
  const market = account.data?.market;
  return (
    <>
      <Section
        n="01"
        title="Stock money"
        meta={market ? <Meta led={<Led on={market.isOpen} tint={market.isOpen ? color.accent : color.ink2} still />}>{market.isOpen ? 'Market open' : 'Market closed'}</Meta> : undefined}
      >
        {noStockAccount(account.error) ? (
          <StocksOff />
        ) : (
          <Loaded q={account} skeleton={<MoneySkeleton />}>
            {(a) => <StockMoneyCard account={a} />}
          </Loaded>
        )}
      </Section>

      <Section n="02" title="Stocks and funds" meta={profile && guide ? <Meta>{levelMeta(profile, guide)}</Meta> : undefined}>
        <SearchField label="Find a stock or fund" nativeID={`stocks${searchId}`} value={query} onChangeText={setQuery} placeholder="Name or symbol, like VOO or Apple" />
        <View style={styles.gap8}>
          <Loaded q={found} skeleton={<RowsSkeleton label="Searching" rows={3} />}>
            {(list) =>
              list.length === 0 ? (
                <Empty title={`No matches for “${trimmed}”`} body="Try a symbol like SPY or a name like Microsoft." action={{ label: 'Clear search', onPress: () => setQuery(''), variant: 'ghost' }} />
              ) : (
                <StockList quotes={list} popular={!trimmed} profile={profile} guide={guide} />
              )
            }
          </Loaded>
        </View>
        <Text style={[text.fine, styles.gap8]}>
          {`Prices from Alpaca (IEX feed). Orders are market orders in dollars, ${paper ? 'with paper money in your Alpaca paper account' : 'with real money in your Alpaca account, within the caps in Account'}. No commission.`}
        </Text>
      </Section>

      <Section n="03" title="On a schedule">
        <Card>
          <Row first label="Recurring buys" detail={recurringDetail(recurring.data)} onPress={() => nav.push({ name: 'stockRecurring' })} />
        </Card>
      </Section>
    </>
  );
}

/** Shown where your stock account would be: the next step to one (real money, or paper in the paper account), or that
 * this server has none. */
export function StocksOff() {
  const nav = useNav();
  const { setPaper } = useSession();
  const account = useStockAccount();
  const realMoney = useRealMoney();
  if (needsPaperAccount(account.error)) {
    return (
      <Empty
        title="Connect an Alpaca paper account"
        body="Paper stocks trade in your own free Alpaca paper account, at real prices with no real dollars. Paper crypto needs nothing: it's ready now."
        action={{ label: 'Connect with Alpaca', onPress: () => nav.push({ name: 'broker' }), variant: 'primary' }}
      />
    );
  }
  if (stocksAreOff(account.error)) {
    return <Empty title="Stocks aren't switched on yet" body="Stock trading starts once this server is connected to Alpaca." />;
  }
  if (!realMoney.data) {
    return realMoney.error ? (
      <ErrorBox error={realMoney.error} onRetry={() => void realMoney.refresh()} retrying={realMoney.refreshing} />
    ) : (
      <RowsSkeleton label="Checking your stock account" rows={1} />
    );
  }
  const status = realMoneyFor(realMoney.data);
  if (!status) {
    return <Empty title="Stock trading isn't open for you yet" body="You can trade once real money is switched on for your login. Until then, practise in your paper account." action={{ label: 'Open your paper account', onPress: () => void setPaper(true), variant: 'primary' }} />;
  }
  return status.account ? (
    <Empty
      title="Turn on real money"
      body="Your Alpaca account is ready. Turn on real money for stocks in Account to start trading."
      action={{ label: 'Go to Account', onPress: () => nav.selectTab('account'), variant: 'primary' }}
    />
  ) : (
    <Empty
      title="Connect your Alpaca account"
      body="Stocks trade with real dollars in your own Alpaca account. Connect it, then turn on real money in Account."
      action={{ label: 'Connect with Alpaca', onPress: () => nav.push({ name: 'broker' }), variant: 'primary' }}
    />
  );
}

/** The stock account: its cash and the total, who it belongs to, and the market's hours. */
export function StockMoneyCard({ account }: { account: StockAccount }) {
  return (
    <Card>
      <View style={styles.cashRow}>
        <View style={styles.shrink}>
          <Text style={text.label}>Stock cash</Text>
          <Text style={[text.cash, styles.gap4]} numberOfLines={1}>
            {formatUsd(account.cash)}
          </Text>
        </View>
        <View style={styles.end}>
          <Text style={text.label}>Total</Text>
          <Text style={[text.number, styles.total]}>{formatUsd(account.equity)}</Text>
        </View>
      </View>
      {account.freeCash < account.cash - 0.005 ? <Text style={[text.body, styles.free]}>{`Free cash ${formatUsd(account.freeCash)}`}</Text> : null}
      <Text style={[text.fine, styles.note]}>
        {`${account.broker}, ${account.ownerName}.${account.freeCash < account.cash - 0.005 ? ` The rest is kept for stock mixes and buys waiting to fill.` : ''} Market: ${marketText(account.market)}.`}
      </Text>
      <StockHoldingRows account={account} />
    </Card>
  );
}

/** Each stock held, biggest first, opening its page. */
export function StockHoldingRows({ account, first = false }: { account: StockAccount; first?: boolean }) {
  const nav = useNav();
  return (
    <>
      {account.positions.map((p, i) => (
        <Row
          key={p.symbol}
          first={first && i === 0}
          label={p.name}
          detail={`${p.qty} ${p.symbol} · ${formatSignedUsd(p.gainUsd)}${p.inMixesQty > 0 ? ` · ${sharesText(p.inMixesQty)} in stock mixes` : ''}`}
          value={formatUsd(p.valueUsd)}
          onPress={() => nav.push({ name: 'stock', symbol: p.symbol, title: p.name })}
        />
      ))}
    </>
  );
}

/** Home's Stocks holdings: the stock account's stocks and its cash;  */
export function StockHoldingsCard() {
  const account = useStockAccount();
  if (stocksBlocked(account.error)) return <StocksOff />;
  if (account.error && !account.data) return <ErrorBox error={account.error} onRetry={() => void account.refresh()} retrying={account.refreshing} />;
  const a = account.data;
  if (!a) return <RowsSkeleton label="Loading stocks" rows={2} />;
  return (
    <Card style={styles.clip}>
      <StockHoldingRows account={a} first />
      <Row
        first={a.positions.length === 0}
        label="Stock cash"
        detail={`${isReal(a.owner) ? 'Real money at Alpaca' : a.broker}. Market: ${marketText(a.market)}.`}
        right={isReal(a.owner) ? <RealMoneyBadge /> : undefined}
        value={formatUsd(a.cash)}
      />
    </Card>
  );
}

/**
 * Stocks and funds with their prices; the popular list in two groups, Funds and Stocks. One you can't buy yet keeps
 * its price and page, and says where it unlocks; a footnote under the list says why.
 */
function StockList({ quotes, popular, profile, guide }: { quotes: StockQuote[]; popular: boolean; profile?: StockProfile; guide?: StockLevels }) {
  const nav = useNav();
  const groups = popular
    ? [
        { heading: 'Funds', list: splitPopular(quotes).funds },
        { heading: 'Stocks', list: splitPopular(quotes).stocks },
      ].filter((g) => g.list.length > 0)
    : [{ heading: null, list: quotes }];
  const note = profile && guide ? accessNote(profile, guide, quotes.map((q) => q.kind)) : null;
  return (
    <>
      <Card style={styles.clip}>
        {groups.map((g, gi) => (
          <View key={g.heading ?? 'found'} style={gi > 0 ? styles.group : null}>
            {g.heading ? <Text style={[text.label, styles.listHead]}>{g.heading}</Text> : null}
            {g.list.map((s, i) => {
              const lock = profile && guide ? unlocksAt(s.kind, profile, guide) : null;
              return (
                <Row
                  key={s.symbol}
                  first={!g.heading && i === 0}
                  label={s.name}
                  detail={lock ? `${s.symbol} · ${lock}` : s.symbol}
                  value={s.price !== null ? formatPrice(s.price) : '—'}
                  onPress={() => nav.push({ name: 'stock', symbol: s.symbol, title: s.name })}
                />
              );
            })}
          </View>
        ))}
      </Card>
      {note ? (
        <View style={styles.lockNote}>
          <Text style={[text.fine, styles.ink]}>{note}</Text>
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  shrink: { flexShrink: 1 },
  end: { alignItems: 'flex-end' },
  clip: { overflow: 'hidden' },
  cashRow: { padding: 16, paddingBottom: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', gap: 16 },
  total: { marginTop: 4, marginBottom: 6 },
  note: { paddingHorizontal: 16, paddingBottom: 12, marginTop: -4 },
  free: { paddingHorizontal: 16, paddingBottom: 8, marginTop: -4, color: color.ink },
  listHead: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  group: { borderTopWidth: 1, borderTopColor: color.line },
  // Why some rows are locked, printed on a sunk strip right under the list, apart from the general fine print.
  lockNote: { marginTop: 8, padding: 12, borderRadius: radius.sm, backgroundColor: color.sunk, boxShadow: shadow.inset },
  ink: { color: color.ink },
});
