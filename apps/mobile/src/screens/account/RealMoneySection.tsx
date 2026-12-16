import type { RealMoneyStatus } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { AFTER_REAL_MONEY_CHANGE, useRun } from '../../api/hooks';
import { Sheet, SheetActions } from '../../components/Sheet';
import { Button, Card, ConfirmSheet, Led, Meta, RealMoneyBadge, Section, TextField, Toggle } from '../../components/ui';
import { capDollars, REAL_MONEY_ABOUT, REAL_MONEY_CONFIRM, TURN_OFF_TEXT, turnOnText, typedRealMoney, usedValue } from '../../lib/realMoney';
import { color, text } from '../../theme';
import { Readout } from '../trade/parts';

// Account's "Real money (stocks)" card, for the owner only: AccountScreen shows it when GET /stocks/real-money says
// available, and everyone else sees nothing of it. What it is, the server's caps (the app can't change them), how much
// is in stocks, and the switch. Turning it on asks for REAL MONEY typed in a sheet; turning it off says what stops.

export function RealMoneySection({ n, status: s }: { n: string; status: RealMoneyStatus }) {
  const { run, busy } = useRun();
  const [sheet, setSheet] = useState<'on' | 'off' | null>(null);
  const [typed, setTyped] = useState('');
  const used = usedValue(s);
  const typedIt = typedRealMoney(typed);

  const close = () => {
    setSheet(null);
    setTyped('');
  };
  const turnOn = async () => {
    if (!typedIt) return;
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
        <Text style={[text.fine, styles.gap8]}>
          The caps are set on the server. In stocks: what you hold plus buys waiting to fill, also ones placed in Alpaca’s own app. Sells are never capped, and your own limits and Pause everything still apply.
        </Text>
        <View style={styles.toggle}>
          <Toggle label="Real money for stocks" value={s.on} onChange={(on) => setSheet(on ? 'on' : 'off')} disabled={busy} />
        </View>
      </Card>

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
