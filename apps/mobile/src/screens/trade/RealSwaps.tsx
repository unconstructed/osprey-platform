import type { RealSwap } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRealCrypto } from '../../api/hooks';
import { SuccessMark } from '../../components/Celebrate';
import { Card, Section } from '../../components/ui';
import { formatPrice, formatQty, formatUsd, formatWhen } from '../../lib/format';
import { fillCash, latestSwap, swapReceipt, swapView, txUrl } from '../../lib/realMoney';
import { color, text } from '../../theme';
import { Link } from '../account/WalletScreen';
import { PAGE } from '../activity/paging';
import { Readout } from './parts';

// Swaps on the real book (REAL MONEY mode): one swap's state as it goes (Waiting, Sending, then Done with what it got
// and a BaseScan link, or why not), and the swaps on their way, for Activity. The server's GET /real-money says where
// each swap is; it is read every 4 seconds while one is on its way.

/** One swap, followed until it ends. `swap`: as the trade or approve answered; the latest status replaces it. */
export function SwapStatus({ swap }: { swap: RealSwap }) {
  const crypto = useRealCrypto().data?.crypto;
  const w = latestSwap(swap.id, crypto, swap);
  const view = swapView(w);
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
              { label: 'Price paid', value: formatPrice(got.price) },
              { label: 'Network fee (paid in ETH)', value: formatUsd(got.fee) },
              { label: bought ? 'You paid' : 'You got', value: formatUsd(fillCash({ side: w.side, ...got }, true).usd), strong: true },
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
  const active = crypto?.activeSwaps ?? [];
  if (active.length === 0) return null;
  return (
    <Section n={n} title="On their way">
      <Card>
        {active.map((w, i) => {
          const view = swapView(w);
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
  gap8: { marginTop: 8 },
  grow: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  lines: { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: color.line },
  row: { paddingHorizontal: 16, paddingVertical: 12 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
});
