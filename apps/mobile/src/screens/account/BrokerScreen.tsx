import { useState } from 'react';
import { Linking, StyleSheet, Text } from 'react-native';

import * as api from '../../api/client';
import { AFTER_BROKER_CHANGE, invalidate, useApi, useRun, useStockAccount } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, ErrorBox, Led, Meta, Row, Section } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { color, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { marketText, stocksAreOff } from '../trade/stocks';

// Account's stock broker: which Alpaca paper account stock orders go to (your own once connected, else Osprey's),
// its money and the market's hours; connect your own with Alpaca's sign-in, or disconnect it.

/** While this screen is open, check every few seconds: the sign-in finishes in another tab or app. */
const STATUS_POLL_MS = 5_000;

export function BrokerScreen() {
  const account = useStockAccount();
  const status = useApi('broker', api.getBrokerStatus, { pollMs: STATUS_POLL_MS });
  const { run, busy } = useRun();
  const [confirm, setConfirm] = useState(false);
  const off = stocksAreOff(account.error);
  const a = account.data;
  const s = status.data;
  // Connected or disconnected elsewhere: the account shown, and its stock mixes and rules, must follow (the status
  // itself just came in).
  const [seen, setSeen] = useState<boolean | null>(null);
  if (s && s.connected !== seen) {
    setSeen(s.connected);
    if (seen !== null) void invalidate(...AFTER_BROKER_CHANGE.filter((k) => k !== 'broker'));
  }

  const connect = async () => {
    const r = await run(api.startAlpacaConnect);
    if (r) await Linking.openURL(r.url);
  };
  const disconnect = async () => {
    await run(api.disconnectAlpaca, { invalidates: AFTER_BROKER_CHANGE, success: 'Disconnected. Demo stocks use Osprey’s paper account again.' });
    setConfirm(false);
  };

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

      {off ? null : (
        <Section n="02" title="Your own paper account" meta={s ? <Meta led={<Led on={s.connected} tint={color.accent} />}>{s.connected ? 'Connected' : 'Not connected'}</Meta> : undefined}>
          {!s ? (
            status.error ? <ErrorBox error={status.error} onRetry={() => void status.refresh()} retrying={status.refreshing} /> : <RowsSkeleton label="Checking" rows={1} />
          ) : !s.available ? (
            <Card padded>
              <Text style={text.body}>Connecting your own Alpaca account isn&apos;t set up on this server yet. Until then, Demo stocks use Osprey&apos;s paper account.</Text>
            </Card>
          ) : s.connected ? (
            <Card padded>
              <Text style={text.body}>Your stock orders go to your own Alpaca paper account. Osprey never sees your Alpaca password, and the app never holds the access.</Text>
              <Button label="Disconnect" variant="secondary" onPress={() => setConfirm(true)} style={styles.gap16} />
            </Card>
          ) : (
            <Card padded>
              <Text style={text.body}>
                Trade stocks in your own Alpaca paper account instead of Osprey&apos;s shared one. You sign in on Alpaca&apos;s own page and pick a paper account; then come back here.
              </Text>
              <Button label="Connect with Alpaca" variant="primary" onPress={() => void connect()} loading={busy} style={styles.gap16} />
            </Card>
          )}
        </Section>
      )}

      <ConfirmSheet
        visible={confirm}
        title="Disconnect Alpaca?"
        body="Osprey forgets its access to your paper account. Nothing there is sold or moved. Demo stocks use Osprey's shared paper account again. To remove Osprey at Alpaca too, do it in Alpaca's dashboard."
        confirmLabel="Disconnect"
        cancelLabel="Stay connected"
        danger
        busy={busy}
        onConfirm={() => void disconnect()}
        onCancel={() => setConfirm(false)}
      />
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  clip: { overflow: 'hidden' },
});
