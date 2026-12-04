import { COIN_NAMES, type TradeCoin } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';

import { invalidate, useAccount } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Card, CoinMark, ErrorBox, Led, Loaded, Meta, PRETEND_TRADE, Row, Section } from '../../components/ui';
import { usePriceHealth } from '../../hooks/prices';
import { usePullToRefresh } from '../../hooks/refresh';
import { formatQty, formatUsd, formatWhen } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { usePrices } from '../../state/prices';
import { useSession } from '../../state/session';
import { color, font, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { useOrder } from './OrderPanel';
import { PriceMeta, PriceTag } from './parts';
import { freeQty, sleeveQty } from './tradeMath';

/** One coin: its live price, what you hold, buy and sell (the action pinned in the thumb zone). */
export function CoinScreen({ coin }: { coin: TradeCoin }) {
  const { me } = useSession();
  // A new account (Demo reset) starts the order afresh: no receipt from the old one.
  return <CoinBody key={me.accountId} coin={coin} />;
}

function CoinBody({ coin }: { coin: TradeCoin }) {
  const account = useAccount();
  const { quotes, stale } = usePrices();
  const health = usePriceHealth();
  const { me } = useSession();
  const nav = useNav();
  const quote = quotes[coin];
  const price = quote?.price;
  const a = account.data;
  const order = useOrder({
    coin,
    price,
    stale,
    cash: a ? a.free.cash : null,
    heldQty: a ? freeQty(a, coin) : 0,
    maxPerTradeUsd: me.limits.maxPerTradeUsd,
    onDone: () => (nav.canGoBack ? nav.back() : nav.selectTab('trade')),
  });
  const refresh = usePullToRefresh(() => {
    void account.refresh();
    void invalidate('prices');
  }, account.refreshing);

  return (
    <ScreenFrame title={COIN_NAMES[coin]} pinned={order.action} refresh={refresh}>
      <Section n="01" title={`${coin} price`} meta={<PriceMeta />}>
        <Card padded>
          <View style={styles.priceHead}>
            <CoinMark coin={coin} size={40} />
            <Text style={[text.label, styles.grow]}>{COIN_NAMES[coin]}</Text>
          </View>
          <View style={styles.gap8}>
            <PriceTag price={price} loading={health === 'loading'} style={styles.price} glyphSide="right" skeleton={{ width: 200, height: 40 }} />
          </View>
          <Text style={[text.fine, styles.gap4]}>{quote ? `From Coinbase, as of ${formatWhen(quote.at)}` : 'Waiting for the live price'}</Text>
        </Card>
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

      <Section n="03" title="Buy or sell" meta={<Meta led={<Led on tint={color.mustard} still />}>Demo</Meta>}>
        {account.error && !a ? (
          <ErrorBox error={account.error} onRetry={() => void account.refresh()} retrying={account.refreshing} />
        ) : (
          <Card padded>{order.form}</Card>
        )}
        <Text style={[text.fine, styles.gap8]}>{`${PRETEND_TRADE}. Hand trades use your free cash and coins, not what your strategies hold.`}</Text>
      </Section>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  grow: { flex: 1 },
  clip: { overflow: 'hidden' },
  priceHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  price: { fontFamily: font.light, fontSize: 39, lineHeight: 48, letterSpacing: -0.8, color: color.ink, fontVariant: ['tabular-nums'] },
});
