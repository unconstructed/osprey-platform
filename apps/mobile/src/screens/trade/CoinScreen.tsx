import { COIN_NAMES, type TradeCoin } from '@osprey/shared';
import { StyleSheet, Text } from 'react-native';

import { useAccount } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Card, Led, Loaded, Meta, PRETEND_TRADE, Row, Section } from '../../components/ui';
import { formatPrice, formatQty, formatUsd, formatWhen } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { usePrices } from '../../state/prices';
import { useSession } from '../../state/session';
import { color, font, text } from '../../theme';
import { OrderPanel } from './OrderPanel';
import { freeQty, sleeveQty } from './tradeMath';

/** One coin: its live price, what you hold, buy and sell. */
export function CoinScreen({ coin }: { coin: TradeCoin }) {
  const account = useAccount();
  const { quotes, stale, offline } = usePrices();
  const { me } = useSession();
  const nav = useNav();
  const quote = quotes[coin];
  const price = quote?.price;

  return (
    <ScreenFrame title={COIN_NAMES[coin]}>
      <Section n="01" title={`${coin} price`} meta={<Meta led={<Led on={!stale} />}>{offline ? 'Prices offline' : stale ? 'Out of date' : 'Live'}</Meta>}>
        <Card padded>
          <Text style={text.label}>{COIN_NAMES[coin]}</Text>
          <Text style={styles.price}>{price ? formatPrice(price) : '—'}</Text>
          <Text style={[text.fine, styles.gap4]}>{quote ? `From Coinbase, as of ${formatWhen(quote.at)}` : 'Waiting for the live price'}</Text>
        </Card>
      </Section>

      <Section n="02" title="You hold">
        <Loaded q={account}>
          {(a) => {
            const free = freeQty(a, coin);
            const sleeves = sleeveQty(a, coin);
            return (
              <Card>
                <Row first label="Yours to trade" detail={`${formatQty(free)} ${coin}`} value={price ? formatUsd(free * price) : '—'} />
                {sleeves > 0 ? (
                  <Row
                    label="In your strategies"
                    detail={`${formatQty(sleeves)} ${coin}. Strategies trade this part.`}
                    value={price ? formatUsd(sleeves * price) : '—'}
                    onPress={() => nav.selectTab('strategies')}
                  />
                ) : null}
                <Row label="Free cash" value={formatUsd(a.free.cash)} />
              </Card>
            );
          }}
        </Loaded>
      </Section>

      <Section n="03" title="Buy or sell" meta={<Meta led={<Led on tint={color.mustard} />}>Demo</Meta>}>
        <Loaded q={account}>
          {(a) => (
            <Card padded>
              <OrderPanel key={me.accountId} coin={coin} price={price} stale={stale} cash={a.free.cash} heldQty={freeQty(a, coin)} maxPerTradeUsd={me.limits.maxPerTradeUsd} />
            </Card>
          )}
        </Loaded>
        <Text style={[text.fine, styles.gap8]}>{`${PRETEND_TRADE}. Hand trades use your free cash and coins, not what your strategies hold.`}</Text>
      </Section>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  price: { marginTop: 4, fontFamily: font.light, fontSize: 39, lineHeight: 48, letterSpacing: -0.8, color: color.ink, fontVariant: ['tabular-nums'] },
});
