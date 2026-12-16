import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { AFTER_REAL_CRYPTO_CHANGE, invalidate, useRealCrypto, useRun } from '../../api/hooks';
import { Sheet, SheetActions } from '../../components/Sheet';
import { Button, Card, ConfirmSheet, ErrorBox, Led, Meta, RealMoneyBadge, Section, TextField, Toggle } from '../../components/ui';
import { formatWhen } from '../../lib/format';
import {
  coinsText,
  CRYPTO_ABOUT,
  CRYPTO_TURN_OFF_TEXT,
  cryptoCapLines,
  cryptoOnProblem,
  cryptoState,
  cryptoTurnOnText,
  priceGuard,
  REAL_MONEY_CONFIRM,
  typedRealMoney,
  unclearAnswer,
} from '../../lib/realMoney';
import { useToast } from '../../state/toast';
import { color, text } from '../../theme';
import { useWallet } from '../../wallet/WalletProvider';
import { Readout } from '../trade/parts';

// REAL MONEY > Account > Real money (crypto), the owner only: what it is, the server's caps (the app can't change
// them) and how much of them is used, and the switch. Turning on asks for REAL MONEY typed, then adds Osprey's key to
// the wallet in Privy's own window, then asks the server, which checks with Privy that the key is there with exactly
// Osprey's policy; if the server refuses, the key is taken off again. Turning off is one tap, and removes the key.

export function RealCryptoSection({ n }: { n: string }) {
  const q = useRealCrypto();
  const wallet = useWallet();
  const toast = useToast();
  const { run, busy } = useRun();
  const [sheet, setSheet] = useState<'on' | 'off' | null>(null);
  const [typed, setTyped] = useState('');
  const [step, setStep] = useState<string | null>(null);
  const c = q.data?.crypto;
  const address = wallet.status === 'in' ? wallet.address : null;

  const close = () => {
    setSheet(null);
    setTyped('');
    setStep(null);
  };

  if (!c) {
    return (
      <Section n={n} title="Real money (crypto)">
        {q.error ? <ErrorBox error={q.error} onRetry={() => void q.refresh()} retrying={q.refreshing} /> : <Text style={text.fine}>Loading</Text>}
      </Section>
    );
  }

  const state = cryptoState(c);
  const onProblem = cryptoOnProblem(c, address);
  const typedIt = typedRealMoney(typed);
  const working = busy || step !== null;

  const turnOn = async () => {
    if (!typedIt || onProblem || !c.signer || wallet.status !== 'in') return;
    setStep("Allow Osprey's key in Privy's window.");
    try {
      await wallet.addOspreyKey(c.signer.id, c.signer.policyId);
    } catch {
      setStep(null);
      toast.show("Osprey's key wasn't added, so real money stays off.", 'error');
      return;
    }
    setStep("Checking your wallet and Osprey's key.");
    let on = false;
    try {
      on = (await api.setRealCrypto({ on: true, confirm: REAL_MONEY_CONFIRM })).crypto?.on === true;
    } catch (e) {
      const err = api.toApiError(e);
      // No clear answer: the server may still turn it on, so read the switch again before taking the key off.
      if (unclearAnswer(err.status)) on = await api.getRealCrypto().then((s) => s.crypto?.on === true, () => false);
      if (!on) toast.show(err.message, 'error');
    } finally {
      void invalidate(...AFTER_REAL_CRYPTO_CHANGE);
    }
    if (on) {
      toast.show('Real money is on for crypto.', 'success');
      close();
      return;
    }
    // Refused, or still off when read again: the key comes off, so it is never on the wallet while real money is off.
    await wallet.removeOspreyKey().catch(() => toast.show("Osprey's key is still on your wallet. Remove it below.", 'error'));
    setStep(null);
  };

  const turnOff = async () => {
    const r = await run(() => api.setRealCrypto({ on: false }), { invalidates: AFTER_REAL_CRYPTO_CHANGE, success: 'Real money is off for crypto. Nothing was sold.' });
    if (r && wallet.status === 'in') {
      await wallet.removeOspreyKey().catch(() => toast.show("Real money is off, but Osprey's key is still on your wallet. Remove it below.", 'error'));
    }
    close();
  };

  const removeKey = () =>
    void run(async () => {
      if (wallet.status !== 'in') throw new Error('no wallet');
      await wallet.removeOspreyKey();
    }, { success: "Osprey's key is off your wallet." });

  // Off, with a key still on the wallet (the admin or a start turned it off, or the removal failed): ask once more.
  const keyLeft = !c.on && wallet.status === 'in' && wallet.keyOn === true;

  return (
    <Section
      n={n}
      title="Real money (crypto)"
      meta={<Meta led={<Led on={state.on} tint={state.on ? color.danger : color.ink2} still />}>{state.title}</Meta>}
    >
      <Card padded>
        {c.on ? <RealMoneyBadge style={styles.gapBelow} /> : null}
        <Text style={text.body}>{CRYPTO_ABOUT}</Text>
        <Text style={[text.heading, styles.gap16]}>{state.title}</Text>
        <Text style={[text.body, styles.gap4]}>{state.detail}</Text>
        <View style={styles.gap16}>
          <Readout lines={cryptoCapLines(c)} />
        </View>
        <Text style={[text.fine, styles.gap8]}>
          {`Coins: ${coinsText(c)}, with USDC as cash. ${priceGuard(c)} Sells are never capped. The caps are set on the server; your own limits and Pause everything still apply.`}
        </Text>
        {c.signer ? (
          <Text style={[text.fine, styles.gap8]}>
            {c.signer.ok && c.signer.checkedAt ? `Osprey's key checked ${formatWhen(c.signer.checkedAt)}.` : "Osprey's key is checked when you turn this on, then every hour."}
          </Text>
        ) : null}
        <View style={styles.toggle}>
          <Toggle
            label="Real money for crypto"
            value={c.on}
            onChange={(on) => setSheet(on ? 'on' : 'off')}
            disabled={working || (!c.on && onProblem !== null)}
          />
        </View>
        {!c.on && onProblem ? <Text style={[text.fine, styles.gap8]}>{onProblem}</Text> : null}
      </Card>

      {keyLeft ? (
        <Card padded style={styles.gap16}>
          <Text style={text.heading}>Osprey&apos;s key is still on your wallet</Text>
          <Text style={[text.body, styles.gap8]}>Real money is off, so nothing uses it. Remove it in Privy&apos;s window.</Text>
          <Button label="Remove Osprey's key" variant="secondary" onPress={removeKey} loading={busy} style={styles.gap16} />
        </Card>
      ) : null}

      <Sheet
        visible={sheet === 'on'}
        kind="confirm"
        title="Turn on real money for crypto?"
        onClose={close}
        footer={
          <SheetActions>
            <Button
              label="Turn on real money"
              variant="danger"
              haptic="warn"
              onPress={() => void turnOn()}
              loading={working}
              disabledReason={onProblem ?? (typedIt ? null : `Type ${REAL_MONEY_CONFIRM} first.`)}
            />
            <Button label="Keep it off" variant="secondary" onPress={close} />
          </SheetActions>
        }
      >
        <Text style={text.body}>{cryptoTurnOnText(c)}</Text>
        <View style={styles.gap16}>
          <TextField label={`Type ${REAL_MONEY_CONFIRM}`} value={typed} onChange={setTyped} maxLength={20} autoComplete="off" />
        </View>
        {step ? <Text style={[text.fine, styles.gap8]}>{step}</Text> : null}
      </Sheet>
      <ConfirmSheet
        visible={sheet === 'off'}
        title="Turn off real money for crypto?"
        body={CRYPTO_TURN_OFF_TEXT}
        confirmLabel="Turn off real money"
        cancelLabel="Keep it on"
        busy={busy}
        onConfirm={() => void turnOff()}
        onCancel={close}
      />
    </Section>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  gapBelow: { marginBottom: 12 },
  toggle: { marginTop: 12, paddingTop: 4, borderTopWidth: 1, borderTopColor: color.line },
});
