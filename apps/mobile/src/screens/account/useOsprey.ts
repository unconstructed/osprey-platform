import type { Trades } from '@osprey/shared';

import * as api from '../../api/client';
import { POLL, useApi, useRealMoney, useStockAccount } from '../../api/hooks';
import { formatUsd } from '../../lib/format';
import { realMoneyFor } from '../../lib/realMoney';
import { useSession } from '../../state/session';
import { needsPaperAccount, needsRealMoney, stocksAreOff, stocksBlocked } from '../trade/stocks';
import { cashIn, ospreyMoney, stocksHome } from './accounts';

/**
 * The Osprey account (owner, 2026-12-26: "One Osprey account"): your Osprey wallet for crypto (Privy's, on Base) and your
 * own stock account (at Alpaca), shown as one. On the server they stay two accounts with a book each; this reads both,
 * whichever side the app shows. In the paper account: the paper crypto and your paper stock account.
 */
export function useOsprey() {
  const { realCrypto, paper } = useSession();
  const book = paper ? 'paper' : 'real';
  const hasCrypto = realCrypto || paper;
  const wallet = useApi(hasCrypto ? 'account' : null, api.getAccount, { pollMs: POLL.account, book });
  const switches = useApi(realCrypto && !paper ? 'realCrypto' : null, api.getRealCrypto, { pollMs: POLL.account, book });
  const crypto = switches.data?.crypto;
  const account = useStockAccount();
  // Real money for stocks and your own brokers: { available: false } for anyone who can't use them; then nothing shows.
  const realMoney = realMoneyFor(useRealMoney().data);
  const linksQuery = useApi(paper ? null : 'brokerLinks', api.getBrokerLinks, { pollMs: POLL.account });
  const links = linksQuery.data;
  // Your own broker, when your stocks trade there: then their money is counted there, once.
  const home = links?.available ? stocksHome(links.links) : undefined;
  // No account to trade in (any more): the last answer is of the one before.
  const stocks = home || stocksBlocked(account.error) ? undefined : account.data;
  const hasStocks = !home && !needsPaperAccount(account.error) && !stocksAreOff(account.error) && !(needsRealMoney(account.error) && !realMoney?.account);

  const money = ospreyMoney([
    hasCrypto ? (wallet.data && wallet.data.totalValueUsd !== null ? { total: wallet.data.totalValueUsd, cash: cashIn(wallet.data) } : undefined) : null,
    hasStocks ? stocks && { total: stocks.equity, cash: stocks.cash } : null,
  ]);
  const cryptoOn = paper || !!crypto?.on;
  const trades: Trades[] = [...(hasCrypto && cryptoOn ? (['crypto'] as const) : []), ...(stocks ? (['stocks'] as const) : [])];

  const cash = (usd: number) => `${formatUsd(usd)} cash`;
  const cryptoLine = wallet.data && cryptoOn ? cash(cashIn(wallet.data)) : crypto ? 'Off' : ((wallet.error ?? switches.error)?.message ?? 'Loading');
  const stocksLine = home
    ? `They trade in ${home.link.name}`
    : stocks
      ? cash(stocks.cash)
      : stocksAreOff(account.error)
        ? 'Not switched on yet'
        : needsPaperAccount(account.error)
          ? 'Connect your paper stock account'
          : needsRealMoney(account.error)
            ? realMoney?.account
              ? 'Off. Turn it on to see it'
              : 'Connect your stock account'
            : (account.error?.message ?? 'Loading');
  /** Nothing has answered yet, so "not trading" would only be a guess. */
  const loading = (hasCrypto && !paper && !crypto && !switches.error) || (!account.data && !account.error);
  const refresh = () => Promise.all([wallet.refresh(), switches.refresh(), account.refresh()]);

  return { hasCrypto, wallet: wallet.data, crypto, stocks, hasStocks, home, links, linksError: linksQuery.error, realMoney, money, trades, cryptoLine, stocksLine, loading, refresh, refreshing: wallet.refreshing || account.refreshing };
}
