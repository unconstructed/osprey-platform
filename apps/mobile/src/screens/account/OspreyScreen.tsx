import { StyleSheet, Text } from 'react-native';

import { PaperCashButton } from '../../components/AddPaperCash';
import { useOpenOnSide } from '../../components/AppBar';
import { ScreenFrame } from '../../components/ScreenFrame';
import { CoinMark, Row, Section } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { useSession } from '../../state/session';
import { text } from '../../theme';
import { sharesText } from '../trade/stocks';
import { AccountCard, AccountMark, MoveMoney, OwnedSection, Rows, type MoneyWay } from './AccountPage';
import { coinLines } from './accounts';
import { useOsprey } from './useOsprey';

/** Account > Osprey: your Osprey wallet and your stock account as one. What is in it, Deposit and Withdraw (which ask
 * crypto or stocks), a row for each with its own page, and everything you own. It says who holds what, once. */
export function OspreyScreen() {
  const { paper } = useSession();
  const open = useOpenOnSide();
  const o = useOsprey();
  const { wallet, stocks, money } = o;

  const ways: MoneyWay[] = [
    ...(o.crypto?.wallet
      ? [{ kind: 'crypto' as const, detail: 'Your Osprey wallet', go: (out: boolean) => void open({ name: out ? 'cryptoWithdraw' : 'cryptoDeposit' }, 'crypto', 'real', true) }]
      : []),
    ...(o.hasStocks && (stocks || o.realMoney?.account) ? [{ kind: 'stocks' as const, detail: 'Your bank, at Alpaca', broker: 'Alpaca' }] : []),
  ];
  const owned = [
    ...(stocks?.positions ?? []).map((p) => ({ symbol: p.symbol, name: p.symbol, detail: `${sharesText(p.qty)} shares`, usd: p.valueUsd, go: () => void open({ name: 'stock', symbol: p.symbol, title: p.name }, 'stocks', undefined, true) })),
    ...(wallet ? coinLines(wallet) : []).map((c) => ({ symbol: c.coin, name: c.name, detail: c.qty, usd: c.usd, go: () => void open({ name: 'coin', coin: c.coin }, 'crypto', 'real', true) })),
  ].sort((a, b) => b.usd - a.usd);

  return (
    <ScreenFrame title="Osprey" bothSides refresh={{ refreshing: o.refreshing, onRefresh: () => void o.refresh() }}>
      <AccountCard
        name={paper ? 'Your paper account' : 'Your Osprey account'}
        total={money?.total ?? (o.loading ? undefined : null)}
        cash={money?.cash}
        invested={money && money.total - money.cash}
        actions={paper ? <PaperCashButton /> : ways.length ? <MoveMoney ways={ways} quiet={!o.trades.length} /> : undefined}
      />
      <Section n="01" title="Your money">
        <Rows>
          {o.hasCrypto ? (
            <Row mark={<AccountMark kind="crypto" />} label="Crypto" detail={o.cryptoLine} value={wallet && wallet.totalValueUsd !== null ? formatUsd(wallet.totalValueUsd) : undefined} onPress={() => void open({ name: 'realWallet' }, 'crypto', 'real', true)} />
          ) : null}
          <Row mark={<AccountMark kind="stocks" />} label="Stocks" detail={o.stocksLine} value={stocks && formatUsd(stocks.equity)} onPress={() => void open({ name: 'broker' }, 'stocks', undefined, true)} />
        </Rows>
      </Section>
      <OwnedSection n="02" empty={o.loading ? 'Loading' : 'Nothing yet'}>
        {owned.map((h, i) => (
          <Row key={h.symbol} first={i === 0} mark={<CoinMark coin={h.symbol} size={36} />} label={h.name} detail={h.detail} value={formatUsd(h.usd)} onPress={h.go} />
        ))}
      </OwnedSection>
      <Text style={[text.fine, styles.held]}>
        {paper
          ? 'Practice money at live prices. Paper stocks are in your own free paper account at Alpaca, a US broker.'
          : [o.home ? null : 'Stocks are held at Alpaca, a US broker.', o.hasCrypto ? 'Crypto is in your own wallet.' : null].filter(Boolean).join(' ')}
      </Text>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({ held: { marginTop: 16 } });
