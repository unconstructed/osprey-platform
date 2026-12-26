import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { AFTER_REAL_CRYPTO_CHANGE, useAccount, useRealCrypto, useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Sheet, SheetActions } from '../../components/Sheet';
import { Notice } from '../../components/StateView';
import { Button, Card, ConfirmSheet, Details, ErrorBox, Led, Loaded, Loading, Meta, Row, Section, TextButton, TextField } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import {
  COINBASE_FEES,
  COINBASE_TURN_OFF_TEXT,
  coinbaseTurnOnText,
  cryptoCapLines,
  cryptoState,
  priceGuard,
  REAL_MONEY_CONFIRM,
  type RealCrypto,
  typedRealMoney,
} from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { PoolRows } from '../strategies/parts';
import { Readout } from '../trade/parts';

// Account > Coinbase > Crypto limits and fees: trading coins in your own connected Coinbase, a book of its own beside the wallet on
// Base. The switch (REAL MONEY typed; no key to add, the connection is the permission), Osprey's caps, and what is
// there. Money comes and goes in the Coinbase app.

export function CoinbaseCryptoScreen() {
  const q = useRealCrypto();
  const account = useAccount();
  const c = q.data?.crypto;
  const strategies = account.data?.sleeves ?? [];
  return (
    <ScreenFrame title="Crypto in Coinbase" refresh={{ refreshing: q.refreshing, onRefresh: () => void Promise.all([q.refresh(), account.refresh()]) }}>
      {!c ? (
        q.error ? (
          <ErrorBox error={q.error} onRetry={() => void q.refresh()} retrying={q.refreshing} />
        ) : (
          <Loading label="Loading your Coinbase" />
        )
      ) : (
        <>
          <SwitchSection crypto={c} />
          {c.changedAt ? (
            <Section n="02" title="Free money there" meta={<Meta>{c.matchesBooks == null ? 'Not checked yet' : c.matchesBooks ? "Matches Osprey's books" : "Differs from Osprey's books"}</Meta>}>
              <Loaded q={account}>{(a) => <PoolRows pool={a.free} />}</Loaded>
              {strategies.length ? (
                <Card style={styles.gap16}>
                  {strategies.map((s, i) => (
                    <Row key={s.subscriptionId} first={i === 0} label={s.name} detail="Held by this strategy" value={s.valueUsd === null ? '—' : formatUsd(s.valueUsd)} />
                  ))}
                </Card>
              ) : null}
              {c.matchesBooks === false ? (
                <Notice tone="error" body="Your Coinbase and Osprey's books don't agree. If automatic trading is paused, look in Coinbase, then resume it in Account." style={styles.gap8} />
              ) : null}
              <Text style={[text.fine, styles.gap8]}>
                Add or take out money in the Coinbase app. Osprey looks every 5 minutes. Coins you already had have no purchase price here, so take-profit and trailing-stop rules leave them alone.
              </Text>
            </Section>
          ) : null}
        </>
      )}
    </ScreenFrame>
  );
}

function SwitchSection({ crypto: c }: { crypto: RealCrypto }) {
  const { push } = useNav();
  const [sheet, setSheet] = useState<'on' | 'off' | null>(null);
  const state = cryptoState(c);
  return (
    <Section
      n="01"
      title={c.on ? 'Crypto trading' : 'Turn on crypto'}
      meta={<Meta led={<Led on={state.on} tint={state.on ? color.danger : color.ink2} still />}>{state.title}</Meta>}
    >
      <Card padded>
        <Text style={text.body}>{c.on ? state.detail : 'Buy and sell coins in your own Coinbase, with its own strategies, rules and limits. Osprey can trade there, but it can never send your money out.'}</Text>
        <View style={styles.gap16}>
          <Readout lines={cryptoCapLines(c)} />
        </View>
        <TextButton label="Set lower limits of your own" onPress={() => push({ name: 'limits' })} />
        <Details label="How it works">
          <Text style={text.fine}>One trade goes out at a time. It spends your dollars or your USDC, whichever is more. Sells are never capped. Coins you already hold there count as put into coins.</Text>
          <Text style={[text.fine, styles.gap8]}>{priceGuard(c)}</Text>
          <Text style={[text.fine, styles.gap8]}>{COINBASE_FEES}</Text>
        </Details>
        <Button
          label={c.on ? 'Turn off crypto' : 'Turn on crypto'}
          variant={c.on ? 'secondary' : 'primary'}
          onPress={() => setSheet(c.on ? 'off' : 'on')}
          disabledReason={c.on || c.ready ? null : state.detail}
          style={styles.gap16}
        />
      </Card>
      <CoinbaseSwitchSheets crypto={c} sheet={sheet} onClose={() => setSheet(null)} />
    </Section>
  );
}

/** The sheets that turn crypto in their Coinbase on (REAL MONEY typed) and off, whichever book the app shows. */
export function CoinbaseSwitchSheets({ crypto: c, sheet, onClose }: { crypto: RealCrypto; sheet: 'on' | 'off' | null; onClose: () => void }) {
  const { run, busy } = useRun();
  const [typed, setTyped] = useState('');
  const typedIt = typedRealMoney(typed);
  const close = () => {
    onClose();
    setTyped('');
  };
  const turnOn = async () => {
    if (!typedIt) return;
    await run(() => api.inBook('coinbase', () => api.setRealCrypto({ on: true, confirm: REAL_MONEY_CONFIRM })), { invalidates: AFTER_REAL_CRYPTO_CHANGE, success: 'Crypto in your Coinbase is on.' });
    close(); // also when it failed: the message saying why waits until the sheet is gone
  };
  const turnOff = async () => {
    await run(() => api.inBook('coinbase', () => api.setRealCrypto({ on: false })), { invalidates: AFTER_REAL_CRYPTO_CHANGE, success: 'Crypto in your Coinbase is off. Nothing was sold.' });
    close();
  };
  return (
    <>
      <Sheet
        visible={sheet === 'on'}
        kind="confirm"
        title="Turn on crypto in your Coinbase?"
        onClose={close}
        footer={
          <SheetActions>
            <Button label="Turn on crypto" variant="danger" haptic="warn" onPress={() => void turnOn()} loading={busy} disabledReason={typedIt ? null : `Type ${REAL_MONEY_CONFIRM} first.`} />
            <Button label="Keep it off" variant="secondary" onPress={close} />
          </SheetActions>
        }
      >
        <Text style={text.body}>{coinbaseTurnOnText(c)}</Text>
        <Text style={[text.fine, styles.gap8]}>{COINBASE_FEES}</Text>
        <View style={styles.gap16}>
          <TextField label={`Type ${REAL_MONEY_CONFIRM}`} value={typed} onChange={setTyped} maxLength={20} autoComplete="off" />
        </View>
      </Sheet>
      <ConfirmSheet
        visible={sheet === 'off'}
        title="Turn off crypto in your Coinbase?"
        body={COINBASE_TURN_OFF_TEXT}
        confirmLabel="Turn off crypto"
        cancelLabel="Keep it on"
        busy={busy}
        onConfirm={() => void turnOff()}
        onCancel={close}
      />
    </>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
});
