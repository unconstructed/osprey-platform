import type { TradeCoin } from '@osprey/shared';
import type { ReactNode } from 'react';
import { StyleSheet, Text } from 'react-native';

import { coinName, useRealTradeCoins } from '../../state/coins';
import { listCoins } from '../account/logic';
import { invalidate, useAccount } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Card, Empty, ErrorBox, Led, Loaded, Meta, PRETEND_TRADE, RealMoneyBadge, Row, Section } from '../../components/ui';
import { usePriceHealth } from '../../hooks/prices';
import { usePullToRefresh } from '../../hooks/refresh';
import { formatQty, formatUsd, formatWhen } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { usePrices } from '../../state/prices';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { useOrder, type OrderInput } from './OrderPanel';
import { useRealOrder } from './RealOrderPanel';
import { CoinChart } from './CoinChart';
import { PriceMeta } from './parts';
import { freeQty, sleeveQty } from './tradeMath';

/** One coin: its live price, what you hold, buy and sell (the action pinned in the thumb zone). In REAL MONEY mode,
 * a hand swap on Base (RealOrderPanel), for the real coins only. */
export function CoinScreen({ coin }: { coin: TradeCoin }) {
  const { me, mode } = useSession();
  const realCoins = useRealTradeCoins(mode === 'real');
  // A new account (Demo reset) starts the order afresh: no receipt from the old one.
  if (mode !== 'real') return <DemoCoin key={me.accountId} coin={coin} />;
  if (!realCoins.includes(coin)) {
    return (
      <ScreenFrame title={coinName(coin)}>
        <Empty title={`${coin} isn't on real money`} body={`Real money trades ${listCoins(realCoins)} on Base for now. Switch to Demo to trade ${coin}.`} />
      </ScreenFrame>
    );
  }
  return <RealCoin key={me.accountId} coin={coin} />;
}

function useOrderInput(coin: TradeCoin): OrderInput {
  const account = useAccount();
  const { quotes, stale } = usePrices();
  const { me } = useSession();
  const a = account.data;
  return { coin, price: quotes[coin]?.price, stale, cash: a ? a.free.cash : null, heldQty: a ? freeQty(a, coin) : 0, maxPerTradeUsd: me.limits.maxPerTradeUsd };
}

function DemoCoin({ coin }: { coin: TradeCoin }) {
  const order = useOrder(useOrderInput(coin));
  return <CoinBody coin={coin} order={order} real={false} />;
}

function RealCoin({ coin }: { coin: TradeCoin }) {
  const order = useRealOrder(useOrderInput(coin));
  return <CoinBody coin={coin} order={order} real />;
}

function CoinBody({ coin, order, real }: { coin: TradeCoin; order: { form: ReactNode; action: ReactNode }; real: boolean }) {
  const account = useAccount();
  const { quotes } = usePrices();
  const health = usePriceHealth();
  const nav = useNav();
  const quote = quotes[coin];
  const price = quote?.price;
  const a = account.data;
  const refresh = usePullToRefresh(() => {
    void account.refresh();
    void invalidate('prices', 'priceHistory');
  }, account.refreshing);

  return (
    <ScreenFrame title={coinName(coin)} pinned={order.action} refresh={refresh}>
      <Section n="01" title={`${coin} price`} meta={<PriceMeta />}>
        <CoinChart coin={coin} live={price} />
        <Text style={[text.fine, styles.gap4]}>
          {quote ? `Prices from Coinbase; the live price as of ${formatWhen(quote.at)}.` : health === 'loading' ? 'Waiting for the live price.' : 'No live price right now.'}
        </Text>
      </Section>

      <Section n="02" title="You hold">
        <Loaded q={account} skeleton={<RowsSkeleton label="Loading what you hold" rows={2} />}>
          {(acc) => {
            const free = freeQty(acc, coin);
            const sleeves = sleeveQty(acc, coin);
            return (
              <Card style={styles.clip}>
                <Row first label="Yours to trade" detail={`${formatQty(free)} ${coin}`} value={price ? formatUsd(free * price) : '—'} />
                {sleeves > 0 ? (
                  <Row
                    label="In your strategies"
                    detail={`${formatQty(sleeves)} ${coin}. Strategies trade this part.`}
                    value={price ? formatUsd(sleeves * price) : '—'}
                    onPress={() => nav.selectTab('strategies')}
                  />
                ) : null}
                <Row label="Free cash" value={formatUsd(acc.free.cash)} />
              </Card>
            );
          }}
        </Loaded>
      </Section>

      <Section n="03" title="Buy or sell" meta={real ? <RealMoneyBadge /> : <Meta led={<Led on tint={color.mustard} still />}>Demo</Meta>}>
        {account.error && !a ? (
          <ErrorBox error={account.error} onRetry={() => void account.refresh()} retrying={account.refreshing} />
        ) : (
          <Card padded>{order.form}</Card>
        )}
        <Text style={[text.fine, styles.gap8]}>
          {real
            ? 'A swap on Base from your own wallet. Hand swaps use your free cash and coins, not what your strategies hold.'
            : `${PRETEND_TRADE}. Hand trades use your free cash and coins, not what your strategies hold.`}
        </Text>
      </Section>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  clip: { overflow: 'hidden' },
});
