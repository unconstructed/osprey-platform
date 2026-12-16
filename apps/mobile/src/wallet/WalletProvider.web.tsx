import { REAL_CHAIN_ID } from '@osprey/shared';
import { PrivyProvider, useExportWallet, usePrivy, useSigners, useWallets, type ConnectedWallet } from '@privy-io/react-auth';
import { Component, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { base, baseSepolia } from 'viem/chains';

import { BASE_SEPOLIA, PRIVY_APP_ID } from '../config';
import { sendTestUsdc, WALLET_LOADING, type Hex } from '../lib/chain';
import { sendRealUsdc } from '../lib/realSend';
import { color } from '../theme';
import type { Wallet } from './types';

// Web: Privy's login (email code) and an embedded wallet on Base Sepolia, made
// automatically at first login. Privy holds the keys; the app never sees them.
// If Privy can't load (its servers unreachable), the app still runs: login says
// it's unavailable and Demo works as usual. The owner's real money uses the same
// wallet on Base mainnet: adding or removing Osprey's key, sending USDC out and
// exporting the key, each in Privy's own window.

const WalletContext = createContext<Wallet>({ status: 'loading' });
const PRIVY_DOWN: Wallet = { status: 'unavailable', reason: "Login couldn't start in this browser. Demo still works with pretend money." };
/** Privy loads in a few seconds; past this, it's most likely unreachable. Login still turns up if it loads later. */
const PRIVY_SLOW_MS = 12_000;
const PRIVY_UNREACHABLE: Wallet = {
  status: 'unavailable',
  reason: "Osprey can't reach Privy, the service that runs login and your wallet. Demo still works with pretend money.",
};

class PrivyBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function PrivyWallet({ children }: { children: ReactNode }) {
  const { ready, authenticated, user, login, logout, getAccessToken } = usePrivy();
  const { wallets } = useWallets();
  const { exportWallet } = useExportWallet();
  const { addSigners, removeSigners } = useSigners();
  const hasUser = !!user;
  const email = user?.email?.address ?? null;
  const address = user?.wallet?.address;
  const keyOn = typeof user?.wallet?.delegated === 'boolean' ? user.wallet.delegated : null;

  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (ready) return;
    const id = setTimeout(() => setSlow(true), PRIVY_SLOW_MS);
    return () => clearTimeout(id);
  }, [ready]);

  // The connected wallets change often; the send reads the latest without remaking the Wallet each time.
  const walletsRef = useRef<ConnectedWallet[]>(wallets);
  useEffect(() => {
    walletsRef.current = wallets;
  }, [wallets]);
  const sendUsdc = useCallback(
    async (to: Hex, units: bigint): Promise<Hex> => {
      const own = walletsRef.current.find((w) => !!address && w.address.toLowerCase() === address.toLowerCase());
      if (!own || !address) throw new Error(WALLET_LOADING);
      await own.switchChain(BASE_SEPOLIA.chainId);
      return sendTestUsdc(await own.getEthereumProvider(), address as Hex, to, units);
    },
    [address],
  );
  const sendRealUsdcFn = useCallback(
    async (to: Hex, units: bigint): Promise<Hex> => {
      const own = walletsRef.current.find((w) => !!address && w.address.toLowerCase() === address.toLowerCase());
      if (!own || !address) throw new Error(WALLET_LOADING);
      await own.switchChain(REAL_CHAIN_ID);
      return sendRealUsdc(await own.getEthereumProvider(), address as Hex, to, units);
    },
    [address],
  );
  const exportKey = useCallback(async () => {
    if (address) await exportWallet({ address });
  }, [address, exportWallet]);
  const addOspreyKey = useCallback(
    async (signerId: string, policyId: string) => {
      if (!address) throw new Error(WALLET_LOADING);
      await addSigners({ address, signers: [{ signerId, policyIds: [policyId] }] });
    },
    [address, addSigners],
  );
  const removeOspreyKey = useCallback(async () => {
    if (!address) throw new Error(WALLET_LOADING);
    await removeSigners({ address });
  }, [address, removeSigners]);

  const wallet = useMemo<Wallet>(() => {
    if (!ready) return slow ? PRIVY_UNREACHABLE : { status: 'loading' };
    if (!authenticated || !hasUser) return { status: 'out', login: () => login() };
    const signOut = () => void logout();
    return address
      ? { status: 'in', address, email, logout: signOut, getAccessToken, sendUsdc, sendRealUsdc: sendRealUsdcFn, exportKey, addOspreyKey, removeOspreyKey, keyOn }
      : { status: 'creating', email, logout: signOut, getAccessToken };
  }, [ready, slow, authenticated, hasUser, address, email, login, logout, getAccessToken, sendUsdc, sendRealUsdcFn, exportKey, addOspreyKey, removeOspreyKey, keyOn]);
  return <WalletContext.Provider value={wallet}>{children}</WalletContext.Provider>;
}

export function WalletProvider({ children }: { children: ReactNode }) {
  return (
    <PrivyBoundary fallback={<WalletContext.Provider value={PRIVY_DOWN}>{children}</WalletContext.Provider>}>
      <PrivyProvider
        appId={PRIVY_APP_ID}
        config={{
          loginMethods: ['email'],
          appearance: { theme: 'light', accentColor: color.accent, landingHeader: 'Log in to Osprey' },
          embeddedWallets: { ethereum: { createOnLogin: 'users-without-wallets' } },
          defaultChain: baseSepolia,
          // Base mainnet for the owner's real money only: every send there goes through lib/realSend.ts.
          supportedChains: [baseSepolia, base],
        }}
      >
        <PrivyWallet>{children}</PrivyWallet>
      </PrivyProvider>
    </PrivyBoundary>
  );
}

/** The user's own wallet. Logged in, it carries Privy's access-token getter (the session sends it to the API). */
export function useWallet(): Wallet {
  return useContext(WalletContext);
}
