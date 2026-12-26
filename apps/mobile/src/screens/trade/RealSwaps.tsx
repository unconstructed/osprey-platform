import type { RealSwap } from '@osprey/shared';
import { Linking, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';

import * as api from '../../api/client';
import { useApi, useCryptoAt, useRealCrypto } from '../../api/hooks';
import { SuccessMark } from '../../components/Celebrate';
import { Card, Section } from '../../components/ui';
import { formatPrice, formatQty, formatUsd, formatWhen } from '../../lib/format';
import { COINBASE_FEES, fillCash, latestSwap, SWAP_BY, SWAP_FEES, SWAP_TERMS, swapReceipt, swapView, txUrl } from '../../lib/realMoney';
import { color, text } from '../../theme';
import { Link } from '../account/WalletScreen';
import { PAGE } from '../activity/paging';
import { Readout } from './parts';

// Swaps on the real book (REAL MONEY mode): what one costs and whose terms it is under, one swap's state as it goes
// (waiting, setting up or finding a price, then Done with what it got and a BaseScan link, or why not), and the swaps on
// their way, for Activity. The server's GET /real-money says where each swap is; it is read every 4 seconds while one
// is on its way.

/** What a swap costs, who makes it and its terms: CoW Protocol's own terms ask every app to say so before a trade, so
 * this is never folded away. */
export function SwapTerms({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <View style={style}>
      <Text style={text.fine}>{SWAP_FEES}</Text>
      <Text style={[text.fine, styles.gap4]}>
        {`${SWAP_BY}. Trades are subject to the `}
        <Text accessibilityRole="link" onPress={() => void Linking.openURL(SWAP_TERMS.url)} style={styles.terms}>
          {SWAP_TERMS.label}
        </Text>
        .
      </Text>
    </View>
  );
}

/** What a trade costs where this crypto trades: CoW's fees and terms on Base, Coinbase's own fee in your Coinbase. */
export function TradeTerms({ style }: { style?: StyleProp<ViewStyle> }) {
  return useCryptoAt().coinbase ? <Text style={[text.fine, style as TextStyle]}>{COINBASE_FEES}</Text> : <SwapTerms style={style} />;
}

/** One swap, followed until it ends. `swap`: as the trade or approve answered; the latest status replaces it. */
export function SwapStatus({ swap }: { swap: RealSwap }) {
  const crypto = useRealCrypto().data?.crypto;
  const at = useCryptoAt();
  const w = latestSwap(swap.id, crypto, swap);
  const view = swapView(w, at.coinbase ? 'coinbase' : 'real');
  // Done: what it got, from its fills in Activity (the same first page Activity shows).
  const activity = useApi(view.ok ? 'activity' : null, () => api.getActivity({ limit: PAGE }));
  const got = view.ok ? swapReceipt(w, activity.data) : null;
  const bought = w.side === 'buy';
  return (
    <View accessibilityLiveRegion="polite" aria-live="polite">
      <View style={styles.head}>
        {view.done ? <SuccessMark size={40} glyph={view.ok ? 'check' : 'dash'} haptic={view.ok} /> : null}
        <View style={styles.grow}>
          <Text style={text.label}>{`${bought ? 'Buy' : 'Sell'} ${formatUsd(w.usd)} of ${w.coin}`}</Text>
          <Text style={[text.heading, styles.gap4]}>{view.title}</Text>
        </View>
      </View>
      <Text style={[text.body, styles.gap8]}>{view.body}</Text>
      {got ? (
        <View style={styles.lines}>
          <Readout
            lines={[
              { label: bought ? 'You got' : 'You sold', value: `${formatQty(got.qty)} ${w.coin}` },
              { label: 'Price', value: formatPrice(got.price) },
              { label: 'Fees', value: formatUsd(got.fee) },
              { label: bought ? 'You paid, fees included' : 'You got, after fees', value: formatUsd(fillCash({ side: w.side, ...got }).usd), strong: true },
            ]}
          />
        </View>
      ) : null}
      {w.txHash ? <Link label="See it on BaseScan" url={txUrl(w.txHash)} /> : null}
    </View>
  );
}

/** Activity in REAL MONEY mode: the swaps on their way, in the order they go out. Nothing while none are. */
export function ActiveSwapsSection({ n }: { n: string }) {
  const crypto = useRealCrypto().data?.crypto;
  const at = useCryptoAt();
  const active = crypto?.activeSwaps ?? [];
  if (active.length === 0) return null;
  return (
    <Section n={n} title="On their way">
      <Card>
        {active.map((w, i) => {
          const view = swapView(w, at.coinbase ? 'coinbase' : 'real');
          return (
            <View key={w.id} style={[styles.row, i > 0 && styles.rule]}>
              <Text style={text.name}>{`${w.side === 'buy' ? 'Buy' : 'Sell'} ${formatUsd(w.usd)} of ${w.coin}`}</Text>
              <Text style={[text.small, styles.gap4]}>{`${view.title} · since ${formatWhen(w.createdAt)}`}</Text>
            </View>
          );
        })}
      </Card>
    </Section>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  terms: { textDecorationLine: 'underline', color: color.ink },
  gap8: { marginTop: 8 },
  grow: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  lines: { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: color.line },
  row: { paddingHorizontal: 16, paddingVertical: 12 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
});
