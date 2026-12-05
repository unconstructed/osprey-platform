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
    };
