import { CASH, REAL_TRADE_COINS, TRADE_COINS, type TradeCoin } from '@osprey/shared';
import { useMemo } from 'react';

import { getCoins, getRealCrypto } from '../api/client';
import { POLL, useApi } from '../api/hooks';
import { coinName, rememberNames } from '../lib/coinNames';

// The coins Demo trades: every coin Coinbase prices in US dollars, from the API (GET /coins, refreshed every 10
// minutes), the featured ones first. Until the list arrives (or when it can't be read) the featured coins stand in.
// Real money trades the coins the server lists for it (GET /real-money), BTC and ETH by default.

export { coinName, rememberNames };

/** Every coin Demo trades (not the cash), featured first. */
export function useCoins(): readonly TradeCoin[] {
  const { data } = useApi('coins', getCoins, { pollMs: POLL.coins });
  return useMemo(() => {
    if (!data?.coins.length) return TRADE_COINS;
    rememberNames(data.coins);
    return data.coins.map((c) => c.coin).filter((c) => c !== CASH);
  }, [data]);
}

/** The coins real money trades now (the server's list), BTC and ETH until it is read. `on`: REAL MONEY mode. */
export function useRealTradeCoins(on: boolean): readonly TradeCoin[] {
  const listed = useApi(on ? 'realCrypto' : null, getRealCrypto).data?.crypto?.coins;
  return useMemo(() => (listed ? listed.map((c) => c.coin).filter((c) => c !== CASH) : REAL_TRADE_COINS), [listed]);
}
