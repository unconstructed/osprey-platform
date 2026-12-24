import { signInEmail, signInProblem, signInWays } from '../signIn';

const off = { google_oauth: false, apple_oauth: false, custom_oauth_providers: [] };
const microsoft = { provider: 'custom:microsoft' as const, provider_display_name: 'Microsoft' };

describe('the ways to sign up or log in', () => {
  it('shows only email while nothing else is switched on in Privy, or before its settings load', () => {
    expect(signInWays(off).map((w) => w.id)).toEqual(['email']);
    expect(signInWays(undefined).map((w) => w.id)).toEqual(['email']);
  });

  it('shows each way that is switched on, email last', () => {
    const ways = signInWays({ google_oauth: true, apple_oauth: true, custom_oauth_providers: [microsoft] });
    expect(ways.map((w) => w.name)).toEqual(['Google', 'Apple', 'Microsoft', 'email']);
    expect(ways[2].id).toBe('custom:microsoft');
  });

  it('leaves out a custom provider that is switched off', () => {
    expect(signInWays({ ...off, custom_oauth_providers: [{ ...microsoft, enabled: false }] })).toHaveLength(1);
  });

  it('says how to go on when a sign-in fails', () => {
    expect(signInProblem(new Error("It looks like you're using an in-app browser."))).toMatch(/Safari or Chrome/);
    expect(signInProblem(new Error('oauth_user_denied'))).toMatch(/Try again/);
    expect(signInProblem(null)).toMatch(/Try again/);
  });

  it('finds the email whichever way the person came', () => {
    expect(signInEmail(null)).toBeNull();
    expect(signInEmail({ linkedAccounts: [] })).toBeNull();
    expect(signInEmail({ email: { address: 'a@x.co' }, google: { email: 'g@x.co' }, linkedAccounts: [] })).toBe('a@x.co');
    expect(signInEmail({ google: { email: 'g@x.co' }, linkedAccounts: [] })).toBe('g@x.co');
    expect(signInEmail({ apple: { email: 'p@x.co' }, linkedAccounts: [] })).toBe('p@x.co');
    const account = { type: 'custom:microsoft', email: 'm@x.co' };
    expect(signInEmail({ linkedAccounts: [{ type: 'wallet' }, account] })).toBe('m@x.co');
  });
});
