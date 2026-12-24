import type { TradeCoin } from '@osprey/shared';
import type { ReactNode } from 'react';

import { CoinScreen } from './CoinScreen';
import { RecurringEditScreen } from './RecurringEditScreen';
import { RecurringScreen } from './RecurringScreen';
import { StockRecurringEditScreen } from './StockRecurringEditScreen';
import { StockRecurringScreen } from './StockRecurringScreen';
import { StockScreen } from './StockScreen';
import { TradeScreen } from './TradeScreen';

// The Trade tab's screens: its routes and their params. Push one from any tab with useNav().push(route).

export type TradeRoute =
  | { name: 'trade' }
  | { name: 'coin'; coin: TradeCoin }
  | { name: 'stock'; symbol: string; title: string }
  | { name: 'recurring' }
  | { name: 'recurringEdit'; id?: string }
  | { name: 'stockRecurring' }
  | { name: 'stockRecurringEdit'; id?: string };

/** Every route name of this tab: the app finds a route's screen by these. Add new routes here and below. */
export const TRADE_ROUTES = { trade: true, coin: true, stock: true, recurring: true, recurringEdit: true, stockRecurring: true, stockRecurringEdit: true } satisfies Record<TradeRoute['name'], true>;

export function renderTradeRoute(route: TradeRoute): ReactNode {
  switch (route.name) {
    case 'trade':
      return <TradeScreen />;
    case 'coin':
      return <CoinScreen coin={route.coin} />;
    case 'stock':
      return <StockScreen symbol={route.symbol} name={route.title} />;
    case 'recurring':
      return <RecurringScreen />;
    case 'recurringEdit':
      return <RecurringEditScreen id={route.id} />;
    case 'stockRecurring':
      return <StockRecurringScreen />;
    case 'stockRecurringEdit':
      return <StockRecurringEditScreen id={route.id} />;
  }
}
