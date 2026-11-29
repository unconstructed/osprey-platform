import { COIN_NAMES, type AccountMode } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { ScreenFrame } from '../components/ScreenFrame';
import { Button, Card, Meta, Section } from '../components/ui';
import { formatPrice, formatQty, formatSignedUsd, formatUsd, formatWhen } from '../lib/format';
import { DEMO_START_USD, type Fill } from '../lib/paper';
import { useDemo } from '../state/demo';
import { color, text } from '../theme';

// Every pretend trade, newest first, and a way to start the Demo account over.

type Props = { mode: AccountMode; onModeChange: (mode: AccountMode) => void };

export function ActivityScreen({ mode, onModeChange }: Props) {
  const { account, reset } = useDemo();
  const [confirming, setConfirming] = useState(false);

  if (mode === 'live') {
    return (
      <ScreenFrame name="Activity" mode={mode} onModeChange={onModeChange}>
        <Section n="01" title="Activity" meta={<Meta>Live</Meta>}>
          <Card padded>
            <Text style={text.body}>Live activity comes later. Your pretend trades are under Demo.</Text>
          </Card>
        </Section>
      </ScreenFrame>
    );
  }

  const fills = account?.fills ?? [];

  return (
    <ScreenFrame name="Activity" mode={mode} onModeChange={onModeChange}>
      <Section n="01" title="Trades" meta={<Meta>{`${fills.length} ${fills.length === 1 ? 'trade' : 'trades'}`}</Meta>}>
        <Card padded={fills.length === 0}>
          {fills.length === 0 ? (
            <Text style={text.body}>No trades yet. Buy a coin in Trade.</Text>
          ) : (
            fills.map((f, i) => <FillRow key={f.id} fill={f} first={i === 0} />)
          )}
        </Card>
      </Section>

      <Section n="02" title="Demo account" meta={<Meta>{account ? `Since ${formatWhen(account.startedAt)}` : ''}</Meta>}>
        <Card padded>
          <Text style={text.body}>
            You started with {formatUsd(account?.startUsd ?? DEMO_START_USD, 0)} of pretend money. It stays on this device.
          </Text>
          <Button
            label={confirming ? 'Tap again to start over' : `Start over with ${formatUsd(DEMO_START_USD, 0)}`}
            variant={confirming ? 'ink' : 'ghost'}
            onPress={() => {
              if (confirming) reset();
              setConfirming(!confirming);
            }}
            style={styles.gap16}
          />
        </Card>
      </Section>
    </ScreenFrame>
  );
}

function FillRow({ fill, first }: { fill: Fill; first: boolean }) {
  const buy = fill.side === 'buy';
  const cash = buy ? -fill.usd : fill.usd - fill.fee;
  return (
    <View style={[styles.row, !first && styles.rule]}>
      <View style={styles.grow}>
        <Text style={text.name}>
          {buy ? 'Bought' : 'Sold'} {COIN_NAMES[fill.coin]}
        </Text>
        <Text style={[text.fine, styles.gap4]}>
          {formatQty(fill.qty)} {fill.coin} at {formatPrice(fill.price)} · fee {formatUsd(fill.fee)}
        </Text>
      </View>
      <View style={styles.end}>
        <Text style={text.number}>{formatSignedUsd(cash)}</Text>
        <Text style={[text.fine, styles.gap4]}>{formatWhen(fill.at)}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap16: { marginTop: 16 },
  grow: { flex: 1 },
  end: { alignItems: 'flex-end' },
  row: { paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 16 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
});
