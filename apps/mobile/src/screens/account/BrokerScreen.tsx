import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import * as api from '../../api/client';
import { AFTER_BROKER_CHANGE, AFTER_REAL_MONEY_CHANGE, invalidate, useApi, useRealMoney, useRun, useStockAccount } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, ErrorBox, Led, Meta, RealMoneyBadge, Row, Section } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { isReal, LIVE_ACCOUNT_WORDS, PAPER_ACCOUNT_WORDS, realMoneyFor } from '../../lib/realMoney';
import { closeSignIn, connectWithSignIn, openSignInWindow, type SignInOutcome } from '../../lib/signInSheet';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { RealMoneySection } from './RealMoneySection';
import { SignInNotice } from './SignInNotice';
import { RowsSkeleton } from '../home/skeletons';
import { marketText, noStockAccount, stocksAreOff } from '../trade/stocks';

// Account's Stocks page: the account your stocks trade in, your own real-money Alpaca account, connected with Alpaca's
// sign-in (or the way to another broker), and the switch that turns real money on. In the paper account: your own Alpaca paper account, connected the same way.

/** While this screen is open, check every few seconds: the sign-in finishes in another tab or app. */
const STATUS_POLL_MS = 5_000;

export function BrokerScreen() {
  const { paper } = useSession();
  const nav = useNav();
  const account = useStockAccount();
  // Real money for stocks: { available: false } for anyone who can't use it, and then its switch doesn't show.
  const realMoney = realMoneyFor(useRealMoney().data);
  const links = useApi(paper ? null : 'brokerLinks', api.getBrokerLinks).data;
  const status = useApi('broker', api.getBrokerStatus, { pollMs: STATUS_POLL_MS });
  const { run, busy } = useRun();
  const live = useRun();
  const [confirm, setConfirm] = useState<'paper' | 'live' | null>(null);
  const [outcome, setOutcome] = useState<SignInOutcome | null>(null);
  const [liveOutcome, setLiveOutcome] = useState<SignInOutcome | null>(null);
  const off = stocksAreOff(account.error);
  const waiting = noStockAccount(account.error);
  // No account to trade in (any more): the last answer is of the one before.
  const a = off || waiting ? undefined : account.data;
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
    <ScreenFrame title="Stocks">
      <Section
        n="01"
        title="Stock account"
        meta={isReal(a?.owner) ? <RealMoneyBadge /> : <Meta led={<Led on={!!a} tint={color.ink} />}>{off ? 'Not switched on' : waiting ? (paper ? 'Not connected' : 'Real money is off') : a ? 'Paper' : 'Checking'}</Meta>}
      >
        {off ? (
          <Card padded>
            <Text style={text.body}>Stock trading starts once this server is connected to Alpaca.</Text>
          </Card>
        ) : waiting ? (
          <Card padded>
            <Text style={text.body}>
              {paper
                ? 'Connect your own Alpaca paper account below to trade paper stocks.'
                : realMoney?.account
                ? 'Your account is connected. Turn on real money below to trade with it.'
                : s?.live.available
                ? 'Connect your real-money Alpaca account below, then turn on real money.'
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
          {`${a?.broker ?? (paper ? 'Alpaca' : 'Your broker')} keeps the record of your cash, holdings and orders.${paper ? '' : ' Osprey trades within your caps.'}`}
        </Text>
      </Section>

      {off || paper || !s?.live.available ? null : (
        <Section
          n="02"
          title="Alpaca"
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
      {!links?.available ? null : (
        <Card style={styles.gap16}>
          <Row first label="Use another broker" detail="Trade stocks at a broker you already have" onPress={() => nav.push({ name: 'linkedBrokers' })} />
        </Card>
      )}

      {paper || !realMoney ? null : <RealMoneySection n={off || !s?.live.available ? '02' : '03'} status={realMoney} />}

      {off || !paper ? null : (
        <Section n="02" title="Your paper account" meta={s ? <Meta led={<Led on={s.connected} tint={color.mustard} still />}>{s.connected ? 'Connected' : 'Not connected'}</Meta> : undefined}>
          {!s ? (
            status.error ? <ErrorBox error={status.error} onRetry={() => void status.refresh()} retrying={status.refreshing} /> : <RowsSkeleton label="Checking" rows={1} />
          ) : (
            <Card padded>
              <Text style={text.body}>{!s.available ? "Alpaca's sign-in isn't set up on this server yet." : s.connected ? PAPER_ACCOUNT_WORDS.connected : PAPER_ACCOUNT_WORDS.connect}</Text>
              {!s.available ? null : s.byKey ? (
                <Text style={[text.body, styles.gap16]}>Connected with your paper key on the server.</Text>
              ) : s.connected ? (
                <Button label="Disconnect" variant="secondary" onPress={() => setConfirm('paper')} style={styles.gap16} />
              ) : (
                <>
                  <Button label="Connect with Alpaca" variant="primary" onPress={() => void connect()} loading={busy} style={styles.gap16} />
                  <SignInNotice outcome={outcome} onContinue={continueToAlpaca} onRetry={() => void connect()} busy={busy} />
                </>
              )}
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

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  clip: { overflow: 'hidden' },
});
