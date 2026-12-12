import type { Strategy, TradeCoin } from '@osprey/shared';
import * as Clipboard from 'expo-clipboard';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Notice } from '../../components/StateView';
import { Button, Card, Choice, Empty, Loaded, PlaceholderBadge, Row, Section, TextField } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { formatPct } from '../../lib/format';
import { useSession } from '../../state/session';
import { text } from '../../theme';

// For testing the alpha, only when the API runs with DEV_TOOLS=1 (Me.devTools): a fake engine signal, finishing
// pretend bank transfers now, and where this app talks to.

const SHARES = [0, 0.1, 0.25, 0.5, 0.75, 1] as const;

export function DevToolsScreen() {
  const { me } = useSession();
  if (!me.devTools) {
    return (
      <ScreenFrame title="Developer tools">
        <Section n="01" title="Developer tools">
          <Empty title="Developer tools are off" body="This Osprey server doesn't have developer tools turned on." />
        </Section>
      </ScreenFrame>
    );
  }
  return (
    <ScreenFrame title="Developer tools">
      <Notice
        tone="warn"
        title="Testing only"
        body="For trying the alpha on a test server. People using Osprey never see these tools."
        style={styles.notice}
      />
      <TestSignal />
      <Transfers />
      <About />
    </ScreenFrame>
  );
}

function TestSignal() {
  const q = useApi('strategies', api.getStrategies);
  return (
    <Section n="01" title="Test signal" meta={<PlaceholderBadge label="Dev only" />}>
      <Loaded q={q} label="Loading strategies">
        {(list) => (list.length ? <SignalForm strategies={list} /> : <Empty title="No strategies on this server" />)}
      </Loaded>
    </Section>
  );
}

function SignalForm({ strategies }: { strategies: Strategy[] }) {
  const { run, busy } = useRun();
  const toast = useToast();
  const [slug, setSlug] = useState(strategies[0].slug);
  const strategy = strategies.find((s) => s.slug === slug) ?? strategies[0];
  const [coin, setCoin] = useState<TradeCoin>(strategy.coins[0]);
  const [share, setShare] = useState<number>(0.5);
  const [reason, setReason] = useState('');
  const coinOk = strategy.coins.includes(coin);

  function pickStrategy(next: string) {
    setSlug(next);
    const s = strategies.find((x) => x.slug === next);
    if (s && !s.coins.includes(coin)) setCoin(s.coins[0]);
  }

  async function send() {
    const res = await run(
      () => api.devTestSignal({ strategy: strategy.slug, coin, targetShare: share, reason: reason.trim() || undefined }),
      {
        invalidates: ['approvals', 'account', 'activity', 'inbox', 'subscriptions', 'history'],
      },
    );
    if (!res) return;
    toast.show(
      res.accepted
        ? `Sent. ${res.accepted} subscription${res.accepted === 1 ? '' : 's'} got it.`
        : 'Sent, but no subscription on default settings got it. Subscribe to this strategy first.',
    );
  }

  return (
    <Card padded>
      <Text style={text.body}>
        As if the engine sent it, but only to you. Your subscriptions to the strategy on default settings get it: Approve-each-trade ones get an approval,
        Auto-trade ones fill (with the permission on). A target share of 0% sells the coin.
      </Text>
      <View style={styles.gap16}>
        <Choice
          label="Strategy"
          options={strategies.map((s) => s.slug)}
          value={slug}
          onChange={pickStrategy}
          format={(s) => strategies.find((x) => x.slug === s)?.name ?? s}
        />
      </View>
      <View style={styles.gap16}>
        <Choice label="Coin" options={strategy.coins} value={coinOk ? coin : undefined} onChange={setCoin} />
      </View>
      <View style={styles.gap16}>
        <Choice
          label="Target share of the sleeve"
          options={SHARES}
          value={share as (typeof SHARES)[number]}
          onChange={setShare}
          format={(v) => formatPct(v * 100)}
        />
      </View>
      <View style={styles.gap16}>
        <TextField
          label="Why (optional)"
          value={reason}
          onChange={setReason}
          placeholder="Test signal from developer tools"
          maxLength={500}
        />
      </View>
      <Button
        label="Send test signal"
        variant="primary"
        onPress={() => void send()}
        loading={busy}
        disabledReason={coinOk ? null : 'Pick a coin first.'}
        style={styles.gap24}
      />
    </Card>
  );
}

function Transfers() {
  const { run, busy } = useRun();
  return (
    <Section n="02" title="Pretend transfers" meta={<PlaceholderBadge label="Dev only" />}>
      <Card padded>
        <Text style={text.body}>Pretend bank deposits and cash-outs take a little while. This completes every pending one now.</Text>
        <Button
          label="Finish pending transfers"
          variant="secondary"
          onPress={() =>
            void run(api.devFinishTransfers, {
              invalidates: ['bank', 'account', 'activity', 'inbox'],
              success: 'Pending transfers finished.',
            })
          }
          loading={busy}
          style={styles.gap16}
        />
      </Card>
    </Section>
  );
}

function About() {
  const { me } = useSession();
  const toast = useToast();
  const [deviceId, setDeviceId] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void api.getDeviceId().then((id) => alive && setDeviceId(id));
    return () => {
      alive = false;
    };
  }, []);

  async function copy() {
    if (!deviceId) return;
    try {
      await Clipboard.setStringAsync(deviceId);
      toast.show('Device id copied.', 'success');
    } catch {
      toast.show("Couldn't copy here. Press and hold the id to copy it.", 'error');
    }
  }

  return (
    <Section n="03" title="This app" meta={<PlaceholderBadge label="Dev only" />}>
      <Card>
        <Row first label="API base URL" detail={api.API_BASE ?? 'Not set: this build has no API address'} />
        <Row label="Device id" detail={deviceId ?? 'Reading'} />
        <Row label="Account id" detail={me.accountId} />
        <Row label="Signed in as" detail={me.kind === 'privy' ? 'Privy login' : 'This device'} />
        <View style={styles.pad}>
          <Button
            label="Copy device id"
            variant="ghost"
            onPress={() => void copy()}
            disabledReason={deviceId ? null : 'Reading the device id.'}
          />
        </View>
      </Card>
    </Section>
  );
}

const styles = StyleSheet.create({
  notice: { marginTop: 16 },
  pad: { padding: 16 },
  gap16: { marginTop: 16 },
  gap24: { marginTop: 24 },
});
