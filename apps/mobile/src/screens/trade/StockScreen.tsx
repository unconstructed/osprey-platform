import { StyleSheet, Text } from 'react-native';

import * as api from '../../api/client';
import { invalidate, useApi, useRealMoney, useStockAccount, useStockLevels, useStockProfile } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Card, ErrorBox, Led, Loaded, Meta, RealMoneyBadge, RealMoneyNote, Row, Section } from '../../components/ui';
import { usePullToRefresh } from '../../hooks/refresh';
import { formatSignedUsd, formatUsd, formatWhen } from '../../lib/format';
import { capsText, isReal, realMoneyFor } from '../../lib/realMoney';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { lockedReason } from './access';
import { PriceChart } from './CoinChart';
import { useStockOrder } from './StockOrderPanel';
import { StocksOff } from './StocksPanel';
import { heldValue, marketText, noStockAccount, sharesText, stocksAreOff } from './stocks';

const QUOTE_POLL_MS = 15_000;

/** One stock or fund: its price and chart, what you hold, and Buy / Sell in dollars (the action in the thumb zone). */
export function StockScreen({ symbol, name }: { symbol: string; name: string }) {
  const { me, paper } = useSession();
  const account = useStockAccount();
  const quote = useApi(`stockQuotes:${symbol}`, () => api.getStockQuotes([symbol]), { pollMs: QUOTE_POLL_MS });
  const q = quote.data?.[0];
  const price = q?.price ?? undefined;
  const market = account.data?.market;
  // Your stock access: a buy it doesn't allow is off, with why. The API checks again.
  const profile = useStockProfile();
  const guide = useStockLevels();
  const locked = q && profile.data && guide.data ? lockedReason(q.kind, profile.data, guide.data) : null;
  // Real money (the owner only): its caps, checked before Review. The stock account says whether it is in use.
  const realMoney = realMoneyFor(useRealMoney().data);
  const real = isReal(account.data?.owner);
  const order = useStockOrder({ symbol, name: q?.name ?? name, price, account: account.data, market, maxPerTradeUsd: me.limits.maxPerTradeUsd, locked, realMoney });
  const refresh = usePullToRefresh(() => {
    void account.refresh();
    void profile.refresh();
    void guide.refresh();
    void invalidate('stockQuotes', 'stockHistory');
  }, account.refreshing || quote.refreshing || profile.refreshing || guide.refreshing);

  const blocked = noStockAccount(account.error);
  if (stocksAreOff(account.error)) {
    return (
      <ScreenFrame title={name}>
        <StocksOff />
      </ScreenFrame>
    );
  }
  return (
    <ScreenFrame title={q?.name ?? name} pinned={blocked ? undefined : order.action} refresh={refresh}>
      <Section
        n="01"
        title={`${symbol} price`}
        meta={market ? <Meta led={<Led on={market.isOpen} tint={market.isOpen ? color.accent : color.ink2} still />}>{market.isOpen ? 'Market open' : 'Market closed'}</Meta> : undefined}
      >
        <PriceChart name={q?.name ?? name} cacheKey={`stockHistory:${symbol}`} load={(r) => api.getStockHistory(symbol, r)} live={price} />
        <Text style={[text.fine, styles.gap4]}>
          {q?.at ? `Prices from Alpaca (IEX); the last trade as of ${formatWhen(q.at)}.` : 'Waiting for the price.'}
          {market ? ` Market: ${marketText(market)}.` : ''}
        </Text>
      </Section>

      {blocked ? (
        <Section n="02" title="Buy or sell">
          <StocksOff />
        </Section>
      ) : (
        <>
      <Section n="02" title="You hold">
        <Loaded q={account} skeleton={<RowsSkeleton label="Loading what you hold" rows={2} />}>
          {(a) => {
            const held = heldValue(a, symbol);
            const p = a.positions.find((x) => x.symbol === symbol);
            return (
              <Card style={styles.clip}>
                <Row
                  first
                  label="Shares"
                  detail={`${held.qty} ${symbol}${p ? ` · ${formatSignedUsd(p.gainUsd)} so far` : ''}${p && p.inMixesQty > 0 ? ` · ${sharesText(p.inMixesQty)} in stock mixes` : ''}`}
                  value={formatUsd(held.usd)}
                />
                <Row label="Free cash" detail={`${a.broker}, ${a.ownerName}${a.freeCash < a.cash - 0.005 ? ` · ${formatUsd(a.cash)} in all` : ''}`} value={formatUsd(a.freeCash)} />
              </Card>
            );
          }}
        </Loaded>
      </Section>

      <Section n="03" title="Buy or sell" meta={real ? <RealMoneyBadge /> : undefined}>
        {real ? <RealMoneyNote body={`This uses real dollars in your Alpaca account. ${realMoney ? capsText(realMoney) : ''}`.trim()} style={styles.gapBelow} /> : null}
        {account.error && !account.data ? (
          <ErrorBox error={account.error} onRetry={() => void account.refresh()} retrying={account.refreshing} />
        ) : (
          <Card padded>{order.form}</Card>
        )}
        <Text style={[text.fine, styles.gap8]}>
          {`${paper ? 'Paper' : 'Real'} money at real prices, in your own ${paper ? 'paper ' : ''}account at Alpaca.`}
        </Text>
      </Section>
        </>
      )}
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gapBelow: { marginBottom: 8 },
  clip: { overflow: 'hidden' },
});
