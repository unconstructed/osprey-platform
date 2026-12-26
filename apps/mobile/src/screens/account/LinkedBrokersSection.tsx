import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import type { BrokerLink } from '@osprey/shared';

import * as api from '../../api/client';
import { AFTER_REAL_MONEY_CHANGE, invalidate, useApi, useRun } from '../../api/hooks';
import { Card, ConfirmSheet, ErrorBox, Led, Meta, Row, Section } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { closeSignIn, connectWithSignIn, openSignInWindow, type SignInOutcome } from '../../lib/signInSheet';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { AccountMark, Rows } from './AccountPage';
import { markOf } from './accounts';
import { accountDetail, brokersToAdd } from './linkedBrokers';
import { SignInNotice } from './SignInNotice';

// Your own broker, connected through SnapTrade: pick one, sign in on its page, then open it here (LinkedAccountScreen).
// Shows nothing until it is opened on the server for this person.

/** The sign-in finishes in another window, and a new account takes a moment to load: look more often then. */
const POLL_MS = { signingIn: 5_000, loading: 10_000, idle: 60_000 };

export function LinkedBrokersSection({ n }: { n: string }) {
  const { run, busy } = useRun();
  const [picked, setPicked] = useState<{ id: string; name: string; reconnect?: string } | null>(null);
  const [outcome, setOutcome] = useState<SignInOutcome | null>(null);
  const [leaving, setLeaving] = useState<BrokerLink | null>(null);
  const [every, setEvery] = useState(POLL_MS.idle);
  const nav = useNav();
  const query = useApi('brokerLinks', api.getBrokerLinks, { pollMs: every });
  const d = query.data?.available ? query.data : null;

  const loading = !!d?.links.some((l) => l.working && (l.accounts.length === 0 || l.accounts.some((a) => !a.loaded)));
  const next = picked ? POLL_MS.signingIn : loading ? POLL_MS.loading : POLL_MS.idle;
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
      void invalidate('activity');
    }
  }

  if (query.data && !d) return null;
  if (!d) return query.error ? <ErrorBox error={query.error} onRetry={() => void query.refresh()} retrying={query.refreshing} /> : null;

  // Straight from the tap: on the web the sign-in window has to open before the request goes out.
  const connect = async (to: { id: string; name: string; reconnect?: string }) => {
    setPicked(to);
    setOutcome(null);
    const got = await connectWithSignIn(() => run(() => api.connectBroker(to.id, to.reconnect)), undefined, to.name);
    setOutcome(got);
    if (got.kind === 'none') setPicked(null);
    void query.refresh();
  };
  const add = brokersToAdd(d);

  return (
    <Section n={n} title="Your own broker" meta={<Meta led={<Led on={!!working} tint={color.ink} still />}>{working ? 'Connected' : 'Not connected'}</Meta>}>
      <Rows>
        {d.links.flatMap((l) => {
          const mark = <AccountMark letters={markOf(l.name)} />;
          if (l.working && l.accounts.length)
            return l.accounts.map((a) => (
              <Row
                key={a.id}
                mark={mark}
                label={l.name}
                detail={accountDetail(a)}
                value={a.loaded && a.total !== null ? formatUsd(a.total) : undefined}
                onPress={() => nav.push({ name: 'linkedAccount', link: l.id, account: a.id })}
              />
            ));
          // No account to open: it can still be disconnected here.
          return [
            l.working ? (
              <Row key={l.id} mark={mark} label={l.name} detail="Loading your account" />
            ) : (
              <Row key={l.id} mark={mark} label={l.name} detail="Sign in again to reconnect" onPress={() => void connect({ id: l.broker, name: l.name, reconnect: l.id })} />
            ),
            <Row key={`${l.id}-off`} label={`Disconnect ${l.name}`} detail="Nothing is sold" onPress={() => setLeaving(l)} />,
          ];
        })}
      </Rows>
      {add.length ? (
        <Card style={[styles.card, d.links.length ? styles.gap16 : null]}>
          {add.map((b, i) => (
            <Row key={b.id} first={i === 0} mark={<AccountMark letters={markOf(b.name)} />} label={b.name} onPress={busy ? undefined : () => void connect(b)} />
          ))}
        </Card>
      ) : null}
      {picked ? <SignInNotice outcome={outcome} onContinue={(url) => void (openSignInWindow(url) && setOutcome({ kind: 'opened' }))} onRetry={() => void connect(picked)} busy={busy} who={picked.name} /> : null}
      <Text style={[text.fine, styles.fine]}>You sign in on your broker’s own page, through SnapTrade. Osprey never sees your password.</Text>

      <DisconnectBroker link={leaving} onClose={() => setLeaving(null)} />
    </Section>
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

const styles = StyleSheet.create({
  card: { overflow: 'hidden' },
  gap16: { marginTop: 16 },
  fine: { marginTop: 8 },
});
