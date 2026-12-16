// What the app knows about the user's own wallet (Live mode).

export type Wallet =
  /** Login isn't built for this platform yet (the phone needs its own build). */
  | { status: 'unavailable'; reason: string }
  | { status: 'loading' }
  | { status: 'out'; login: () => void }
  /** Logged in; the wallet is still being created. */
  | { status: 'creating'; email: string | null; logout: () => void; getAccessToken: () => Promise<string | null> }
  | {
      status: 'in';
      address: string;
      email: string | null;
      logout: () => void;
      getAccessToken: () => Promise<string | null>;
      /** Sends test USDC (in its smallest unit) on Base Sepolia; Privy asks the person to approve. Returns the hash. */
      sendUsdc: (to: `0x${string}`, units: bigint) => Promise<`0x${string}`>;
      /** Real money (the owner): sends USDC on Base mainnet, in Privy's own window (lib/realSend.ts guards it). */
      sendRealUsdc: (to: `0x${string}`, units: bigint) => Promise<`0x${string}`>;
      /** Privy's own window to copy the wallet's key. Osprey never sees it. */
      exportKey: () => Promise<void>;
      /** Adds Osprey's key to the wallet with Osprey's policy (Privy asks the person to allow it), or removes it. */
      addOspreyKey: (signerId: string, policyId: string) => Promise<void>;
      removeOspreyKey: () => Promise<void>;
      /** Whether the wallet has a key added (Privy's "delegated"); null when Privy doesn't say. */
      keyOn: boolean | null;
    };
