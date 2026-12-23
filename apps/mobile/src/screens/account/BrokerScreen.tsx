import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import * as api from '../../api/client';
import { AFTER_BROKER_CHANGE, AFTER_REAL_MONEY_CHANGE, invalidate, useApi, useRun, useStockAccount } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Notice } from '../../components/StateView';
import { Button, Card, ConfirmSheet, ErrorBox, Led, Meta, RealMoneyBadge, Row, Section } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { isReal, LIVE_ACCOUNT_WORDS, PAPER_ACCOUNT_WORDS } from '../../lib/realMoney';
import { closeSignIn, connectWithSignIn, openSignInWindow, type SignInOutcome } from '../../lib/signInSheet';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { marketText, needsRealMoney, stocksAreOff } from '../trade/stocks';

// Account's stock broker: your own real-money Alpaca account, connected with Alpaca's sign-in; Real money in Account
// turns it on. A test server (DEV_TOOLS=1) also offers a paper account, only to try Alpaca's sign-in while Alpaca has
// not approved the app for live accounts yet: nothing in the app trades with it.

/** While this screen is open, check every few seconds: the sign-in finishes in another tab or app. */
const STATUS_POLL_MS = 5_000;

export function BrokerScreen() {
  const { me } = useSession();
  const account = useStockAccount();
  const status = useApi('broker', api.getBrokerStatus, { pollMs: STATUS_POLL_MS });
  const { run, busy } = useRun();
  const live = useRun();
  const [confirm, setConfirm] = useState<'paper' | 'live' | null>(null);
  const [outcome, setOutcome] = useState<SignInOutcome | null>(null);
  const [liveOutcome, setLiveOutcome] = useState<SignInOutcome | null>(null);
  const off = stocksAreOff(account.error);
  const waitingForReal = needsRealMoney(account.error);
  const a = account.data;
  const s = status.data;
  // Connected or disconnected elsewhere: the account shown, and its stock mixes and rules, must follow (the status
  // itself just came in).
  const [seen, setSeen] = useState<boolean | null>(null);
  if (s && s.connected !== seen) {
    setSeen(s.connected);
    if (seen !== null) void invalidate(...AFTER_BROKER_CHANGE.filter((k) => k !== 'broker'));
    // The sign-in just finished: put the app back in front.
    if (seen === false && s.connected) closeSignIn();
  }
  // The same for your real-money account: connecting or disconnecting it turns real money off.
  const liveConnected = s?.live.available ? s.live.connected : null;
  const [seenLive, setSeenLive] = useState<boolean | null>(null);
  if (s && liveConnected !== seenLive) {
    setSeenLive(liveConnected);
    if (seenLive !== null) void invalidate(...AFTER_REAL_MONEY_CHANGE);
    if (seenLive === false && liveConnected) closeSignIn();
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
    await run(api.disconnectAlpaca, { invalidates: AFTER_BROKER_CHANGE, success: PAPER_ACCOUNT_WORDS.disconnected });
    setConfirm(null);
  };
  const connectLive = async () => {
    setLiveOutcome(null);
    setLiveOutcome(await connectWithSignIn(() => live.run(api.startAlpacaLiveConnect)));
  };
  const continueLive = (url: string) => {
    if (openSignInWindow(url)) setLiveOutcome({ kind: 'opened' });
  };
  const disconnectLive = async () => {
    await live.run(api.disconnectAlpacaLive, {
      invalidates: ['broker', ...AFTER_REAL_MONEY_CHANGE],
      success: LIVE_ACCOUNT_WORDS.disconnected,
    });
    setConfirm(null);
  };

  return (
    <ScreenFrame title="Stock broker">
      <Section
        n="01"
        title="Alpaca"
        meta={isReal(a?.owner) ? <RealMoneyBadge /> : <Meta led={<Led on={!!a} tint={color.ink} />}>{off ? 'Not switched on' : waitingForReal ? 'Real money is off' : 'Checking'}</Meta>}
      >
        {off ? (
          <Card padded>
            <Text style={text.body}>Stock trading starts once this server is connected to Alpaca.</Text>
          </Card>
        ) : waitingForReal ? (
          <Card padded>
            <Text style={text.body}>
              {s?.live.available
                ? s.live.connected
                  ? 'Your account is connected. Turn on real money in Account to trade with it.'
                  : 'Connect your real-money Alpaca account below, then turn on real money in Account.'
                : "Connecting a real-money Alpaca account isn't open on this server yet."}
            </Text>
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
          Alpaca keeps the record of your cash, holdings and orders. Osprey trades within the caps under Real money in Account.
        </Text>
      </Section>

      {off || !s?.live.available ? null : (
        <Section
          n="02"
          title="Your real-money account"
          meta={<Meta led={<Led on={s.live.connected} tint={color.danger} still />}>{s.live.connected ? 'Connected' : 'Not connected'}</Meta>}
        >
          <Card padded>
            <Text style={text.body}>{s.live.connected ? LIVE_ACCOUNT_WORDS.connected : LIVE_ACCOUNT_WORDS.connect}</Text>
            {s.live.connected ? (
              <Button label="Disconnect" variant="secondary" onPress={() => setConfirm('live')} style={styles.gap16} />
            ) : (
              <>
                <Button label="Connect real-money account" variant="primary" onPress={() => void connectLive()} loading={live.busy} style={styles.gap16} />
                <SignInNotice outcome={liveOutcome} onContinue={continueLive} onRetry={() => void connectLive()} busy={live.busy} />
              </>
            )}
          </Card>
          <Text style={[text.fine, styles.gap8]}>{LIVE_ACCOUNT_WORDS.fine}</Text>
        </Section>
      )}

      {off || !me.devTools ? null : (
        <Section n="03" title="Paper account (testing)" meta={s ? <Meta led={<Led on={s.connected} tint={color.accent} />}>{s.connected ? 'Connected' : 'Not connected'}</Meta> : undefined}>
          {!s ? (
            status.error ? <ErrorBox error={status.error} onRetry={() => void status.refresh()} retrying={status.refreshing} /> : <RowsSkeleton label="Checking" rows={1} />
          ) : !s.available ? (
            <Card padded>
              <Text style={text.body}>Alpaca&apos;s sign-in isn&apos;t set up on this server yet.</Text>
            </Card>
          ) : s.connected ? (
            <Card padded>
              <Text style={text.body}>{PAPER_ACCOUNT_WORDS.connected}</Text>
              <Button label="Disconnect" variant="secondary" onPress={() => setConfirm('paper')} style={styles.gap16} />
            </Card>
          ) : (
            <Card padded>
              <Text style={text.body}>
                Tries Alpaca&apos;s sign-in with a paper account, until Alpaca approves Osprey for real-money accounts. Nothing in the app trades with it.
              </Text>
              <Button label="Connect a paper account" variant="secondary" onPress={() => void connect()} loading={busy} style={styles.gap16} />
              <SignInNotice outcome={outcome} onContinue={continueToAlpaca} onRetry={() => void connect()} busy={busy} />
            </Card>
          )}
        </Section>
      )}

      <ConfirmSheet
        visible={confirm === 'paper'}
        title="Disconnect Alpaca?"
        body={PAPER_ACCOUNT_WORDS.disconnectBody}
        confirmLabel="Disconnect"
        cancelLabel="Stay connected"
        danger
        busy={busy}
        onConfirm={() => void disconnect()}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmSheet
        visible={confirm === 'live'}
        title="Disconnect your real-money account?"
        body={LIVE_ACCOUNT_WORDS.disconnectBody}
        confirmLabel="Disconnect"
        cancelLabel="Stay connected"
        danger
        busy={live.busy}
        onConfirm={() => void disconnectLive()}
        onCancel={() => setConfirm(null)}
      />
    </ScreenFrame>
  );
}

/** What happened to Alpaca's sign-in window, when it didn't simply open: a link to continue, or an error to retry. */
function SignInNotice({
  outcome,
  onContinue,
  onRetry,
  busy,
}: {
  outcome: SignInOutcome | null;
  onContinue: (url: string) => void;
  onRetry: () => void;
  busy: boolean;
}) {
  if (outcome?.kind === 'link') {
    return (
      <Notice
        tone="info"
        body="Your browser didn't open Alpaca's window. Continue to Alpaca to sign in there."
        action={{ label: 'Continue to Alpaca', onPress: () => onContinue(outcome.url) }}
        style={styles.gap16}
      />
    );
  }
  if (outcome?.kind === 'failed') {
    return <Notice tone="error" body={outcome.message} action={{ label: 'Try again', onPress: onRetry, loading: busy }} style={styles.gap16} />;
  }
  return null;
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  clip: { overflow: 'hidden' },
});
