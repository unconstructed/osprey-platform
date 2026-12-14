import type { StockAccount } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Icon } from '../../components/Icon';
import { Tap } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { color, text } from '../../theme';
import { Readout } from '../trade/parts';

// Under Home's balance: the two Demo balances it adds up, on tap. Crypto money is kept by Osprey; stock money is the
// Alpaca paper account's. Nothing moves between them (owner, 2026-12-14).

export function BalanceSplit({ cryptoUsd, stocks, stocksError }: { cryptoUsd: number | null; stocks: StockAccount | undefined; stocksError?: string }) {
  const [open, setOpen] = useState(false);
  const stockLine = stocks ? formatUsd(stocks.equity) : stocksError ? "Didn't load" : 'Loading';
  return (
    <View style={styles.wrap}>
      <Tap feedback="highlight" haptic="select" onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={styles.head}>
        <Text style={text.fine}>{`Crypto ${cryptoUsd === null ? '…' : formatUsd(cryptoUsd)} · Stocks ${stockLine}`}</Text>
        <View style={open && styles.flip}>
          <Icon name="chevronDown" size={16} color={color.ink2} />
        </View>
      </Tap>
      {open ? (
        <View style={styles.body}>
          <Readout
            lines={[
              { label: 'Crypto (Osprey Demo)', value: cryptoUsd === null ? '—' : formatUsd(cryptoUsd) },
              { label: stocks ? `Stocks (${stocks.broker})` : 'Stocks', value: stockLine },
              ...(stocks ? [{ label: 'Stock cash, part of stocks', value: formatUsd(stocks.cash) }] : []),
            ]}
          />
          <Text style={[text.fine, styles.gap8]}>
            {stocksError ?? 'Two separate pretend balances, shown as one total: crypto cash buys coins, stock cash buys stocks. The chart and its change are crypto only for now.'}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 8 },
  head: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  body: { paddingTop: 4 },
  gap8: { marginTop: 8 },
  flip: { transform: [{ rotate: '180deg' }] },
});
