import type { ReactNode } from 'react';

import { ACCOUNT_ROUTES, renderAccountRoute, type AccountRoute } from '../screens/account/routes';
import { ACTIVITY_ROUTES, renderActivityRoute, type ActivityRoute } from '../screens/activity/routes';
import { HOME_ROUTES, renderHomeRoute, type HomeRoute } from '../screens/home/routes';
import { renderStrategiesRoute, STRATEGIES_ROUTES, type StrategiesRoute } from '../screens/strategies/routes';
import { renderTradeRoute, TRADE_ROUTES, type TradeRoute } from '../screens/trade/routes';
import type { StackName } from './stack';

// Every screen in the app, from the five tabs' route files. Any tab can push any route.

export type Route = HomeRoute | ActivityRoute | StrategiesRoute | TradeRoute | AccountRoute;
export type RouteName = Route['name'];

// Route names must be unique across tabs: this line stops compiling if two tabs use the same name.
type Names = [HomeRoute['name'], ActivityRoute['name'], StrategiesRoute['name'], TradeRoute['name'], AccountRoute['name']];
type Shared<T extends unknown[]> = T extends [infer H, ...infer R] ? (H & R[number]) | Shared<R> : never;
export const ROUTE_NAMES_ARE_UNIQUE: [Shared<Names>] extends [never] ? true : never = true;

/** Each stack's first screen. Live mode shows the wallet. */
export const ROOTS: Record<StackName, Route> = {
  home: { name: 'home' },
  strategies: { name: 'strategies' },
  trade: { name: 'trade' },
  activity: { name: 'activity' },
  account: { name: 'account' },
  live: { name: 'wallet' },
};

const has = (names: object, route: Route) => Object.prototype.hasOwnProperty.call(names, route.name);

export function renderRoute(route: Route): ReactNode {
  if (has(HOME_ROUTES, route)) return renderHomeRoute(route as HomeRoute);
  if (has(ACTIVITY_ROUTES, route)) return renderActivityRoute(route as ActivityRoute);
  if (has(STRATEGIES_ROUTES, route)) return renderStrategiesRoute(route as StrategiesRoute);
  if (has(TRADE_ROUTES, route)) return renderTradeRoute(route as TradeRoute);
  if (has(ACCOUNT_ROUTES, route)) return renderAccountRoute(route as AccountRoute);
  return null;
}
