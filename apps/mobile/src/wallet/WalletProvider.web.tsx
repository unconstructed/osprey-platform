import { PrivyProvider, useModalStatus, usePrivy } from '@privy-io/react-auth';
import type { ReactNode } from 'react';
import { baseSepolia } from 'viem/chains';

import { PRIVY_APP_ID } from '../config';
import { color } from '../theme';
import type { Wallet } from './types';

// Web: Privy's login (email code) and an embedded wallet on Base Sepolia, made
// automatically at first login. Privy holds the keys; the app never sees them.

export function WalletProvider({ children }: { children: ReactNode }) {
  return (
    <PrivyProvider
      appId={PRIVY_APP_ID}
      config={{
        loginMethods: ['email'],
        appearance: { theme: 'light', accentColor: color.accent, landingHeader: 'Log in to Osprey' },
        embeddedWallets: { ethereum: { createOnLogin: 'users-without-wallets' } },
        defaultChain: baseSepolia,
        supportedChains: [baseSepolia],
      }}
    >
      {children}
    </PrivyProvider>
  );
}

export function useWallet(): Wallet {
  const { ready, authenticated, user, login, logout } = usePrivy();
  const { isOpen } = useModalStatus();
  if (!ready) return { status: 'loading' };
  if (!authenticated || !user) return { status: 'out', login: () => login(), windowOpen: isOpen };
  const email = user.email?.address ?? null;
  const signOut = () => void logout();
  const address = user.wallet?.address;
  return address ? { status: 'in', address, email, logout: signOut } : { status: 'creating', email, logout: signOut };
}
