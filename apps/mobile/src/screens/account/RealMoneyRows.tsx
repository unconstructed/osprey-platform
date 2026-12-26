import type { RealMoneyStatus } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { AFTER_REAL_MONEY_CHANGE, useRun } from '../../api/hooks';
import { Sheet, SheetActions } from '../../components/Sheet';
import { Button, ConfirmSheet, Row, TextField, Toggle } from '../../components/ui';
import { confirmWithBiometrics } from '../../lib/biometric';
import {
  capDollars,
  capField,
  capsLine,
  capsNote,
  NO_ACCOUNT_TEXT,
  readCap,
  REAL_MONEY_CONFIRM,
  TURN_OFF_TEXT,
  turnOnText,
  typedRealMoney,
} from '../../lib/realMoney';
import { color, text } from '../../theme';

// Real money for stocks, for whoever may use it (GET /stocks/real-money says available; everyone else sees nothing of
// it): the switch and your caps (lower your own, at most the server's), on the Stocks page; on a connected broker's page
// the same caps, and a switch that also moves your stocks there (LinkedAccountScreen). Turning it on asks for REAL MONEY
// typed in a sheet, then Face ID or a fingerprint where the phone has one; turning it off says what stops.

/** The switch and the caps, two rows. */
export function RealMoneyRows({ status: s, first = false }: { status: RealMoneyStatus; first?: boolean }) {
  const { run, busy } = useRun();
  const [sheet, setSheet] = useState<'on' | 'off' | null>(null);
  const close = () => setSheet(null);
  const turnOff = async () => {
    const r = await run(() => api.setRealMoney({ on: false }), { invalidates: AFTER_REAL_MONEY_CHANGE, success: 'Real money is off. Nothing was sold.' });
    if (r) close();
  };
  return (
    <>
      {!s.account && !s.on ? (
        <Row first={first} label="Real money for stocks" detail={NO_ACCOUNT_TEXT} />
      ) : (
        <View style={[styles.toggle, !first && styles.rule]}>
          <Toggle
            label="Real money for stocks"
            hint={s.on ? 'On: your stock orders use real dollars' : 'Off: no stocks trade'}
            value={s.on}
            onChange={(on) => setSheet(on ? 'on' : 'off')}
            disabled={busy}
          />
        </View>
      )}
      <RealMoneyCaps status={s} />
      <RealMoneyOnSheet visible={sheet === 'on'} title="Turn on real money?" body={turnOnText(s)} onClose={close} />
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
    </>
  );
}

/** The sheet that turns real money on for stocks: REAL MONEY typed, then Face ID. `before`: what to do first (choose the
 * account, say); if it fails, real money stays off. */
export function RealMoneyOnSheet({ visible, title, body, before, onClose }: { visible: boolean; title: string; body: string; before?: () => Promise<unknown>; onClose: () => void }) {
  const { run, busy } = useRun();
  const [typed, setTyped] = useState('');
  const typedIt = typedRealMoney(typed);
  const close = () => {
    onClose();
    setTyped('');
  };
  const turnOn = async () => {
    if (!typedIt) return;
    if (!(await confirmWithBiometrics('Turn on real money for stocks'))) return;
    await run(
      async () => {
        await before?.();
        return api.setRealMoney({ on: true, confirm: REAL_MONEY_CONFIRM });
      },
      { invalidates: ['brokerLinks', ...AFTER_REAL_MONEY_CHANGE], success: 'Real money is on for stocks.' },
    );
    close(); // also when it failed: the message saying why waits until the sheet is gone
  };
  return (
    <Sheet
      visible={visible}
      kind="confirm"
      title={title}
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
      <Text style={text.body}>{body}</Text>
      <View style={styles.gap16}>
        <TextField label={`Type ${REAL_MONEY_CONFIRM}`} value={typed} onChange={setTyped} maxLength={20} autoComplete="off" />
      </View>
    </Sheet>
  );
}

/** "Your caps", and the sheet that lowers them. */
export function RealMoneyCaps({ status: s, first = false, label = 'Your caps' }: { status: RealMoneyStatus; first?: boolean; label?: string }) {
  const { run, busy } = useRun();
  const [shown, setShown] = useState(false);
  const [tradeCap, setTradeCap] = useState('');
  const [totalCap, setTotalCap] = useState('');
  const trade = readCap(tradeCap, s.limitTradeUsd, 'a trade');
  const total = readCap(totalCap, s.limitTotalUsd, 'in stocks');
  const open = () => {
    setTradeCap(capField(s.maxTradeUsd, s.limitTradeUsd));
    setTotalCap(capField(s.maxTotalUsd, s.limitTotalUsd));
    setShown(true);
  };
  const save = async (body: { maxTradeUsd: number | null; maxTotalUsd: number | null }) => {
    const r = await run(() => api.setRealMoneyCaps(body), { invalidates: ['realMoney', 'activity'], success: 'Your caps are saved.' });
    if (r) setShown(false);
  };
  return (
    <>
      <Row first={first} label={label} detail={capsLine(s)} onPress={open} />
      <Sheet
        visible={shown}
        kind="confirm"
        title="Your real-money caps"
        onClose={() => setShown(false)}
        footer={
          <SheetActions>
            <Button
              label="Save caps"
              variant="primary"
              onPress={() => void save({ maxTradeUsd: trade.usd, maxTotalUsd: total.usd })}
              loading={busy}
              disabledReason={trade.problem ?? total.problem}
            />
            <Button label="Use Osprey’s caps" variant="secondary" onPress={() => void save({ maxTradeUsd: null, maxTotalUsd: null })} />
          </SheetActions>
        }
      >
        <Text style={text.body}>Set your own, lower caps. Leave one empty to use Osprey’s.</Text>
        <View style={styles.gap16}>
          <TextField label="Most a trade, in dollars" value={tradeCap} onChange={setTradeCap} placeholder={`Osprey’s: ${capDollars(s.limitTradeUsd)}`} keyboardType="decimal-pad" maxLength={12} error={trade.problem} />
        </View>
        <View style={styles.gap16}>
          <TextField label="Most in stocks, in dollars" value={totalCap} onChange={setTotalCap} placeholder={`Osprey’s: ${capDollars(s.limitTotalUsd)}`} keyboardType="decimal-pad" maxLength={12} error={total.problem} />
        </View>
        <Text style={[text.fine, styles.gap16]}>{capsNote(s)}</Text>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  gap16: { marginTop: 16 },
  // A switch row in a list card: the rows' inset and the rule above.
  toggle: { paddingHorizontal: 16, paddingVertical: 4 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
});
