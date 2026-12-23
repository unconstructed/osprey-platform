import { CASH, REAL_TRADE_COINS, type TradeCoin } from '@osprey/shared';
import { useMemo } from 'react';

import { getRealCrypto } from '../api/client';
import { useApi } from '../api/hooks';
import { coinName, rememberNames } from '../lib/coinNames';

// The coins the server lists for real money (GET /real-money), BTC and ETH by default.

export { coinName, rememberNames };

/** The coins real money trades now (the server's list), BTC and ETH until it is read. `on`: the crypto side. */
export function useRealTradeCoins(on: boolean): readonly TradeCoin[] {
  const listed = useApi(on ? 'realCrypto' : null, getRealCrypto).data?.crypto?.coins;
  return useMemo(() => (listed ? listed.map((c) => c.coin).filter((c) => c !== CASH) : REAL_TRADE_COINS), [listed]);
}
