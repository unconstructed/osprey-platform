import type { BrokerLink } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import * as api from '../../api/client';
import { AFTER_REAL_MONEY_CHANGE, invalidate, useApi, useRun } from '../../api/hooks';
import { useOpenOnSide } from '../../components/AppBar';
import { ScreenFrame } from '../../components/ScreenFrame';
import { ConfirmSheet, ErrorBox, Loading, Row, Section } from '../../components/ui';
import { closeSignIn, connectWithSignIn, openSignInWindow, type SignInOutcome } from '../../lib/signInSheet';
import { useNav } from '../../nav/nav';
import { text } from '../../theme';
import { AccountMark, Rows, TradeTags } from './AccountPage';
import { markOf } from './accounts';
import { brokersToAdd } from './linkedBrokers';
import { SignInNotice } from './SignInNotice';
import { useOsprey } from './useOsprey';

// Account > Add an account: one you already have (at a broker, connected through SnapTrade: sign in on its page, then its
// own page opens here), or a new one with Osprey (your wallet for crypto, a stock account at Alpaca). The tags say what
// Osprey could trade for you there.

/** The sign-in finishes in another window, and a new account takes a moment to load: look more often then. */
const POLL_MS = { signingIn: 5_000, loading: 10_000, idle: 60_000 };
const ready = (l: BrokerLink) => l.working && l.accounts.length > 0;

export function AddAccountScreen() {
  const { run, busy } = useRun();
  const nav = useNav();
  const open = useOpenOnSide();
  const osprey = useOsprey();
  const [picked, setPicked] = useState<{ id: string; name: string; reconnect?: string } | null>(null);
  const [outcome, setOutcome] = useState<SignInOutcome | null>(null);
  const [leaving, setLeaving] = useState<BrokerLink | null>(null);
  const [every, setEvery] = useState(POLL_MS.idle);
  const query = useApi('brokerLinks', api.getBrokerLinks, { pollMs: every });
  const d = query.data?.available ? query.data : null;

  const waiting = !!d?.links.some((l) => l.working && !ready(l));
  const next = picked ? POLL_MS.signingIn : waiting ? POLL_MS.loading : POLL_MS.idle;
  if (next !== every) setEvery(next);

  // The sign-in just finished: put the app back in front.
  const working = d ? d.links.filter((l) => l.working).length : null;
  const [seen, setSeen] = useState<number | null>(null);
  if (working !== seen) {
    setSeen(working);
    if (seen !== null && working !== null && working > seen) {
      setPicked(null);
      setOutcome(null);
      closeSignIn();
      void invalidate('activity', 'me');
    }
  }
  // Those that were fine when this opened are on the Account page; here only a new one, or one that needs you.
  const [had, setHad] = useState<readonly string[] | null>(null);
  if (d && !had) setHad(d.links.filter(ready).map((l) => l.id));
  const links = d?.links.filter((l) => !ready(l) || !had?.includes(l.id)) ?? [];
  const add = d ? brokersToAdd(d) : [];

  // Straight from the tap: on the web the sign-in window has to open before the request goes out.
  const connect = async (to: { id: string; name: string; reconnect?: string }) => {
    setPicked(to);
    setOutcome(null);
    const got = await connectWithSignIn(() => run(() => api.connectBroker(to.id, to.reconnect)), undefined, to.name);
    setOutcome(got);
    if (got.kind === 'none') setPicked(null);
    void query.refresh();
  };

  // What you don't have yet with Osprey. Crypto only for whoever may use it.
  const newWallet = osprey.hasCrypto && !!osprey.crypto && !osprey.crypto.wallet;
  const newStocks = !osprey.loading && !osprey.hasStocks;
  let count = 0;
  const n = () => String(++count).padStart(2, '0');

  return (
    <ScreenFrame title="Add an account" bothSides>
      {links.length ? (
        <Section n={n()} title="Connected">
          <Rows>
            {links.flatMap((l) => {
              const mark = <AccountMark letters={markOf(l.name)} />;
              if (ready(l)) return [<Row key={l.id} mark={mark} label={l.name} detail="Connected. Tap to choose what Osprey trades" onPress={() => nav.push({ name: 'linkedAccount', link: l.id, account: l.accounts[0].id })} />];
              return [
                l.working ? (
                  <Row key={l.id} mark={mark} label={l.name} detail="Loading your account" />
                ) : (
                  <Row key={l.id} mark={mark} label={l.name} detail="Sign in again to reconnect" onPress={() => void connect({ id: l.broker, name: l.name, reconnect: l.id })} />
                ),
                // No account to open: it can still be disconnected here.
                <Row key={`${l.id}-off`} label={`Disconnect ${l.name}`} detail="Nothing is sold" onPress={() => setLeaving(l)} />,
              ];
            })}
          </Rows>
        </Section>
      ) : null}
      {!d && !query.data ? query.error ? <ErrorBox error={query.error} onRetry={() => void query.refresh()} retrying={query.refreshing} /> : <Loading label="Loading the list" /> : null}
      {add.length ? (
        <Section n={n()} title="I already have one">
          <Rows>
            {add.map((b) => (
              <Row
                key={b.id}
                mark={<AccountMark letters={markOf(b.name)} />}
                label={b.name}
                tags={b.trades.length ? <TradeTags trades={b.trades} /> : undefined}
                detail={b.trades.length ? undefined : 'To see what is in it'}
                onPress={busy ? undefined : () => void connect(b)}
              />
            ))}
          </Rows>
          {picked ? <SignInNotice outcome={outcome} onContinue={(url) => void (openSignInWindow(url) && setOutcome({ kind: 'opened' }))} onRetry={() => void connect(picked)} busy={busy} who={picked.name} /> : null}
          <Text style={[text.fine, styles.fine]}>You sign in on its own page, through SnapTrade. Osprey never sees your password.</Text>
        </Section>
      ) : null}
      {newWallet || newStocks ? (
        <Section n={n()} title="I need a new one">
          <Rows>
            {newWallet ? <Row mark={<AccountMark letters="O" />} label="Osprey wallet" tags={<TradeTags trades={['crypto']} />} onPress={() => void open({ name: 'realWallet' }, 'crypto', 'real', true)} /> : null}
            {newStocks ? <Row mark={<AccountMark letters="O" />} label="Osprey stocks" tags={<TradeTags trades={['stocks']} />} onPress={() => void open({ name: 'broker' }, 'stocks', undefined, true)} /> : null}
          </Rows>
        </Section>
      ) : null}
      <DisconnectBroker link={leaving} onClose={() => setLeaving(null)} />
    </ScreenFrame>
  );
}

/** "Disconnect Coinbase?" `onDone`: it is disconnected. */
export function DisconnectBroker({ link, onClose, onDone }: { link: BrokerLink | null; onClose: () => void; onDone?: () => void }) {
  const { run, busy } = useRun();
  const disconnect = async () => {
    const done = link && (await run(() => api.disconnectBroker(link.id), { invalidates: ['brokerLinks', ...AFTER_REAL_MONEY_CHANGE], success: 'Disconnected. Nothing was sold.' }));
    onClose();
    if (done) onDone?.();
  };
  return (
    <ConfirmSheet
      visible={link !== null}
      title={`Disconnect ${link?.name ?? 'broker'}?`}
      body="Osprey forgets its access. Nothing is sold."
      confirmLabel="Disconnect"
      cancelLabel="Stay connected"
      danger
      busy={busy}
      onConfirm={() => void disconnect()}
      onCancel={onClose}
    />
  );
}

const styles = StyleSheet.create({ fine: { marginTop: 8 } });
