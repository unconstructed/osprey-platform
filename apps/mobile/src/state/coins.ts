import { CASH, REAL_TRADE_COINS, TRADE_COINS, type TradeCoin } from '@osprey/shared';
import { useMemo } from 'react';

import { getCoins, getRealCrypto, type CryptoBook } from '../api/client';
import { POLL, useApi } from '../api/hooks';
import { coinName, rememberNames } from '../lib/coinNames';

// Real money trades the coins the server lists for it (GET /real-money), BTC and ETH by default. The paper account
// trades every coin Coinbase prices in US dollars (GET /coins), the featured ones first.

export { coinName, rememberNames };

/** Every coin the paper account trades (not the cash); the featured ones until the list is read. `on`: in it. */
export function usePaperCoins(on: boolean): readonly TradeCoin[] {
  const { data } = useApi(on ? 'coins' : null, getCoins, { pollMs: POLL.coins });
  return useMemo(() => {
    if (!data?.coins.length) return TRADE_COINS;
    rememberNames(data.coins);
    return data.coins.map((c) => c.coin).filter((c) => c !== CASH);
  }, [data]);
}

/** The coins the server lists for real money in one of your accounts; undefined until it is read. `on`: read it. */
export function useListedCoins(on: boolean, book?: CryptoBook): readonly TradeCoin[] | undefined {
  const listed = useApi(on ? 'realCrypto' : null, getRealCrypto, { book }).data?.crypto?.coins;
  return useMemo(() => listed?.map((c) => c.coin).filter((c) => c !== CASH), [listed]);
}

/** The coins real money trades now (the server's list), BTC and ETH until it is read. `on`: the crypto side. */
export const useRealTradeCoins = (on: boolean): readonly TradeCoin[] => useListedCoins(on) ?? REAL_TRADE_COINS;
