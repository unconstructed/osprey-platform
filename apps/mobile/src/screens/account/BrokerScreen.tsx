import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import * as api from '../../api/client';
import { AFTER_BROKER_CHANGE, AFTER_REAL_MONEY_CHANGE, invalidate, POLL, useApi, useRealMoney, useRun, useStockAccount } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, CoinMark, ConfirmSheet, ErrorBox, Row, Section } from '../../components/ui';
import { formatSignedUsd, formatUsd } from '../../lib/format';
import { isReal, LIVE_ACCOUNT_WORDS, PAPER_ACCOUNT_WORDS, realMoneyFor } from '../../lib/realMoney';
import { closeSignIn, connectWithSignIn, openSignInWindow, type SignInOutcome } from '../../lib/signInSheet';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { text } from '../../theme';
import { marketText, noStockAccount, sharesText, stocksAreOff } from '../trade/stocks';
import { AccountCard, HistorySection, MoveMoneyAt, OwnedSection, ThisAccount } from './AccountPage';
import { moveLines, stocksHome } from './accounts';
import { RealMoneyRows } from './RealMoneyRows';
import { SignInNotice } from './SignInNotice';

// Account's Stocks page: the account your stocks trade in (your own real-money Alpaca account, connected with Alpaca's
// sign-in, or another broker of yours), with what is in it, Deposit and Withdraw at the broker, its history, and the
// switch for real money. In the paper account: your own Alpaca paper account, connected the same way.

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
  const [leaving, setLeaving] = useState(false);
  const [outcome, setOutcome] = useState<SignInOutcome | null>(null);
  const off = stocksAreOff(account.error);
  const waiting = noStockAccount(account.error);
  // No account to trade in (any more): the last answer is of the one before.
  const a = off || waiting ? undefined : account.data;
  const history = useApi(a ? 'accountHistory' : null, api.getStockAccountHistory, { pollMs: POLL.account });
  const s = status.data;
  // The Alpaca account of this side: your paper one, or your real-money one.
  const alpaca = s && (paper ? { available: s.available, connected: s.connected } : { available: s.live.available, connected: s.live.available && s.live.connected });
  const words = paper ? PAPER_ACCOUNT_WORDS : LIVE_ACCOUNT_WORDS;
  // Connected or disconnected, here or elsewhere: the account shown, and its stock mixes and rules, must follow (the
  // status itself just came in). With real money, either turns it off.
  const connected = alpaca?.connected ?? null;
  const [seen, setSeen] = useState<boolean | null>(null);
  if (connected !== null && connected !== seen) {
    setSeen(connected);
    if (seen !== null) void invalidate(...(paper ? AFTER_BROKER_CHANGE.filter((k) => k !== 'broker') : AFTER_REAL_MONEY_CHANGE));
    // The sign-in just finished: put the app back in front.
    if (seen === false && connected) closeSignIn();
  }

  // Straight from the tap: on the web the sign-in window has to open before the request goes out.
  const connect = async () => {
    setOutcome(null);
    setOutcome(await connectWithSignIn(() => run(paper ? api.startAlpacaConnect : api.startAlpacaLiveConnect)));
  };
  const continueToAlpaca = (url: string) => {
    if (openSignInWindow(url)) setOutcome({ kind: 'opened' });
  };
  const disconnect = async () => {
    await run(paper ? api.disconnectAlpaca : api.disconnectAlpacaLive, {
      invalidates: paper ? AFTER_BROKER_CHANGE : ['broker', ...AFTER_REAL_MONEY_CHANGE],
      success: words.disconnected,
    });
    setLeaving(false);
  };

  const home = links?.available ? stocksHome(links.links) : undefined;
  const canConnect = !off && !!alpaca?.available && !alpaca.connected && !s?.byKey;
  // Connecting is the page's one action while there is no account; later it is a row.
  const first = canConnect && !a && !home;
  const notice = <SignInNotice outcome={outcome} onContinue={continueToAlpaca} onRetry={() => void connect()} busy={busy} />;
  let count = 0;
  const n = () => String(++count).padStart(2, '0');

  return (
    <ScreenFrame title="Stocks">
      {a ? (
        <>
          <AccountCard
            name={paper ? `${a.broker} paper account` : a.broker}
            total={a.equity}
            cash={a.cash}
            invested={a.equity - a.cash}
            actions={isReal(a.owner) ? <MoveMoneyAt broker={a.broker} /> : undefined}
          />
          <OwnedSection n={n()} empty="No stocks yet">
            {a.positions.map((p, i) => (
              <Row
                key={p.symbol}
                first={i === 0}
                mark={<CoinMark coin={p.symbol} size={36} />}
                label={p.symbol}
                detail={`${sharesText(p.qty)} shares`}
                value={formatUsd(p.valueUsd)}
                valueDetail={formatSignedUsd(p.gainUsd)}
                onPress={() => nav.push({ name: 'stock', symbol: p.symbol, title: p.name })}
              />
            ))}
          </OwnedSection>
          <HistorySection n={n()} q={history} lines={moveLines} />
        </>
      ) : off || waiting ? (
        <Section n={n()} title="Stock account">
          <Card padded>
            <Text style={text.body}>
              {off
                ? 'Stock trading starts once this server is connected to Alpaca.'
                : home
                  ? `Your stocks trade at ${home.link.name}. Turn on real money below.`
                  : !paper && realMoney?.account
                    ? 'Your account is connected. Turn on real money below to see it and trade.'
                    : !s
                      ? 'Checking your account.'
                      : canConnect
                      ? words.connect
                      : paper
                        ? "Alpaca's sign-in isn't set up on this server yet."
                        : "Connecting a real-money Alpaca account isn't open on this server yet."}
            </Text>
            {first ? (
              <>
                <Button label={paper ? 'Connect with Alpaca' : 'Connect real-money account'} variant="primary" onPress={() => void connect()} loading={busy} style={styles.gap16} />
                {notice}
              </>
            ) : null}
          </Card>
          {first && !paper ? <Text style={[text.fine, styles.gap8]}>{LIVE_ACCOUNT_WORDS.fine}</Text> : null}
        </Section>
      ) : account.error ? (
        <ErrorBox error={account.error} onRetry={() => void account.refresh()} retrying={account.refreshing} />
      ) : (
        <AccountCard name="Your stock account" total={undefined} />
      )}

      <ThisAccount n={n()}>
        {!paper && realMoney ? <RealMoneyRows status={realMoney} /> : null}
        {a ? <Row label="Market" detail={marketText(a.market)} /> : null}
        {home ? (
          <Row label={`Your ${home.link.name}`} detail="Your stocks trade here" onPress={() => nav.push({ name: 'linkedAccount', link: home.link.id, account: home.account.id })} />
        ) : links?.available ? (
          <Row label="Use another broker" detail="One you already have" onPress={() => nav.push({ name: 'linkedBrokers' })} />
        ) : null}
        {canConnect && !first ? <Row label="Connect Alpaca" detail={`Your ${paper ? 'paper' : 'real-money'} stock account there`} onPress={() => void connect()} /> : null}
        {paper && s?.byKey ? <Row label="Alpaca" detail="Connected with your paper key on the server" /> : null}
        {alpaca?.connected && !(paper && s?.byKey) ? <Row label="Disconnect Alpaca" detail="Nothing is sold" onPress={() => setLeaving(true)} /> : null}
      </ThisAccount>
      {first ? null : notice}
      {status.error && !s ? <ErrorBox error={status.error} onRetry={() => void status.refresh()} retrying={status.refreshing} /> : null}

      <ConfirmSheet
        visible={leaving}
        title={paper ? 'Disconnect Alpaca?' : 'Disconnect your real-money account?'}
        body={words.disconnectBody}
        confirmLabel="Disconnect"
        cancelLabel="Stay connected"
        danger
        busy={busy}
        onConfirm={() => void disconnect()}
        onCancel={() => setLeaving(false)}
      />
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
});
