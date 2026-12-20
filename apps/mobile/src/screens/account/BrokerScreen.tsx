import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import * as api from '../../api/client';
import { AFTER_BROKER_CHANGE, invalidate, useApi, useRun, useStockAccount } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Notice } from '../../components/StateView';
import { Button, Card, ConfirmSheet, ErrorBox, Led, Meta, RealMoneyBadge, Row, Section } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { isReal, ownPaperWords } from '../../lib/realMoney';
import { closeSignIn, connectWithSignIn, openSignInWindow, type SignInOutcome } from '../../lib/signInSheet';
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
  const [outcome, setOutcome] = useState<SignInOutcome | null>(null);
  const off = stocksAreOff(account.error);
  const a = account.data;
  const s = status.data;
  const words = ownPaperWords(a?.owner);
  // Connected or disconnected elsewhere: the account shown, and its stock mixes and rules, must follow (the status
  // itself just came in).
  const [seen, setSeen] = useState<boolean | null>(null);
  if (s && s.connected !== seen) {
    setSeen(s.connected);
    if (seen !== null) void invalidate(...AFTER_BROKER_CHANGE.filter((k) => k !== 'broker'));
    // The sign-in just finished: put the app back in front.
    if (seen === false && s.connected) closeSignIn();
  }

  // Straight from the tap: on the web the sign-in window has to open before the request goes out.
  const connect = async () => {
    setOutcome(null);
    setOutcome(await connectWithSignIn(() => run(api.startAlpacaConnect)));
  };
  const continueToAlpaca = (url: string) => {
    if (openSignInWindow(url)) setOutcome({ kind: 'opened' });
  };
  const disconnect = async () => {
    await run(api.disconnectAlpaca, { invalidates: AFTER_BROKER_CHANGE, success: words.disconnected });
    setConfirm(false);
  };

  return (
    <ScreenFrame title="Stock broker">
      <Section
        n="01"
        title="Alpaca"
        meta={isReal(a?.owner) ? <RealMoneyBadge /> : <Meta led={<Led on={!!a} tint={color.ink} />}>{a ? 'Paper account' : off ? 'Not switched on' : 'Checking'}</Meta>}
      >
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
            <Row first label="Your stock orders go to" detail={`${a.broker}: ${a.ownerName}`} right={isReal(a.owner) ? <RealMoneyBadge /> : undefined} />
            <Row label="Stock cash" value={formatUsd(a.cash)} />
            <Row label="Stocks and cash" value={formatUsd(a.equity)} />
            <Row label="Market" detail={marketText(a.market)} />
          </Card>
        )}
        <Text style={[text.fine, styles.gap8]}>
          {isReal(a?.owner)
            ? 'Real money is on: your real-money account at Alpaca, within the caps under Real money. Alpaca keeps the record of your cash, holdings and orders. Turn it off under Real money to go back to a paper account.'
            : 'A paper account: Alpaca’s pretend money, with real prices, market hours and fills. Alpaca keeps the record of your cash, holdings and orders. Other brokers come later, through SnapTrade.'}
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
              <Text style={text.body}>{words.connected}</Text>
              <Button label="Disconnect" variant="secondary" onPress={() => setConfirm(true)} style={styles.gap16} />
            </Card>
          ) : (
            <Card padded>
              <Text style={text.body}>
                Trade stocks in your own Alpaca paper account instead of Osprey&apos;s shared one. Alpaca&apos;s own page opens over the app: sign in there and pick a paper account.
              </Text>
              <Button label="Connect with Alpaca" variant="primary" onPress={() => void connect()} loading={busy} style={styles.gap16} />
              {outcome?.kind === 'link' ? (
                <Notice
                  tone="info"
                  body="Your browser didn't open Alpaca's window. Continue to Alpaca to sign in there."
                  action={{ label: 'Continue to Alpaca', onPress: () => continueToAlpaca(outcome.url) }}
                  style={styles.gap16}
                />
              ) : outcome?.kind === 'failed' ? (
                <Notice tone="error" body={outcome.message} action={{ label: 'Try again', onPress: () => void connect(), loading: busy }} style={styles.gap16} />
              ) : null}
            </Card>
          )}
        </Section>
      )}

      <ConfirmSheet
        visible={confirm}
        title="Disconnect Alpaca?"
        body={words.disconnectBody}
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
