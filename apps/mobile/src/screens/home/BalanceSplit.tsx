import type { StockAccount } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Icon } from '../../components/Icon';
import { RealMoneyBadge, Tap } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { isReal } from '../../lib/realMoney';
import { color, text } from '../../theme';
import { Readout } from '../trade/parts';
import { splitHead, splitNote } from './summary';

// Under Home's balance: the two Demo balances it adds up, on tap. Crypto money is kept by Osprey; stock money is the
// Alpaca paper account's. Nothing moves between them (owner, 2026-12-14). With real money on (the owner only) the
// stock account is real money: it is left out of the pretend total and shown on its own, under REAL MONEY.

export function BalanceSplit({ cryptoUsd, stocks, stocksError }: { cryptoUsd: number | null; stocks: StockAccount | undefined; stocksError?: string }) {
  const [open, setOpen] = useState(false);
  const real = !!stocks && isReal(stocks.owner);
  const stockLine = stocks ? formatUsd(stocks.equity) : stocksError ? "Didn't load" : 'Loading';
  const crypto = { label: 'Crypto (Osprey Demo)', value: cryptoUsd === null ? '—' : formatUsd(cryptoUsd) };
  return (
    <View style={styles.wrap}>
      <Tap feedback="highlight" haptic="select" onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={styles.head}>
        <Text style={[text.fine, styles.shrink]}>{splitHead(cryptoUsd, stocks, !!stocksError)}</Text>
        <View style={open && styles.flip}>
          <Icon name="chevronDown" size={16} color={color.ink2} />
        </View>
      </Tap>
      {open ? (
        <View style={styles.body}>
          {real && stocks ? (
            <>
              <Readout lines={[crypto]} />
              <RealMoneyBadge style={styles.gap12} />
              <View style={styles.gap8}>
                <Readout
                  lines={[
                    { label: 'Real-money stocks (Alpaca)', value: stockLine },
                    { label: 'Stock cash, part of stocks', value: formatUsd(stocks.cash) },
                  ]}
                />
              </View>
            </>
          ) : (
            <Readout
              lines={[
                crypto,
                { label: stocks ? `Stocks (${stocks.broker})` : 'Stocks', value: stockLine },
                ...(stocks ? [{ label: 'Stock cash, part of stocks', value: formatUsd(stocks.cash) }] : []),
              ]}
            />
          )}
          <Text style={[text.fine, styles.gap8]}>{stocksError ?? splitNote(stocks)}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 8 },
  head: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  shrink: { flexShrink: 1, textAlign: 'center' },
  body: { paddingTop: 4 },
  gap8: { marginTop: 8 },
  gap12: { marginTop: 12 },
  flip: { transform: [{ rotate: '180deg' }] },
});
