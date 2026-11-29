// What the app knows about the user's own wallet (Live mode).

export type Wallet =
  /** Login isn't built for this platform yet (the phone needs its own build). */
  | { status: 'unavailable'; reason: string }
  | { status: 'loading' }
  | { status: 'out'; login: () => void }
  /** Logged in; the wallet is still being created. */
  | { status: 'creating'; email: string | null; logout: () => void }
  | { status: 'in'; address: string; email: string | null; logout: () => void };
