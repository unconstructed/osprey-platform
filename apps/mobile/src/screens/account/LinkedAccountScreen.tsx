import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import * as api from '../../api/client';
import { AFTER_REAL_MONEY_CHANGE, POLL, useApi, useRealMoney, useRun } from '../../api/hooks';
import { useOpenOnSide } from '../../components/AppBar';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Card, CoinMark, ConfirmSheet, ErrorBox, Loading, Meta, Row, Section, Toggle } from '../../components/ui';
import { cryptoState, realMoneyFor, turnOnText } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color } from '../../theme';
import { AccountCard, AccountMark, HistorySection, MoveMoneyAt, OwnedSection, ThisAccount } from './AccountPage';
import { moveLines, stocksHome } from './accounts';
import { DisconnectBroker } from './AddAccountScreen';
import { CoinbaseSwitchSheets } from './CoinbaseCryptoScreen';
import { accountDetail, holdingDetail, holdingValue } from './linkedBrokers';
import { RealMoneyCaps, RealMoneyOnSheet } from './RealMoneyRows';

/** Account > one account at your own broker (Coinbase, Kraken, ...), connected through SnapTrade: what is in it, a switch
 * each for the crypto (Coinbase only) and the stocks Osprey trades there, and its history. Both switches are real money:
 * REAL MONEY typed turns one on. Stocks trade in one account at a time, so turning them on here ends them elsewhere. */
export function LinkedAccountScreen({ link: linkId, account: accountId }: { link: string; account: string }) {
  const nav = useNav();
  const open = useOpenOnSide();
  const { coinbase } = useSession();
  const { run, busy } = useRun();
  const [sheet, setSheet] = useState<'cryptoOn' | 'cryptoOff' | 'stocksOn' | 'stocksOff' | 'leave' | null>(null);
  const close = () => setSheet(null);
  const links = useApi('brokerLinks', api.getBrokerLinks, { pollMs: POLL.account });
  const link = links.data?.available ? links.data.links.find((l) => l.id === linkId) : undefined;
  const a = link?.accounts.find((x) => x.id === accountId);
  const history = useApi(a?.loaded ? `accountHistory:${linkId}:${accountId}` : null, () => api.getLinkedHistory(linkId, accountId));
  const hasCrypto = coinbase && link?.name === 'Coinbase';
  const cryptoQuery = useApi(hasCrypto ? 'realCrypto' : null, api.getRealCrypto, { pollMs: POLL.account, book: 'coinbase' });
  const crypto = cryptoQuery.data?.crypto;
  const realMoney = realMoneyFor(useRealMoney().data);

  if (!link || !a) {
    return (
      <ScreenFrame title="Your account" bothSides>
        {links.error ? (
          <ErrorBox error={links.error} onRetry={() => void links.refresh()} retrying={links.refreshing} />
        ) : links.data ? (
          <ErrorBox error="This account isn't connected any more." />
        ) : (
          <Loading label="Loading your account" />
        )}
      </ScreenFrame>
    );
  }

  const state = crypto && cryptoState(crypto);
  const hasStocks = !!realMoney && (a.tradesStocks || link.canTradeStocks);
  const stocksOn = a.tradesStocks && !!realMoney?.on;
  // Where stocks trade now, if not here: they stop there first.
  const home = links.data?.available ? stocksHome(links.data.links) : undefined;
  const elsewhere = !realMoney?.on || a.tradesStocks ? null : home ? home.link.name : 'your Osprey account';
  const leaveStocks = async () => {
    await run(() => api.tradeStocksAt(linkId, accountId, false), { invalidates: ['brokerLinks', ...AFTER_REAL_MONEY_CHANGE], success: 'Stocks are off here. Nothing was sold.' });
    close();
  };

  return (
    <ScreenFrame title={link.name} bothSides refresh={{ refreshing: links.refreshing, onRefresh: () => void Promise.all([links.refresh(), history.refresh()]) }}>
      <AccountCard
        name={accountDetail(a)}
        total={a.loaded ? a.total : undefined}
        cash={a.loaded ? a.cash : undefined}
        invested={a.total === null || !a.loaded ? undefined : a.total - a.cash}
        actions={<MoveMoneyAt broker={link.name} />}
      />
      <Section n="01" title="What Osprey trades here">
        <Card>
          {hasCrypto ? (
            <View style={styles.toggle}>
              <Toggle
                mark={<AccountMark kind="crypto" />}
                label="Crypto"
                hint={state ? (state.on || crypto.ready ? state.title : state.detail) : (cryptoQuery.error?.message ?? 'Loading')}
                value={!!crypto?.on}
                onChange={(on) => setSheet(on ? 'cryptoOn' : 'cryptoOff')}
                disabled={!crypto || (!crypto.on && !crypto.ready)}
              />
            </View>
          ) : null}
          {hasStocks ? (
            <View style={[styles.toggle, hasCrypto && styles.rule]}>
              <Toggle
                mark={<AccountMark kind="stocks" />}
                label="Stocks"
                hint={stocksOn ? 'On' : elsewhere ? `Off. They trade in ${elsewhere}` : 'Off'}
                value={stocksOn}
                onChange={(on) => setSheet(on ? 'stocksOn' : 'stocksOff')}
                disabled={busy}
              />
            </View>
          ) : null}
          {hasCrypto || hasStocks ? null : <Row first label="Nothing yet" detail={`Osprey can't trade at ${link.name} yet. You can see what's in it here.`} />}
        </Card>
      </Section>
      <OwnedSection n="02" empty={a.loaded ? 'Nothing yet' : 'Loading'}>
        {a.holdings.map((h, i) => (
          <Row key={`${h.symbol}-${i}`} first={i === 0} mark={<CoinMark coin={h.symbol} size={36} />} label={h.symbol} detail={holdingDetail(h)} value={holdingValue(h)} />
        ))}
      </OwnedSection>
      <HistorySection n="03" q={history} lines={moveLines} meta={<Meta>Updated daily</Meta>} />
      <ThisAccount n="04">
        {hasCrypto ? <Row label="Crypto limits and fees" onPress={() => void open({ name: 'realWallet' }, 'crypto', 'coinbase', true)} /> : null}
        {stocksOn && realMoney ? <RealMoneyCaps status={realMoney} label="Stock caps" /> : null}
        <Row label={`Disconnect ${link.name}`} detail="Nothing is sold" onPress={() => setSheet('leave')} />
      </ThisAccount>

      {crypto ? <CoinbaseSwitchSheets crypto={crypto} sheet={sheet === 'cryptoOn' ? 'on' : sheet === 'cryptoOff' ? 'off' : null} onClose={close} /> : null}
      {realMoney ? (
        <RealMoneyOnSheet
          visible={sheet === 'stocksOn'}
          title={`Trade stocks in ${link.name}?`}
          body={`${elsewhere ? `They stop in ${elsewhere} first, and what runs there ends. Nothing is sold. ` : ''}${turnOnText(realMoney, `your ${link.name}`)}`}
          before={a.tradesStocks ? undefined : () => api.tradeStocksAt(linkId, accountId, true)}
          onClose={close}
        />
      ) : null}
      <ConfirmSheet
        visible={sheet === 'stocksOff'}
        title={`Stop trading stocks in ${link.name}?`}
        body="Your stock mixes, rules and recurring buys there stop. Nothing is sold."
        confirmLabel="Stop"
        cancelLabel="Keep trading"
        danger
        busy={busy}
        onConfirm={() => void leaveStocks()}
        onCancel={close}
      />
      <DisconnectBroker link={sheet === 'leave' ? link : null} onClose={close} onDone={nav.back} />
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  // A switch row in a list card: the rows' inset and the rule above.
  toggle: { paddingHorizontal: 16, paddingVertical: 4 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
});
