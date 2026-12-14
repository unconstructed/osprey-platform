import { StyleSheet, Text } from 'react-native';

import { useStockAccount } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Card, ErrorBox, Led, Meta, Row, Section } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { color, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { marketText, stocksAreOff } from '../trade/stocks';

// Account's stock broker: which Alpaca paper account stock orders go to, its money and the market's hours.

export function BrokerScreen() {
  const account = useStockAccount();
  const off = stocksAreOff(account.error);
  const a = account.data;
  return (
    <ScreenFrame title="Stock broker">
      <Section n="01" title="Alpaca" meta={<Meta led={<Led on={!!a} tint={color.ink} />}>{a ? 'Paper account' : off ? 'Not switched on' : 'Checking'}</Meta>}>
        {off ? (
          <Card padded>
            <Text style={text.body}>Stock trading in Demo starts once this server is connected to Alpaca.</Text>
          </Card>
        ) : account.error && !a ? (
          <ErrorBox error={account.error} onRetry={() => void account.refresh()} retrying={account.refreshing} />
        ) : !a ? (
          <RowsSkeleton label="Loading the broker" rows={3} />
        ) : (
          <Card style={styles.clip}>
            <Row first label="Your stock orders go to" detail={`${a.broker}: ${a.ownerName}`} />
            <Row label="Stock cash" value={formatUsd(a.cash)} />
            <Row label="Stocks and cash" value={formatUsd(a.equity)} />
            <Row label="Market" detail={marketText(a.market)} />
          </Card>
        )}
        <Text style={[text.fine, styles.gap8]}>
          A paper account: Alpaca&apos;s pretend money, with real prices, market hours and fills. Alpaca keeps the record of your cash, holdings and orders. Other brokers come later, through SnapTrade.
        </Text>
      </Section>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  clip: { overflow: 'hidden' },
});
