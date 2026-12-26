import type { PaidStatus } from '../lib/addMoney';
import type { SignInWay } from '../lib/signIn';

// What the app knows about the user's own wallet.

export type Wallet =
  /** Login isn't built for this platform yet (the phone needs its own build). */
  | { status: 'unavailable'; reason: string }
  | { status: 'loading' }
  /** Logged out: the ways to sign up or log in (one step does both), and why the last try didn't finish. */
  | { status: 'out'; ways: SignInWay[]; signIn: (way: SignInWay) => void; problem: string | null }
  /** Logged in; the wallet is still being created. */
  | { status: 'creating'; email: string | null; logout: () => void; getAccessToken: () => Promise<string | null> }
  | {
      status: 'in';
      address: string;
      email: string | null;
      logout: () => void;
      getAccessToken: () => Promise<string | null>;
      /** Sends USDC on Base out of this wallet, signed by this login (lib/realSend.ts guards it). walletId: the
       * wallet's id at Privy (GET /real-money). landed: it is there; false: still on its way. */
      sendRealUsdc: (walletId: string, to: `0x${string}`, units: bigint) => Promise<{ landed: boolean }>;
      /** Privy's own window to pay by bank or card for USDC on Base, into this wallet (lib/addMoney.ts). Answers how the
       * payment ended; the USDC lands later. `test`: no real money moves. */
      addMoney: (test: boolean) => Promise<PaidStatus>;
      /** Privy's own window to copy the wallet's key. Osprey never sees it. */
      exportKey: () => Promise<void>;
      /** Adds Osprey's key to the wallet with Osprey's policy (Privy asks the person to allow it), or removes it. */
      addOspreyKey: (signerId: string, policyId: string) => Promise<void>;
      removeOspreyKey: () => Promise<void>;
      /** Whether the wallet has a key added (Privy's "delegated"); null when Privy doesn't say. */
      keyOn: boolean | null;
    };
