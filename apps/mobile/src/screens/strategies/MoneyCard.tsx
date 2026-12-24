import type { AutoTopUp, AutoTopUpChange } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { AmountField, Button, Card, Choice, Segmented, Toggle } from '../../components/ui';
import { checkAmount, formatUsd } from '../../lib/format';
import { color, text } from '../../theme';
import { moneyMove, topUpText, type MoveKind } from './logic';
import { shared } from './parts';

const MOVES: { value: MoveKind; label: string }[] = [
  { value: 'add', label: 'Add' },
  { value: 'takeOut', label: 'Take out' },
];
const EVERY = ['week', 'month'] as const;

type Props = {
  putIn: number;
  /** Its own cash now: the most that can come back out. */
  cash: number;
  /** Free cash to add from; undefined while it loads. */
  free: number | undefined;
  /** The least a strategy keeps. */
  min: number;
  /** What happens to money added. */
  addNote: string;
  topUp: AutoTopUp | null;
  /** Sends the new total put in; true when it was saved. */
  onMove: (allocationUsd: number, done: string) => Promise<boolean>;
  onTopUp: (change: AutoTopUpChange, done: string) => Promise<boolean>;
  busy: boolean;
};

/** A strategy's money: what's in it, add or take out, and auto top-up. Crypto strategies and stock mixes. */
export function MoneyCard({ putIn, cash, free, min, addNote, topUp, onMove, onTopUp, busy }: Props) {
  const [kind, setKind] = useState<MoveKind>('add');
  const [amount, setAmount] = useState('');
  const move = moneyMove(kind, { putIn, cash, free, min });
  const { usd } = checkAmount(amount, { max: move.max });

  const submit = async () => {
    if (usd === null) return;
    const total = Math.round((putIn + (kind === 'add' ? usd : -usd)) * 100) / 100;
    if (await onMove(total, kind === 'add' ? `${formatUsd(usd)} added` : `${formatUsd(usd)} is back in free cash`)) setAmount('');
  };

  return (
    <Card padded>
      <View style={shared.between}>
        <Fact label="You put in" value={putIn} />
        <Fact label="Its cash now" value={cash} />
      </View>
      <Segmented options={MOVES} value={kind} onChange={(k) => { setKind(k); setAmount(''); }} accessibilityLabel="Add or take out money" style={shared.gap16} />
      <View style={shared.gap16}>
        <AmountField label={kind === 'add' ? 'Amount to add' : 'Amount to take out'} value={amount} onChange={setAmount} max={move.max} hint={move.hint} />
      </View>
      {kind === 'add' ? <Text style={[text.fine, shared.gap8]}>{addNote}</Text> : null}
      <Button
        label={`${kind === 'add' ? 'Add' : 'Take out'}${usd !== null ? ` ${formatUsd(usd)}` : ''}`}
        onPress={() => void submit()}
        disabled={usd === null || move.max === undefined}
        loading={busy}
        style={shared.gap16}
      />
      <TopUp topUp={topUp} onTopUp={onTopUp} busy={busy} />
    </Card>
  );
}

function Fact({ label, value }: { label: string; value: number }) {
  return (
    <View style={shared.grow}>
      <Text style={text.label}>{label}</Text>
      <Text style={[text.heading, shared.gap4]}>{formatUsd(value)}</Text>
    </View>
  );
}

function TopUp({ topUp, onTopUp, busy }: Pick<Props, 'topUp' | 'onTopUp' | 'busy'>) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(topUp ? String(topUp.usd) : '');
  const [every, setEvery] = useState<AutoTopUp['every']>(topUp?.every ?? 'month');
  const { usd } = checkAmount(amount, { min: 1 });
  const on = topUp !== null || open;
  const changed = usd !== null && (usd !== topUp?.usd || every !== topUp.every);

  const toggle = async (next: boolean) => {
    if (next || topUp === null) return setOpen(next);
    if (await onTopUp(null, 'Auto top-up is off')) setOpen(false);
  };

  return (
    <View style={styles.topUp}>
      <Toggle label="Auto top-up" value={on} onChange={(v) => void toggle(v)} hint={topUp ? topUpText(topUp) : 'Adds free cash on a schedule.'} disabled={busy} />
      {on ? (
        <>
          <View style={shared.gap8}>
            <AmountField label="Each time" value={amount} onChange={setAmount} min={1} />
          </View>
          <View style={shared.gap16}>
            <Choice label="How often" options={EVERY} value={every} onChange={setEvery} format={(e) => (e === 'week' ? 'Every Monday' : '1st of the month')} />
          </View>
          <Text style={[text.fine, shared.gap8]}>Skipped if you don&apos;t have enough free cash, or while it&apos;s paused.</Text>
          {changed ? (
            <Button
              label={topUp ? 'Save auto top-up' : 'Turn on auto top-up'}
              variant="secondary"
              onPress={() => usd !== null && void onTopUp({ usd, every }, 'Auto top-up saved')}
              loading={busy}
              style={shared.gap16}
            />
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  topUp: { marginTop: 20, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.borderSubtle },
});
