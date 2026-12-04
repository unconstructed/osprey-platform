import { COIN_NAMES } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';

import { cashMoved, feeNote, tradeTime } from '../lib/activity';
import { formatPrice, formatQty, formatSignedPct, formatSignedUsd, formatUsd } from '../lib/format';
import type { Change } from '../lib/insights';
import type { Fill } from '../lib/paper';
import { color, radius, text } from '../theme';
import { Sheet } from './Sheet';
import { CoinMark } from './ui';

// One Demo trade in full: a bottom sheet on phones, a right-hand drawer from tablet
// up. Read only. It explains the trade (where the fee went) and never offers another.

/** What a bought trade's coins are worth now. */
export type WorthNow = { valueUsd: number } & Change;

type Props = {
  /** The trade to show. Keep it set while the sheet slides away. */
  fill: Fill | null;
  visible: boolean;
  onClose: () => void;
  onClosed?: () => void;
  /** For a buy whose coin is still held, once there is a price. */
  now: WorthNow | null;
};

export function TradeDetailsSheet({ fill, visible, onClose, onClosed, now }: Props) {
  if (!fill) return null;
  const buy = fill.side === 'buy';
  const down = now !== null && Number(now.changePct.toFixed(2)) < 0;
  return (
    <Sheet visible={visible} onClose={onClose} onClosed={onClosed} kind="panel" title="Trade details">
      <View style={styles.head}>
        <CoinMark coin={fill.coin} size={40} />
        <View style={styles.headText}>
          <Text style={text.heading} numberOfLines={2}>
            {`${buy ? 'Bought' : 'Sold'} ${COIN_NAMES[fill.coin]}`}
          </Text>
          <Text style={text.readout}>{tradeTime(fill.at)}</Text>
        </View>
      </View>

      <View style={styles.list}>
        <Row label="Quantity" value={`${formatQty(fill.qty)} ${fill.coin}`} />
        <Row label="Price" value={formatPrice(fill.price)} />
        <Row label={buy ? 'Amount' : 'Value'} value={formatUsd(fill.usd)} />
        <Row label="Fee" value={formatUsd(fill.fee)} />
        <Row label="Cash" value={formatSignedUsd(cashMoved(fill))} />
        {now ? <Row label="Worth now" value={`${formatUsd(now.valueUsd)} · ${formatSignedPct(now.changePct, 2)}`} loss={down} /> : null}
        <Row label="Order" value={fill.id.slice(-6)} mono last />
      </View>

      <Text style={[text.fine, styles.note]}>{feeNote(fill)}</Text>
      <Text style={[text.fine, styles.gap8]}>Pretend money. Nothing left this device.</Text>
    </Sheet>
  );
}

function Row({ label, value, loss = false, mono = false, last = false }: { label: string; value: string; loss?: boolean; mono?: boolean; last?: boolean }) {
  return (
    <View style={[styles.row, !last && styles.rule]}>
      <Text style={text.label} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[mono ? styles.mono : text.number, styles.value, loss && styles.loss]} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  headText: { flex: 1, minWidth: 0, gap: 4 },
  // Dashed, like the order sheet's receipt.
  list: {
    marginTop: 16,
    paddingHorizontal: 16,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    borderStyle: 'dashed',
  },
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 },
  rule: { borderBottomWidth: 1, borderBottomColor: color.line },
  value: { flexShrink: 1, textAlign: 'right' },
  mono: { ...text.readout, color: color.ink, letterSpacing: 0.52 },
  loss: { color: color.loss },
  note: { marginTop: 16 },
});
