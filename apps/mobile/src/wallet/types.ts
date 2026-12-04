// What the app knows about the user's own wallet (Live mode).

export type Wallet =
  /** Login isn't built for this platform yet (the phone needs its own build). */
  | { status: 'unavailable'; reason: string }
  | { status: 'loading' }
  /** `windowOpen`: the login window is showing (it may be closed without logging in). */
  | { status: 'out'; login: () => void; windowOpen: boolean }
  /** Logged in; the wallet is still being created. */
  | { status: 'creating'; email: string | null; logout: () => void }
  | { status: 'in'; address: string; email: string | null; logout: () => void };
