import { useState } from 'react';

import * as api from '../../api/client';
import { AFTER_REAL_MONEY_CHANGE, POLL, useApi, useRun } from '../../api/hooks';
import { useOpenOnSide } from '../../components/AppBar';
import { ScreenFrame } from '../../components/ScreenFrame';
import { CoinMark, ConfirmSheet, ErrorBox, Loading, Meta, Row } from '../../components/ui';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { AccountCard, HistorySection, MoveMoneyAt, OwnedSection, ThisAccount } from './AccountPage';
import { moveLines } from './accounts';
import { accountDetail, coinbaseLine, holdingDetail, holdingValue } from './linkedBrokers';
import { DisconnectBroker } from './LinkedBrokersSection';

/** Account > one account at your own broker (Coinbase, Kraken, ...), connected through SnapTrade: what is in it, its
 * history, and what Osprey may do there: trade your stocks, and at Coinbase your crypto (its own page and switch). */
export function LinkedAccountScreen({ link: linkId, account: accountId }: { link: string; account: string }) {
  const nav = useNav();
  const open = useOpenOnSide();
  const { coinbase } = useSession();
  const { run, busy } = useRun();
  const [sheet, setSheet] = useState<'stocks' | 'leave' | null>(null);
  const links = useApi('brokerLinks', api.getBrokerLinks, { pollMs: POLL.account });
  const link = links.data?.available ? links.data.links.find((l) => l.id === linkId) : undefined;
  const a = link?.accounts.find((x) => x.id === accountId);
  const history = useApi(a?.loaded ? `accountHistory:${linkId}:${accountId}` : null, () => api.getLinkedHistory(linkId, accountId));
  const hasCrypto = coinbase && link?.name === 'Coinbase';
  const crypto = useApi(hasCrypto ? 'realCrypto' : null, api.getRealCrypto, { book: 'coinbase' });

  if (!link || !a) {
    return (
      <ScreenFrame title="Your broker" bothSides>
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

  const here = !a.tradesStocks;
  const move = async () => {
    await run(() => api.tradeStocksAt(linkId, accountId, here), {
      invalidates: ['brokerLinks', ...AFTER_REAL_MONEY_CHANGE],
      success: here ? 'Now turn on real money for stocks, in Account, Stocks.' : 'Stopped. Nothing was sold.',
    });
    setSheet(null);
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
      <OwnedSection n="01" empty={a.loaded ? 'Nothing yet' : 'Loading'}>
        {a.holdings.map((h, i) => (
          <Row key={`${h.symbol}-${i}`} first={i === 0} mark={<CoinMark coin={h.symbol} size={36} />} label={h.symbol} detail={holdingDetail(h)} value={holdingValue(h)} />
        ))}
      </OwnedSection>
      <HistorySection n="02" q={history} lines={moveLines} meta={<Meta>Updated daily</Meta>} />
      <ThisAccount n="03">
        {hasCrypto ? <Row label="Crypto in Coinbase" detail={coinbaseLine(crypto.data?.crypto, crypto.error)} onPress={() => void open({ name: 'realWallet' }, 'crypto', 'coinbase', true)} /> : null}
        {a.tradesStocks || link.canTradeStocks ? (
          <Row label={here ? 'Trade stocks here' : 'Stop trading stocks here'} detail={here ? `Use ${link.name} for your stock orders` : 'Your stock orders go here now'} onPress={() => setSheet('stocks')} />
        ) : null}
        <Row label={`Disconnect ${link.name}`} detail="Nothing is sold" onPress={() => setSheet('leave')} />
      </ThisAccount>

      <DisconnectBroker link={sheet === 'leave' ? link : null} onClose={() => setSheet(null)} onDone={nav.back} />
      <ConfirmSheet
        visible={sheet === 'stocks'}
        title={here ? `Trade stocks at ${link.name}?` : `Stop trading stocks at ${link.name}?`}
        body={here ? 'Your real-money stock orders go there. If real money is on, it turns off first and what runs now stops. Nothing is sold.' : 'Real money for stocks turns off, and what runs there stops. Nothing is sold.'}
        confirmLabel={here ? 'Trade here' : 'Stop'}
        cancelLabel="Cancel"
        danger={!here}
        busy={busy}
        onConfirm={() => void move()}
        onCancel={() => setSheet(null)}
      />
    </ScreenFrame>
  );
}
