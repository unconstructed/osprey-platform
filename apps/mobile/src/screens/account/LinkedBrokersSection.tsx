import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import type { BrokerLink } from '@osprey/shared';

import * as api from '../../api/client';
import { AFTER_REAL_MONEY_CHANGE, invalidate, useApi, useRun } from '../../api/hooks';
import { Button, Card, ConfirmSheet, ErrorBox, Led, Meta, Row, Section } from '../../components/ui';
import { closeSignIn, connectWithSignIn, openSignInWindow, type SignInOutcome } from '../../lib/signInSheet';
import { color, text } from '../../theme';
import { accountDetail, brokersToAdd, holdingDetail, holdingValue, moneyText } from './linkedBrokers';
import { SignInNotice } from './SignInNotice';

// Your own broker, connected through SnapTrade: pick one, sign in on its page, then see its cash and holdings here.
// Shows nothing until it is opened on the server for this person.

/** The sign-in finishes in another window, and a new account takes a moment to load: look more often then. */
const POLL_MS = { signingIn: 5_000, loading: 10_000, idle: 60_000 };
const SHOWN = 5;

export function LinkedBrokersSection({ n }: { n: string }) {
  const { run, busy } = useRun();
  const [picked, setPicked] = useState<{ id: string; name: string; reconnect?: string } | null>(null);
  const [outcome, setOutcome] = useState<SignInOutcome | null>(null);
  const [leaving, setLeaving] = useState<BrokerLink | null>(null);
  const [every, setEvery] = useState(POLL_MS.idle);
  const [moving, setMoving] = useState<{ link: BrokerLink; account: string; on: boolean } | null>(null);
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
  const disconnect = async () => {
    if (leaving) await run(() => api.disconnectBroker(leaving.id), { invalidates: ['brokerLinks', ...AFTER_REAL_MONEY_CHANGE], success: 'Disconnected. Nothing was sold.' });
    setLeaving(null);
  };
  const move = async () => {
    if (moving) await run(() => api.tradeStocksAt(moving.link.id, moving.account, moving.on), { invalidates: ['brokerLinks', ...AFTER_REAL_MONEY_CHANGE], success: moving.on ? 'Now turn on real money for stocks, in Account, Stocks.' : 'Stopped. Nothing was sold.' });
    setMoving(null);
  };
  const add = brokersToAdd(d);

  return (
    <Section n={n} title="Your own broker" meta={<Meta led={<Led on={!!working} tint={color.ink} still />}>{working ? 'Connected' : 'Not connected'}</Meta>}>
      {d.links.map((l) => (
        <Card key={l.id} style={styles.card}>
          {l.working && l.accounts.length === 0 ? <Row first label={l.name} detail="Loading your account" /> : null}
          {!l.working ? <Row first label={l.name} detail="Sign in again to reconnect" onPress={() => void connect({ id: l.broker, name: l.name, reconnect: l.id })} /> : null}
          {!l.working
            ? null
            : l.accounts.map((a, i) => [
                <Row key={a.id} first={i === 0} label={l.name} detail={accountDetail(a)} value={a.loaded && a.total !== null ? moneyText(a.total) : undefined} />,
                a.loaded ? <Row key={`${a.id}-cash`} label="Cash" value={moneyText(a.cash)} /> : null,
                ...a.holdings.slice(0, SHOWN).map((h, k) => <Row key={`${a.id}-${k}`} label={h.symbol} detail={holdingDetail(h)} value={holdingValue(h)} />),
                a.holdings.length > SHOWN ? <Row key={`${a.id}-more`} label={`${a.holdings.length - SHOWN} more`} /> : null,
                a.tradesStocks || l.canTradeStocks ? (
                  <Button
                    key={`${a.id}-stocks`}
                    label={a.tradesStocks ? 'Stop trading stocks here' : 'Trade stocks here'}
                    variant={a.tradesStocks ? 'secondary' : 'primary'}
                    onPress={() => setMoving({ link: l, account: a.id, on: !a.tradesStocks })}
                    style={styles.trade}
                  />
                ) : null,
              ])}
          <Button label="Disconnect" variant="secondary" onPress={() => setLeaving(l)} style={styles.button} />
        </Card>
      ))}
      {add.length ? (
        <Card style={styles.card}>
          {add.map((b, i) => (
            <Row key={b.id} first={i === 0} label={b.name} onPress={busy ? undefined : () => void connect(b)} />
          ))}
        </Card>
      ) : null}
      {picked ? <SignInNotice outcome={outcome} onContinue={(url) => void (openSignInWindow(url) && setOutcome({ kind: 'opened' }))} onRetry={() => void connect(picked)} busy={busy} who={picked.name} /> : null}
      <Text style={[text.fine, styles.fine]}>You sign in on your broker’s own page, through SnapTrade. Osprey never sees your password.</Text>

      <ConfirmSheet
        visible={leaving !== null}
        title={`Disconnect ${leaving?.name ?? 'broker'}?`}
        body="Osprey forgets its access. Nothing is sold."
        confirmLabel="Disconnect"
        cancelLabel="Stay connected"
        danger
        busy={busy}
        onConfirm={() => void disconnect()}
        onCancel={() => setLeaving(null)}
      />
      <ConfirmSheet
        visible={moving !== null}
        title={moving?.on ? `Trade stocks at ${moving.link.name}?` : `Stop trading stocks at ${moving?.link.name ?? 'your broker'}?`}
        body={moving?.on ? 'Your real-money stock orders go there. If real money is on, it turns off first and what runs now stops. Nothing is sold.' : 'Real money for stocks turns off, and what runs there stops. Nothing is sold.'}
        confirmLabel={moving?.on ? 'Trade here' : 'Stop'}
        cancelLabel="Cancel"
        danger={!moving?.on}
        busy={busy}
        onConfirm={() => void move()}
        onCancel={() => setMoving(null)}
      />
    </Section>
  );
}

const styles = StyleSheet.create({
  card: { overflow: 'hidden', marginBottom: 12 },
  button: { margin: 16 },
  trade: { marginHorizontal: 16, marginTop: 16 },
  fine: { marginTop: 4 },
});
