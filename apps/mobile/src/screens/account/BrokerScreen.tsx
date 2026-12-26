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

// Account > Osprey > Stocks: the account your stocks trade in (your own real-money account at Alpaca, connected with its
// sign-in), with what is in it, Deposit and Withdraw there, its history, and the switch for real money. It is called
// Osprey's, and Alpaca is named only where you meet it: signing in, moving money, and who holds the stocks. While your
// stocks trade at your own broker, this shows them and points to that broker's page, which has the switch. In the paper
// account: your own Alpaca paper account, connected the same way.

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
  const [sheet, setSheet] = useState<'leave' | 'back' | null>(null);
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
    setSheet(null);
  };

  const home = links?.available ? stocksHome(links.links) : undefined;
  const toHome = () => home && nav.push({ name: 'linkedAccount', link: home.link.id, account: home.account.id });
  const bringBack = async () => {
    if (home) await run(() => api.tradeStocksAt(home.link.id, home.account.id, false), { invalidates: ['brokerLinks', ...AFTER_REAL_MONEY_CHANGE], success: 'Stocks are back in Osprey. Nothing was sold.' });
    setSheet(null);
  };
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
            name={paper ? 'Your paper stocks' : home ? `Your stocks in ${home.link.name}` : 'Your Osprey stocks'}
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
                ? 'Stock trading starts once this server is set up for it.'
                : home
                  ? `Your stocks trade in ${home.link.name}. Turn them on there, or bring them back to Osprey below.`
                  : !paper && realMoney?.account
                    ? 'Your account is connected. Turn on real money below to see it and trade.'
                    : !s
                      ? 'Checking your account.'
                      : canConnect
                      ? words.connect
                      : paper
                        ? "Connecting isn't set up on this server yet."
                        : "Connecting a real-money account isn't open on this server yet."}
            </Text>
            {first ? (
              <>
                <Button label={paper ? 'Connect paper account' : 'Connect real-money account'} variant="primary" onPress={() => void connect()} loading={busy} style={styles.gap16} />
                {notice}
              </>
            ) : null}
            {home ? <Button label={`Open ${home.link.name}`} variant="primary" onPress={toHome} style={styles.gap16} /> : null}
          </Card>
          {first && !paper ? <Text style={[text.fine, styles.gap8]}>{LIVE_ACCOUNT_WORDS.fine}</Text> : null}
        </Section>
      ) : account.error ? (
        <ErrorBox error={account.error} onRetry={() => void account.refresh()} retrying={account.refreshing} />
      ) : (
        <AccountCard name="Your stock account" total={undefined} />
      )}

      <ThisAccount n={n()}>
        {!paper && realMoney && !home ? <RealMoneyRows status={realMoney} /> : null}
        {a ? <Row label="Market" detail={marketText(a.market)} /> : null}
        {home && a ? <Row label={`Your ${home.link.name}`} detail="Turn stocks on or off there" onPress={toHome} /> : null}
        {home ? <Row label="Bring stocks back to Osprey" detail={`They stop trading in ${home.link.name}`} onPress={() => setSheet('back')} /> : null}
        {!home && links?.available ? <Row label="Use an account I already have" detail="At another broker" onPress={() => nav.push({ name: 'addAccount' })} /> : null}
        {canConnect && !first ? <Row label="Connect your stock account" detail="At Alpaca, a US broker" onPress={() => void connect()} /> : null}
        {paper && s?.byKey ? <Row label="Your paper stock account" detail="Connected with your key on the server" /> : null}
        {alpaca?.connected && !(paper && s?.byKey) ? <Row label="Disconnect your stock account" detail="At Alpaca. Nothing is sold" onPress={() => setSheet('leave')} /> : null}
      </ThisAccount>
      {first ? null : notice}
      {status.error && !s ? <ErrorBox error={status.error} onRetry={() => void status.refresh()} retrying={status.refreshing} /> : null}

      <ConfirmSheet
        visible={sheet === 'leave'}
        title={paper ? 'Disconnect your paper stock account?' : 'Disconnect your real-money account?'}
        body={words.disconnectBody}
        confirmLabel="Disconnect"
        cancelLabel="Stay connected"
        danger
        busy={busy}
        onConfirm={() => void disconnect()}
        onCancel={() => setSheet(null)}
      />
      <ConfirmSheet
        visible={sheet === 'back'}
        title="Bring stocks back to Osprey?"
        body={`Real money turns off first, and what runs in ${home?.link.name ?? 'your broker'} stops. Nothing is sold: your shares stay there.`}
        confirmLabel="Bring them back"
        cancelLabel="Leave them there"
        busy={busy}
        onConfirm={() => void bringBack()}
        onCancel={() => setSheet(null)}
      />
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
});
