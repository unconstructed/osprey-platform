import { REAL_CHAIN_ID } from '@osprey/shared';
import { PrivyProvider, useCreateWallet, useDepositFunds, useExportWallet, useLoginWithOAuth, usePrivy, usePrivyClient_experimental, useSigners, useWallets, type ConnectedWallet } from '@privy-io/react-auth';
import { Component, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { base } from 'viem/chains';

import { PRIVY_APP_ID } from '../config';
import { addMoneyRequest } from '../lib/addMoney';
import { WALLET_LOADING, type Hex } from '../lib/chain';
import { sendRealUsdc } from '../lib/realSend';
import { signInEmail, signInProblem, signInWays, type SignInWay } from '../lib/signIn';
import { color } from '../theme';
import type { Wallet } from './types';

// Web: Privy's login (an email code in Privy's window; Google, Apple and Microsoft on
// their own pages and back) and an embedded wallet on Base, made automatically at first
// login, which is also the sign-up. Privy holds the keys; the app never sees them.
// If Privy can't load (its servers unreachable), login says it's unavailable.
// Adding or removing Osprey's key, adding money, sending USDC out and exporting the key each
// happen in Privy's own window.

const WalletContext = createContext<Wallet>({ status: 'loading' });
const PRIVY_DOWN: Wallet = { status: 'unavailable', reason: "Login couldn't start in this browser." };
/** Privy loads in a few seconds; past this, it's most likely unreachable. Login still turns up if it loads later. */
const PRIVY_SLOW_MS = 12_000;
const PRIVY_UNREACHABLE: Wallet = {
  status: 'unavailable',
  reason: "Osprey can't reach Privy, the service that runs login and your wallet.",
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
  const { depositFunds } = useDepositFunds();
  const { addSigners, removeSigners } = useSigners();
  const hasUser = !!user;
  const email = signInEmail(user);
  const address = user?.wallet?.address;
  const keyOn = typeof user?.wallet?.delegated === 'boolean' ? user.wallet.delegated : null;

  const client = usePrivyClient_experimental();
  // Also finishes a sign-in when Google, Apple or Microsoft sends the person back here.
  const { initOAuth, loading: returning, state: oauth } = useLoginWithOAuth();
  const problem = oauth.status === 'error' ? signInProblem(oauth.error) : null;
  const signIn = useCallback(
    (way: SignInWay) => {
      if (way.id === 'email') login({ loginMethods: ['email'] });
      else void initOAuth({ provider: way.id }).catch(() => undefined); // the hook's state has the error
    },
    [login, initOAuth],
  );
  // Going back from Google's page, Safari shows this page frozen mid sign-in: start it again.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => e.persisted && window.location.reload();
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  // A new person's wallet, whichever way they came: Privy's own createOnLogin skips Google, Apple and Microsoft. Asked
  // once per login; if it fails, the next time the app opens asks again (nothing but crypto needs the wallet).
  const { createWallet } = useCreateWallet();
  const needsWallet = ready && authenticated && user && !address ? user.id : null;
  const walletAsked = useRef<string | null>(null);
  useEffect(() => {
    if (!needsWallet || walletAsked.current === needsWallet) return;
    walletAsked.current = needsWallet;
    createWallet().catch(() => undefined);
  }, [needsWallet, createWallet]);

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
  const sendRealUsdcFn = useCallback(
    async (to: Hex, units: bigint): Promise<Hex> => {
      const own = walletsRef.current.find((w) => !!address && w.address.toLowerCase() === address.toLowerCase());
      if (!own || !address) throw new Error(WALLET_LOADING);
      await own.switchChain(REAL_CHAIN_ID);
      return sendRealUsdc(await own.getEthereumProvider(), address as Hex, to, units);
    },
    [address],
  );
  const addMoney = useCallback(async () => {
    if (!address) throw new Error(WALLET_LOADING);
    await depositFunds(addMoneyRequest(address as Hex));
  }, [address, depositFunds]);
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
    if (!authenticated || !hasUser) {
      if (returning) return { status: 'loading' };
      return { status: 'out', ways: signInWays(client.app.getConfig()), signIn, problem };
    }
    const signOut = () => void logout();
    return address
      ? { status: 'in', address, email, logout: signOut, getAccessToken, sendRealUsdc: sendRealUsdcFn, addMoney, exportKey, addOspreyKey, removeOspreyKey, keyOn }
      : { status: 'creating', email, logout: signOut, getAccessToken };
  }, [ready, slow, authenticated, hasUser, address, email, returning, client, signIn, problem, logout, getAccessToken, sendRealUsdcFn, addMoney, exportKey, addOspreyKey, removeOspreyKey, keyOn]);
  return <WalletContext.Provider value={wallet}>{children}</WalletContext.Provider>;
}

export function WalletProvider({ children }: { children: ReactNode }) {
  return (
    <PrivyBoundary fallback={<WalletContext.Provider value={PRIVY_DOWN}>{children}</WalletContext.Provider>}>
      <PrivyProvider
        appId={PRIVY_APP_ID}
        config={{
          loginMethods: ['email'],
          appearance: { theme: 'light', accentColor: color.accent, landingHeader: 'Sign up or log in' },
          // PrivyWallet makes it (createWallet), so there is one path for every way in.
          embeddedWallets: { ethereum: { createOnLogin: 'off' } },
          defaultChain: base,
          // Every send goes through lib/realSend.ts.
          supportedChains: [base],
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
