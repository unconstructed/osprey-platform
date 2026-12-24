// The ways to sign up or log in, as Privy's dashboard has them switched on. A way that is off there would only fail,
// so its button doesn't show. Privy has no Microsoft of its own: it is added there as a custom provider.

export type SignInId = 'email' | 'google' | 'apple' | `custom:${string}`;
export type SignInWay = { id: SignInId; name: string };

/** The parts of Privy's public app settings read here. */
export type SignInConfig = {
  google_oauth: boolean;
  apple_oauth: boolean;
  custom_oauth_providers: readonly { provider: `custom:${string}`; provider_display_name: string; enabled?: boolean }[];
};

const EMAIL: SignInWay = { id: 'email', name: 'email' };

/** The buttons on the first screen, in order. Email always works. */
export function signInWays(config: SignInConfig | undefined): SignInWay[] {
  const ways: SignInWay[] = [];
  if (config?.google_oauth) ways.push({ id: 'google', name: 'Google' });
  if (config?.apple_oauth) ways.push({ id: 'apple', name: 'Apple' });
  for (const p of config?.custom_oauth_providers ?? []) {
    if (p.enabled !== false) ways.push({ id: p.provider, name: p.provider_display_name });
  }
  return [...ways, EMAIL];
}

/** What to say when a sign-in didn't finish. Google refuses the browsers built into other apps. */
export function signInProblem(error: unknown): string {
  return error instanceof Error && error.message.includes('in-app browser')
    ? "Google sign-in doesn't work inside another app's browser. Open this page in Safari or Chrome, or use your email."
    : "That sign-in didn't finish. Try again, or use your email.";
}

type SignInUser = {
  email?: { address: string };
  google?: { email: string };
  apple?: { email: string };
  linkedAccounts: readonly { type: string }[];
};

/** The email the person signed in with, whichever way they came. */
export function signInEmail(user: SignInUser | null): string | null {
  const custom = user?.linkedAccounts.find((a): a is { type: string; email: string } => a.type.startsWith('custom:') && 'email' in a && !!a.email);
  return user?.email?.address ?? user?.google?.email ?? user?.apple?.email ?? custom?.email ?? null;
}
