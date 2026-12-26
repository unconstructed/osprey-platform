import type { Me, Permission } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import type { Book, CryptoBook } from '../../api/client';
import { invalidateAll, POLL, useApi, useRealMoney, useRun, useStockAccount, useStockLevels, useStockProfile, useWaitingRebalances } from '../../api/hooks';
import { useOpenOnSide } from '../../components/AppBar';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, Led, Meta, Row, Section, Toggle } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { isReal, realMoneyFor, realWaitingText } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { setHintsOn, useHintsOn } from '../../state/hints';
import { useSession, type Side } from '../../state/session';
import { color, text } from '../../theme';
import { levelLine } from '../trade/access';
import { needsPaperAccount, needsRealMoney, stocksAreOff, stocksBlocked } from '../trade/stocks';
import { AccountMark, Rows } from './AccountPage';
import { accountsTotal, markOf, stocksHome } from './accounts';
import { brokersToAdd, coinbaseLine, linkedDetail } from './linkedBrokers';
import { bySide, limitsSummary, lossLimitsSummary, permissionStatus, tradingText, type SidePause } from './logic';

// The Account tab: one page for crypto and stocks together, the same whichever side the app shows (owner, 2026-12-26:
// "we should have one unified accounts page"). Your accounts first, with one total (stocks, crypto, your own brokers;
// each opens its page), then Pause everything, your settings, messages and tax, your login, and the paper account.
// On the server the owner's crypto is a book of its own, with its own pause, limits, permission and inbox: this page
// reads both by name, and opens a page about one side on that side.

const NO_ANSWER = 'Can’t be reached now';
const limitsLine = (m: Me) => limitsSummary(m.limits);
const lossLine = (m: Me) => lossLimitsSummary(m.limits);
const permissionLine = (p: Permission) => permissionStatus(p).detail;

/** The book of crypto in their own Coinbase, by name, whichever side shows. `on`: they have it. */
function useCoinbaseBook(on: boolean) {
  const book = 'coinbase' as const;
  return {
    on,
    me: useApi(on ? 'me' : null, api.getMe, { pollMs: POLL.me, book }),
    permission: useApi(on ? 'permission' : null, api.getPermission, { book }),
    inbox: useApi(on ? 'inbox' : null, () => api.getInbox(), { pollMs: POLL.inbox, book }),
    approvals: useApi(on ? 'approvals:pending' : null, () => api.getApprovals('pending'), { pollMs: POLL.approvals, book }),
    money: useApi(on ? 'realCrypto' : null, api.getRealCrypto, { pollMs: POLL.account, book }),
  };
}

export function AccountScreen() {
  const { me, side, realCrypto, coinbase, cryptoBook: shownCrypto, paper, setPaper } = useSession();
  const nav = useNav();
  const open = useOpenOnSide();
  const hasCrypto = realCrypto || paper;
  const twoBooks = realCrypto && !paper;
  const cryptoBook = paper ? 'paper' : 'real';
  const stocksBook = paper ? 'paper' : 'own';

  const cryptoMe = useApi(twoBooks ? 'me' : null, api.getMe, { pollMs: POLL.me, book: cryptoBook });
  const stocksMe = useApi(twoBooks ? 'me' : null, api.getMe, { pollMs: POLL.me, book: stocksBook });
  const cryptoPermission = useApi(twoBooks ? 'permission' : null, api.getPermission, { book: cryptoBook });
  const stocksPermission = useApi('permission', api.getPermission, { book: stocksBook });
  const cryptoInbox = useApi(twoBooks ? 'inbox' : null, () => api.getInbox(), { pollMs: POLL.inbox, book: cryptoBook });
  const stocksInbox = useApi('inbox', () => api.getInbox(), { pollMs: POLL.inbox, book: stocksBook });
  const cryptoApprovals = useApi(hasCrypto ? 'approvals:pending' : null, () => api.getApprovals('pending'), { pollMs: POLL.approvals, book: cryptoBook });
  const stockApprovals = useWaitingRebalances();
  const wallet = useApi(hasCrypto ? 'account' : null, api.getAccount, { pollMs: POLL.account, book: cryptoBook });
  const crypto = useApi(twoBooks ? 'realCrypto' : null, api.getRealCrypto, { pollMs: POLL.account, book: cryptoBook }).data?.crypto;
  const cb = useCoinbaseBook(coinbase && !paper);
  const stockAccount = useStockAccount();
  // No account to trade in (any more): the last answer is of the one before.
  const stocks = { error: stockAccount.error, data: stocksBlocked(stockAccount.error) ? undefined : stockAccount.data };
  const stockProfile = useStockProfile();
  const stockGuide = useStockLevels();
  // Real money for stocks and your own brokers: { available: false } for anyone who can't use them; then nothing shows.
  const realMoney = realMoneyFor(useRealMoney().data);
  const links = useApi(paper ? null : 'brokerLinks', api.getBrokerLinks, { pollMs: POLL.account }).data;
  const toAdd = links?.available ? brokersToAdd(links) : [];
  const connected = links?.available ? links.links : [];
  // Where your stocks trade when that isn't Alpaca: its money is counted there, once.
  const home = stocksHome(connected);
  const { run, busy } = useRun();
  const [sheet, setSheet] = useState<'pause' | 'resume' | 'reset' | null>(null);
  const [switching, setSwitching] = useState(false);
  const hintsOn = useHintsOn();

  // Each side with a book of its own, its pause unknown until it answers (the side shown always has). One book: the
  // person's own (stocks), or the paper account's.
  const sides: (SidePause & { book: Book })[] = twoBooks
    ? [
        { name: 'Crypto' as const, book: cryptoBook, pause: (cryptoMe.data ?? (side === 'crypto' && shownCrypto === 'real' ? me : undefined))?.pause },
        ...(cb.on ? [{ name: 'Coinbase' as const, book: 'coinbase' as const, pause: cb.me.data?.pause }] : []),
        { name: 'Stocks' as const, book: stocksBook, pause: (stocksMe.data ?? (side === 'stocks' ? me : undefined))?.pause },
      ]
    : [{ name: 'Stocks' as const, book: stocksBook, pause: me.pause }];
  const trading = tradingText(sides);
  const unknown = sides.find((s) => !s.pause)?.name;
  const missing = unknown ? (unknown === 'Crypto' ? cryptoMe : unknown === 'Coinbase' ? cb.me : stocksMe).error : undefined;
  const checking = unknown !== undefined && !missing;

  // A setting's line from its answer; a side that can't be reached says why once, on its own row above.
  const line = <T,>(q: { data: T | undefined; error: unknown }, textOf: (data: T) => string) => (q.data ? textOf(q.data) : q.error ? NO_ANSWER : 'Loading');
  // What waits on each side: "2 unread, 1 to approve", or null.
  const waiting = (inbox: typeof stocksInbox, approvals: number) => realWaitingText({ unread: inbox.data?.filter((m) => !m.read).length ?? 0, approvals });
  const newsText = (inbox: typeof stocksInbox, text: string | null) => line(inbox, () => text ?? 'Nothing new');
  const [cryptoNews, stocksNews] = [cryptoApprovals.data?.length ?? 0, stockApprovals.data?.length ?? 0];
  const news = twoBooks
    ? { crypto: waiting(cryptoInbox, cryptoNews), stocks: waiting(stocksInbox, stocksNews) }
    : { crypto: null, stocks: waiting(stocksInbox, cryptoNews + stocksNews) };
  const both = (t: { crypto: string; coinbase: string; stocks: string }) =>
    twoBooks ? bySide([{ name: 'Crypto', text: t.crypto }, ...(cb.on ? [{ name: 'Coinbase', text: t.coinbase }] : []), { name: 'Stocks', text: t.stocks }]) : t.stocks;
  const cbNews = waiting(cb.inbox, cb.approvals.data?.length ?? 0);

  // The inbox opens where something waits; else on the side shown.
  const shownNews = side === 'crypto' && shownCrypto === 'coinbase' ? cbNews : news[side];
  const inboxSide: Side = !twoBooks || shownNews ? side : news.crypto || cbNews ? 'crypto' : news.stocks ? 'stocks' : side;
  const inboxBook: CryptoBook | undefined = shownNews ? undefined : news.crypto ? 'real' : cbNews ? 'coinbase' : undefined;

  const stocksDetail = stocks.data
    ? isReal(stocks.data.owner)
      ? `${stocks.data.broker}. Real money is on`
      : `${stocks.data.broker} paper account`
    : stocksAreOff(stocks.error)
      ? 'Not switched on yet'
      : needsPaperAccount(stocks.error)
        ? 'Connect your Alpaca paper account'
        : needsRealMoney(stocks.error)
          ? realMoney?.account
            ? 'Connected. Real money is off'
            : 'Connect your stock account'
          : (stocks.error?.message ?? 'Loading');
  const cryptoDetail = paper
    ? 'Paper cash and coins'
    : crypto
      ? `On Base. Real money is ${crypto.on ? 'on' : 'off'}`
      : (cryptoMe.error?.message ?? 'Your wallet on Base');
  const cryptoTotal = wallet.data?.totalValueUsd ?? null;
  // Everything in your accounts, or nothing while one of them can't be read. Without a stock account there is nothing in it.
  const noStocks = !!home || needsPaperAccount(stocks.error) || stocksAreOff(stocks.error) || (needsRealMoney(stocks.error) && !realMoney?.account);
  const total = accountsTotal([
    stocks.data && !home ? stocks.data.equity : noStocks ? 0 : null,
    hasCrypto ? cryptoTotal : 0,
    ...(paper ? [] : !links ? [null] : connected.flatMap((l) => (l.working && l.accounts.length ? l.accounts.map((a) => (a.loaded ? a.total : null)) : [null]))),
  ]);
  const stockLevelDetail =
    stockProfile.data && stockGuide.data
      ? levelLine(stockProfile.data, stockGuide.data)
      : (stockProfile.error ?? stockGuide.error)?.message ?? 'Loading';

  async function confirm() {
    const pausing = sheet === 'pause';
    if (sheet === 'reset') await run(api.resetAccount, { success: 'Your paper account starts again with $10,000.' });
    else {
      await run(
        async () => {
          // Every side is asked, whatever it shows: one that a loss limit paused still has its waiting trades and its
          // permission until you pause it yourself, and one that didn't answer may now. The server skips what is
          // already done. Each on its own: if one fails, the other still changes, and the card shows which.
          const done = await Promise.allSettled(sides.map((x) => api.inBook(x.book, pausing ? api.pauseEverything : api.resumeTrading)));
          const failed = done.find((d) => d.status === 'rejected');
          if (failed) throw failed.reason;
        },
        { success: pausing ? 'Everything is paused.' : 'Trading is back on.' },
      );
    }
    setSheet(null);
    // These touch nearly everything: strategies, rules, approvals, the permission, the account.
    void invalidateAll();
  }

  async function switchPaper(on: boolean) {
    setSwitching(true);
    await setPaper(on);
    setSwitching(false);
  }

  return (
    <ScreenFrame title="Account" bothSides>
      <Section n="01" title="Your accounts" meta={total ? <Meta>{formatUsd(total)}</Meta> : undefined}>
        <Rows>
          <Row
            mark={<AccountMark letters="S" />}
            label="Stocks"
            detail={home ? `They trade at ${home.link.name}` : stocksDetail}
            value={stocks.data && !home ? formatUsd(stocks.data.equity) : undefined}
            onPress={() => void open({ name: 'broker' }, 'stocks')}
          />
          {hasCrypto ? (
            <Row
              mark={<AccountMark letters="C" />}
              label="Crypto"
              detail={cryptoDetail}
              value={cryptoTotal === null ? undefined : formatUsd(cryptoTotal)}
              onPress={() => void open({ name: 'realWallet' }, 'crypto', 'real')}
            />
          ) : null}
          {connected.flatMap((l) =>
            l.working && l.accounts.length
              ? l.accounts.map((a) => (
                  <Row
                    key={a.id}
                    mark={<AccountMark letters={markOf(l.name)} />}
                    label={l.name}
                    detail={linkedDetail(a, l.name === 'Coinbase' && cb.on ? { on: cb.money.data?.crypto?.on } : undefined)}
                    value={a.loaded && a.total !== null ? formatUsd(a.total) : undefined}
                    onPress={() => nav.push({ name: 'linkedAccount', link: l.id, account: a.id })}
                  />
                ))
              : [<Row key={l.id} mark={<AccountMark letters={markOf(l.name)} />} label={l.name} detail={l.working ? 'Loading your account' : 'Sign in again to reconnect'} onPress={() => nav.push({ name: 'linkedBrokers' })} />],
          )}
          {cb.on && !connected.some((l) => l.name === 'Coinbase' && l.accounts.length) ? (
            <Row mark={<AccountMark letters="CB" />} label="Crypto in Coinbase" detail={coinbaseLine(cb.money.data?.crypto, cb.money.error)} onPress={() => void open({ name: 'realWallet' }, 'crypto', 'coinbase')} />
          ) : null}
          {toAdd.length ? <Row mark={<AccountMark letters="+" />} label="Connect a broker" detail={toAdd.map((b) => b.name).join(', ')} onPress={() => nav.push({ name: 'linkedBrokers' })} /> : null}
        </Rows>
      </Section>

      <Section
        n="02"
        title="Trading"
        meta={
          <Meta led={<Led on={trading.paused === 'none'} tint={trading.paused === 'none' ? color.accent : color.loss} />}>
            {trading.paused === 'none' ? 'On' : trading.paused === 'all' ? 'Paused' : 'Partly paused'}
          </Meta>
        }
      >
        <Card padded>
          <Text style={text.heading}>{trading.title}</Text>
          <Text style={[text.body, styles.gap8]}>{trading.detail}</Text>
          {missing ? <Text style={[text.fine, styles.gap8]}>{`${unknown} can’t be reached: ${missing.message}`}</Text> : null}
          {trading.paused === 'none' ? null : (
            <Button label="Resume trading" variant="primary" icon="play" onPress={() => setSheet('resume')} loading={checking} style={styles.gap16} />
          )}
          {trading.paused === 'all' ? null : (
            <Button label="Pause everything" variant="ink" icon="pause" onPress={() => setSheet('pause')} loading={checking} style={trading.paused === 'some' ? styles.gap8 : styles.gap16} />
          )}
        </Card>
      </Section>

      <Section n="03" title="Your settings">
        <Card>
          <Row first label="Limits" detail={both({ crypto: line(cryptoMe, limitsLine), coinbase: line(cb.me, limitsLine), stocks: twoBooks ? line(stocksMe, limitsLine) : limitsSummary(me.limits) })} onPress={() => nav.push({ name: 'limits' })} />
          {hasCrypto ? (
            <Row label="Crypto loss limits" detail={
                twoBooks
                  ? bySide([{ name: 'Base', text: line(cryptoMe, lossLine) }, ...(cb.on ? [{ name: 'Coinbase', text: line(cb.me, lossLine) }] : [])])
                  : lossLimitsSummary(me.limits)
              } onPress={() => void open({ name: 'lossLimits' }, 'crypto')} />
          ) : null}
          <Row label="Stock risk level" detail={stockLevelDetail} onPress={() => void open({ name: 'stockLevel' }, 'stocks')} />
          <Row
            label="Auto-trading permission"
            detail={both({ crypto: line(cryptoPermission, permissionLine), coinbase: line(cb.permission, permissionLine), stocks: line(stocksPermission, permissionLine) })}
            onPress={() => nav.push({ name: 'permission' })}
          />
          <View style={styles.toggle}>
            <Toggle label="Hints" hint="Shows the ⓘ buttons that explain each part of the app." value={hintsOn} onChange={setHintsOn} />
          </View>
        </Card>
      </Section>

      <Section n="04" title={hasCrypto ? 'Messages and tax' : 'Messages'}>
        <Card>
          <Row first label="Inbox" detail={both({ crypto: newsText(cryptoInbox, news.crypto), coinbase: newsText(cb.inbox, cbNews), stocks: newsText(stocksInbox, news.stocks) })} onPress={() => void open({ name: 'inbox' }, inboxSide, inboxBook)} />
          {hasCrypto ? <Row label="Crypto tax export" detail={`Every ${paper ? 'paper crypto' : 'crypto'} trade, as a CSV file`} onPress={() => void open({ name: 'taxExport' }, 'crypto')} /> : null}
        </Card>
      </Section>

      <Section n="05" title="You">
        <Card>
          <Row first label="Login" detail={me.email ? `Logged in as ${me.email}` : 'Logged in'} onPress={() => nav.push({ name: 'wallet' })} />
        </Card>
      </Section>

      <Section n="06" title="Paper account">
        <Card padded>
          <Text style={text.body}>
            {paper
              ? me.realMoney.started
                ? "You're in your paper account: practice trades at live prices. Your real accounts carry on as you left them."
                : "You start in your paper account: practice trades at live prices. Once you connect a real-money account, Osprey opens on that instead."
              : 'Practise with $10,000 of paper money at live prices. It has its own strategies, rules and limits, and never touches your real accounts.'}
          </Text>
          <Button
            label={paper ? 'Go to real money' : 'Open your paper account'}
            variant={paper ? 'primary' : 'secondary'}
            onPress={() => void switchPaper(!paper)}
            loading={switching}
            style={styles.gap16}
          />
          {paper ? <Button label="Reset paper account" variant="secondary" onPress={() => setSheet('reset')} style={styles.gap8} /> : null}
        </Card>
      </Section>

      <ConfirmSheet
        visible={sheet === 'pause'}
        title="Pause everything?"
        body="This stops every automatic trade: strategies, rules and recurring buys. Trades waiting for your approval are cancelled, and the auto-trading permission is turned off. Nothing is sold: you keep what you hold, and it keeps rising and falling with prices. You can still trade by hand. Resume any time; then grant the permission again."
        confirmLabel="Pause everything"
        cancelLabel="Keep trading"
        danger
        busy={busy}
        onConfirm={() => void confirm()}
        onCancel={() => setSheet(null)}
      />
      <ConfirmSheet
        visible={sheet === 'reset'}
        title="Reset your paper account?"
        body="It starts again with $10,000 of paper cash. Your paper crypto is gone, its strategies and recurring buys stop, its rules are removed, and trades waiting for your OK are cancelled. Activity keeps the old record. Paper stocks stay as they are, in your Alpaca paper account."
        confirmLabel="Reset paper account"
        cancelLabel="Keep it"
        danger
        busy={busy}
        onConfirm={() => void confirm()}
        onCancel={() => setSheet(null)}
      />
      <ConfirmSheet
        visible={sheet === 'resume'}
        title="Resume trading?"
        body="Strategies, rules and recurring buys can trade on their own again. Strategies catch up to their latest targets at today’s prices; recurring buys missed while paused are not made up. Auto-trade also needs the auto-trading permission: grant it again in Account if it was turned off."
        confirmLabel="Resume trading"
        cancelLabel="Stay paused"
        busy={busy}
        onConfirm={() => void confirm()}
        onCancel={() => setSheet(null)}
      />
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  // A switch row in a list card: the rows' inset and the rule above.
  toggle: { paddingHorizontal: 16, paddingVertical: 4, borderTopWidth: 1, borderTopColor: color.line },
});
