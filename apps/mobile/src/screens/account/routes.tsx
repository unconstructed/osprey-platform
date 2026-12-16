import type { ReactNode } from 'react';

import { AccountScreen } from './AccountScreen';
import { BrokerScreen } from './BrokerScreen';
import { DevToolsScreen } from './DevToolsScreen';
import { LimitsScreen } from './LimitsScreen';
import { LossLimitsScreen } from './LossLimitsScreen';
import { PermissionScreen } from './PermissionScreen';
import { RealWalletScreen } from './RealWalletScreen';
import { StockLevelScreen } from './StockLevelScreen';
import { TaxExportScreen } from './TaxExportScreen';
import { WalletScreen } from './WalletScreen';

// The Account tab's screens: its routes and their params. Push one from any tab with useNav().push(route). Strategies pushes 'stockLevel' too.

export type AccountRoute =
  | { name: 'account' }
  | { name: 'wallet' }
  | { name: 'realWallet' }
  | { name: 'limits' }
  | { name: 'lossLimits' }
  | { name: 'permission' }
  | { name: 'taxExport' }
  | { name: 'broker' }
  | { name: 'stockLevel' }
  | { name: 'devTools' };

/** Every route name of this tab: the app finds a route's screen by these. Add new routes here and below. */
export const ACCOUNT_ROUTES = {
  account: true,
  wallet: true,
  realWallet: true,
  limits: true,
  lossLimits: true,
  permission: true,
  taxExport: true,
  broker: true,
  stockLevel: true,
  devTools: true,
} satisfies Record<AccountRoute['name'], true>;

export function renderAccountRoute(route: AccountRoute): ReactNode {
  switch (route.name) {
    case 'account':
      return <AccountScreen />;
    case 'wallet':
      return <WalletScreen />;
    case 'realWallet':
      return <RealWalletScreen />;
    case 'limits':
      return <LimitsScreen />;
    case 'lossLimits':
      return <LossLimitsScreen />;
    case 'permission':
      return <PermissionScreen />;
    case 'taxExport':
      return <TaxExportScreen />;
    case 'broker':
      return <BrokerScreen />;
    case 'stockLevel':
      return <StockLevelScreen />;
    case 'devTools':
      return <DevToolsScreen />;
  }
}
