import type { StockAccount, StockLevels, StockProfile, StockQuote } from '@osprey/shared';
import { useId, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useStockAccount, useStockLevels, useStockProfile } from '../../api/hooks';
import { SearchField } from '../../components/Field';
import { Card, Empty, ErrorBox, Led, Loaded, Meta, RealMoneyBadge, RealMoneyNote, Row, Section } from '../../components/ui';
import { formatPrice, formatSignedUsd, formatUsd } from '../../lib/format';
import { isReal } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { color, radius, shadow, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { accessNote, levelMeta, splitPopular, unlocksAt } from './access';
import { MoneySkeleton } from './parts';
import { recurringDetail } from './stockSchedule';
import { marketText, sharesText, stocksAreOff } from './stocks';

// The Trade tab's Stocks side: the market's hours, the stock account's cash and holdings, and search (funds, then
// stocks, before anything is typed). What your stock access doesn't allow yet says where it unlocks (access.ts). A
// stock opens its own page, with Buy and Sell. The account is a paper one (pretend money), or, with real money on,
// the owner's real-money account: then REAL MONEY says so above it.

export function StocksPanel() {
  const account = useStockAccount();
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
  const real = isReal(account.data?.owner);
  return (
    <>
      <Section
        n="01"
        title="Stock money"
        meta={market ? <Meta led={<Led on={market.isOpen} tint={market.isOpen ? color.accent : color.ink2} still />}>{market.isOpen ? 'Market open' : 'Market closed'}</Meta> : undefined}
      >
        {real ? <RealMoneyNote body="Real money is on: stock orders here use real dollars in your Alpaca account." style={styles.gapBelow} /> : null}
        <Loaded q={account} skeleton={<MoneySkeleton />}>
          {(a) => <StockMoneyCard account={a} />}
        </Loaded>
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
          {real
            ? 'Prices from Alpaca (IEX feed). Orders are market orders in dollars, with real money in your Alpaca account, within the caps in Account. No commission.'
            : 'Prices from Alpaca (IEX feed). Orders are market orders in dollars, in an Alpaca paper account: pretend money, real prices and market hours. No fee.'}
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

/** Shown where stocks would be while the server has no Alpaca key. */
export function StocksOff() {
  return <Empty title="Stocks aren't switched on yet" body="Stock trading in Demo starts once this server is connected to Alpaca." />;
}

/** The stock account: its cash and the total, who it belongs to, and the market's hours. */
function StockMoneyCard({ account }: { account: StockAccount }) {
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
        {`${account.broker}, ${account.ownerName}. Its cash is separate from your crypto cash.${account.freeCash < account.cash - 0.005 ? ` The rest is kept for stock mixes${account.owner === 'osprey' ? ' on the shared Demo account' : ''} and buys waiting to fill.` : ''} Market: ${marketText(account.market)}.`}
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

/** Home's Stocks holdings: the stock account's stocks and its cash; REAL MONEY on its cash line while real money is on. */
export function StockHoldingsCard() {
  const account = useStockAccount();
  if (stocksAreOff(account.error)) return <StocksOff />;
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
  gapBelow: { marginBottom: 8 },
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
