import type { StockAccount, StockQuote } from '@osprey/shared';
import { useId, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useStockAccount } from '../../api/hooks';
import { SearchField } from '../../components/Field';
import { Card, Empty, ErrorBox, Led, Loaded, Meta, Row, Section } from '../../components/ui';
import { formatPrice, formatSignedUsd, formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { MoneySkeleton } from './parts';
import { marketText, stocksAreOff } from './stocks';

// The Trade tab's Stocks side: the market's hours, the paper account's cash and holdings, and search (funds first
// before anything is typed). A stock opens its own page, with Buy and Sell.

export function StocksPanel() {
  const account = useStockAccount();
  const searchId = useId();
  const [query, setQuery] = useState('');
  const trimmed = query.trim();
  const found = useApi(`stockSearch:${trimmed.toUpperCase()}`, () => api.searchStocks(trimmed));

  if (stocksAreOff(account.error)) return <StocksOff />;
  const market = account.data?.market;
  return (
    <>
      <Section
        n="01"
        title="Stock money"
        meta={market ? <Meta led={<Led on={market.isOpen} tint={market.isOpen ? color.accent : color.ink2} still />}>{market.isOpen ? 'Market open' : 'Market closed'}</Meta> : undefined}
      >
        <Loaded q={account} skeleton={<MoneySkeleton />}>
          {(a) => <StockMoneyCard account={a} />}
        </Loaded>
      </Section>

      <Section n="02" title="Stocks and funds">
        <SearchField label="Find a stock or fund" nativeID={`stocks${searchId}`} value={query} onChangeText={setQuery} placeholder="Name or symbol, like VOO or Apple" />
        <View style={styles.gap8}>
          <Loaded q={found} skeleton={<RowsSkeleton label="Searching" rows={3} />}>
            {(list) =>
              list.length === 0 ? (
                <Empty title={`No matches for “${trimmed}”`} body="Try a symbol like SPY or a name like Microsoft." action={{ label: 'Clear search', onPress: () => setQuery(''), variant: 'ghost' }} />
              ) : (
                <StockList quotes={list} heading={trimmed ? undefined : 'Popular, funds first'} />
              )
            }
          </Loaded>
        </View>
        <Text style={[text.fine, styles.gap8]}>
          Prices from Alpaca (IEX feed). Orders are market orders in dollars, in an Alpaca paper account: pretend money, real prices and market hours. No fee.
        </Text>
      </Section>
    </>
  );
}

/** Shown where stocks would be while the server has no Alpaca key. */
export function StocksOff() {
  return <Empty title="Stocks aren't switched on yet" body="Stock trading in Demo starts once this server is connected to Alpaca." />;
}

/** The paper account: its cash and the total, who it belongs to, and the market's hours. */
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
      <Text style={[text.fine, styles.note]}>{`${account.broker}, ${account.ownerName}. Its cash is separate from your crypto cash. Market: ${marketText(account.market)}.`}</Text>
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
          detail={`${p.qty} ${p.symbol} · ${formatSignedUsd(p.gainUsd)}`}
          value={formatUsd(p.valueUsd)}
          onPress={() => nav.push({ name: 'stock', symbol: p.symbol, title: p.name })}
        />
      ))}
    </>
  );
}

/** Home's Stocks holdings: the paper account's stocks and its cash. */
export function StockHoldingsCard() {
  const account = useStockAccount();
  if (stocksAreOff(account.error)) return <StocksOff />;
  if (account.error && !account.data) return <ErrorBox error={account.error} onRetry={() => void account.refresh()} retrying={account.refreshing} />;
  const a = account.data;
  if (!a) return <RowsSkeleton label="Loading stocks" rows={2} />;
  return (
    <Card style={styles.clip}>
      <StockHoldingRows account={a} first />
      <Row first={a.positions.length === 0} label="Stock cash" detail={`${a.broker}. Market: ${marketText(a.market)}.`} value={formatUsd(a.cash)} />
    </Card>
  );
}

function StockList({ quotes, heading }: { quotes: StockQuote[]; heading?: string }) {
  const nav = useNav();
  return (
    <Card style={styles.clip}>
      {heading ? <Text style={[text.label, styles.listHead]}>{heading}</Text> : null}
      {quotes.map((s, i) => (
        <Row
          key={s.symbol}
          first={!heading && i === 0}
          label={s.name}
          detail={s.symbol}
          value={s.price !== null ? formatPrice(s.price) : '—'}
          onPress={() => nav.push({ name: 'stock', symbol: s.symbol, title: s.name })}
        />
      ))}
    </Card>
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
  listHead: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
});
