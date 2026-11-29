import type { ReactNode } from 'react';

import type { Wallet } from './types';

// Phones: Privy's phone SDK needs a development build (it doesn't run in Expo Go),
// so login on the phone comes with that build. The web build uses
// WalletProvider.web.tsx instead.

const UNAVAILABLE: Wallet = {
  status: 'unavailable',
  reason: 'Login on the phone comes with the phone build. For now, log in on the web version.',
};

export function WalletProvider({ children }: { children: ReactNode }) {
  return children;
}

export function useWallet(): Wallet {
  return UNAVAILABLE;
}
