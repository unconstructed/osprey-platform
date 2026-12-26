import type { ReactNode } from 'react';

import { AccountScreen } from './AccountScreen';
import { AddAccountScreen } from './AddAccountScreen';
import { BrokerScreen } from './BrokerScreen';
import { LinkedAccountScreen } from './LinkedAccountScreen';
import { LimitsScreen } from './LimitsScreen';
import { LossLimitsScreen } from './LossLimitsScreen';
import { OspreyScreen } from './OspreyScreen';
import { PermissionScreen } from './PermissionScreen';
import { CryptoDepositScreen, CryptoScreen, CryptoWithdrawScreen } from './RealWalletScreen';
import { StockLevelScreen } from './StockLevelScreen';
import { TaxExportScreen } from './TaxExportScreen';
import { WalletScreen } from './WalletScreen';

// The Account tab's screens: its routes and their params. Push one from any tab with useNav().push(route). Strategies pushes 'stockLevel' too.

export type AccountRoute =
  | { name: 'account' }
  | { name: 'osprey' }
  | { name: 'addAccount' }
  | { name: 'wallet' }
  | { name: 'realWallet' }
  | { name: 'cryptoDeposit' }
  | { name: 'cryptoWithdraw' }
  | { name: 'limits' }
  | { name: 'lossLimits' }
  | { name: 'permission' }
  | { name: 'taxExport' }
  | { name: 'broker' }
  /** One account at a connected broker: the link's id, and the account's in it. */
  | { name: 'linkedAccount'; link: string; account: string }
  | { name: 'stockLevel' };

/** Every route name of this tab: the app finds a route's screen by these. Add new routes here and below. */
export const ACCOUNT_ROUTES = {
  account: true,
  osprey: true,
  addAccount: true,
  wallet: true,
  realWallet: true,
  cryptoDeposit: true,
  cryptoWithdraw: true,
  limits: true,
  lossLimits: true,
  permission: true,
  taxExport: true,
  broker: true,
  linkedAccount: true,
  stockLevel: true,
} satisfies Record<AccountRoute['name'], true>;

export function renderAccountRoute(route: AccountRoute): ReactNode {
  switch (route.name) {
    case 'account':
      return <AccountScreen />;
    case 'osprey':
      return <OspreyScreen />;
    case 'addAccount':
      return <AddAccountScreen />;
    case 'wallet':
      return <WalletScreen />;
    case 'realWallet':
      return <CryptoScreen />;
    case 'cryptoDeposit':
      return <CryptoDepositScreen />;
    case 'cryptoWithdraw':
      return <CryptoWithdrawScreen />;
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
    case 'linkedAccount':
      return <LinkedAccountScreen link={route.link} account={route.account} />;
    case 'stockLevel':
      return <StockLevelScreen />;
  }
}
