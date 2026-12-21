import type { RealMoneyStatus } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { AFTER_REAL_MONEY_CHANGE, useRun } from '../../api/hooks';
import { Sheet, SheetActions } from '../../components/Sheet';
import { Button, Card, ConfirmSheet, Led, Meta, RealMoneyBadge, Section, TextField, Toggle } from '../../components/ui';
import { confirmWithBiometrics } from '../../lib/biometric';
import {
  capDollars,
  capField,
  capsNote,
  NO_ACCOUNT_TEXT,
  readCap,
  REAL_MONEY_ABOUT,
  REAL_MONEY_CONFIRM,
  TURN_OFF_TEXT,
  turnOnText,
  typedRealMoney,
  usedValue,
} from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { Readout } from '../trade/parts';

// Account's "Real money (stocks)" card, for the owner and invited customers: AccountScreen shows it when GET
// /stocks/real-money says available, and everyone else sees nothing of it. What it is, your caps (lower your own, at
// most the server's), how much is in stocks, and the switch. A customer connects their own real-money Alpaca account
// on Stock broker first. Turning it on asks for REAL MONEY typed in a sheet, then Face ID or a fingerprint where the
// phone has one; turning it off says what stops.

export function RealMoneySection({ n, status: s }: { n: string; status: RealMoneyStatus }) {
  const nav = useNav();
  const { run, busy } = useRun();
  const [sheet, setSheet] = useState<'on' | 'off' | 'caps' | null>(null);
  const [typed, setTyped] = useState('');
  const [tradeCap, setTradeCap] = useState('');
  const [totalCap, setTotalCap] = useState('');
  const used = usedValue(s);
  const typedIt = typedRealMoney(typed);
  const trade = readCap(tradeCap, s.limitTradeUsd, 'a trade');
  const total = readCap(totalCap, s.limitTotalUsd, 'in stocks');

  const close = () => {
    setSheet(null);
    setTyped('');
  };
  const openCaps = () => {
    setTradeCap(capField(s.maxTradeUsd, s.limitTradeUsd));
    setTotalCap(capField(s.maxTotalUsd, s.limitTotalUsd));
    setSheet('caps');
  };
  const saveCaps = async (body: { maxTradeUsd: number | null; maxTotalUsd: number | null }) => {
    const r = await run(() => api.setRealMoneyCaps(body), { invalidates: ['realMoney', 'activity'], success: 'Your caps are saved.' });
    if (r) close();
  };
  const turnOn = async () => {
    if (!typedIt) return;
    if (!(await confirmWithBiometrics('Turn on real money for stocks'))) return;
    const r = await run(() => api.setRealMoney({ on: true, confirm: REAL_MONEY_CONFIRM }), {
      invalidates: AFTER_REAL_MONEY_CHANGE,
      success: 'Real money is on for stocks.',
    });
    if (r) close();
  };
  const turnOff = async () => {
    const r = await run(() => api.setRealMoney({ on: false }), { invalidates: AFTER_REAL_MONEY_CHANGE, success: 'Real money is off. Nothing was sold.' });
    if (r) close();
  };

  return (
    <Section
      n={n}
      title="Real money (stocks)"
      meta={<Meta led={<Led on={s.on} tint={s.on ? color.danger : color.ink2} still />}>{s.on ? 'On' : 'Off'}</Meta>}
    >
      <Card padded>
        {s.on ? <RealMoneyBadge style={styles.gapBelow} /> : null}
        <Text style={text.body}>{REAL_MONEY_ABOUT}</Text>
        <View style={styles.gap16}>
          <Readout
            lines={[
              { label: 'Most a trade', value: capDollars(s.maxTradeUsd) },
              { label: 'Most in stocks', value: capDollars(s.maxTotalUsd) },
              ...(used !== null ? [{ label: 'In stocks now', value: used, strong: true }] : []),
            ]}
          />
        </View>
        <Text style={[text.fine, styles.gap8]}>{capsNote(s)}</Text>
        <Button label="Lower your caps" variant="secondary" onPress={openCaps} style={styles.gap16} />
        {!s.account && !s.on ? (
          <View style={styles.toggle}>
            <Text style={[text.body, styles.gap8]}>{NO_ACCOUNT_TEXT}</Text>
            <Button label="Go to Stock broker" variant="primary" onPress={() => nav.push({ name: 'broker' })} style={styles.gap16} />
          </View>
        ) : (
          <View style={styles.toggle}>
            <Toggle label="Real money for stocks" value={s.on} onChange={(on) => setSheet(on ? 'on' : 'off')} disabled={busy} />
          </View>
        )}
      </Card>

      <Sheet
        visible={sheet === 'caps'}
        kind="confirm"
        title="Your real-money caps"
        onClose={close}
        footer={
          <SheetActions>
            <Button
              label="Save caps"
              variant="primary"
              onPress={() => void saveCaps({ maxTradeUsd: trade.usd, maxTotalUsd: total.usd })}
              loading={busy}
              disabledReason={trade.problem ?? total.problem}
            />
            <Button label="Use Osprey’s caps" variant="secondary" onPress={() => void saveCaps({ maxTradeUsd: null, maxTotalUsd: null })} />
          </SheetActions>
        }
      >
        <Text style={text.body}>
          Set your own, lower caps. Osprey allows at most {capDollars(s.limitTradeUsd)} a trade and {capDollars(s.limitTotalUsd)} in stocks. Leave one empty to use Osprey’s.
        </Text>
        <View style={styles.gap16}>
          <TextField label="Most a trade, in dollars" value={tradeCap} onChange={setTradeCap} placeholder={`Osprey’s: ${capDollars(s.limitTradeUsd)}`} keyboardType="decimal-pad" maxLength={12} error={trade.problem} />
        </View>
        <View style={styles.gap16}>
          <TextField label="Most in stocks, in dollars" value={totalCap} onChange={setTotalCap} placeholder={`Osprey’s: ${capDollars(s.limitTotalUsd)}`} keyboardType="decimal-pad" maxLength={12} error={total.problem} />
        </View>
      </Sheet>

      <Sheet
        visible={sheet === 'on'}
        kind="confirm"
        title="Turn on real money?"
        onClose={close}
        footer={
          <SheetActions>
            <Button
              label="Turn on real money"
              variant="danger"
              haptic="warn"
              onPress={() => void turnOn()}
              loading={busy}
              disabledReason={typedIt ? null : `Type ${REAL_MONEY_CONFIRM} first.`}
            />
            <Button label="Keep it off" variant="secondary" onPress={close} />
          </SheetActions>
        }
      >
        <Text style={text.body}>{turnOnText(s)}</Text>
        <View style={styles.gap16}>
          <TextField label={`Type ${REAL_MONEY_CONFIRM}`} value={typed} onChange={setTyped} maxLength={20} autoComplete="off" />
        </View>
      </Sheet>
      <ConfirmSheet
        visible={sheet === 'off'}
        title="Turn off real money?"
        body={TURN_OFF_TEXT}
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
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  gapBelow: { marginBottom: 12 },
  // The switch under a rule, like Account's other switch rows.
  toggle: { marginTop: 12, paddingTop: 4, borderTopWidth: 1, borderTopColor: color.line },
});
