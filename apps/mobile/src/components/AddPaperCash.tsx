import { useState } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import * as api from '../api/client';
import { useRun } from '../api/hooks';
import { checkAmount, formatUsd } from '../lib/format';
import { useSession } from '../state/session';
import { Sheet } from './Sheet';
import { AmountField, Button, TextButton } from './ui';

/** The most added at once (the API's MAX_AMOUNT_USD). */
const MAX_USD = 10_000_000;

/** More paper cash, there at once. Only on the paper account: real money comes in from outside. */
export function AddPaperCash({ style }: { style?: StyleProp<ViewStyle> }) {
  const { paper } = useSession();
  const { run, busy } = useRun();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  if (!paper) return null;
  const { usd } = checkAmount(amount, { min: 1, max: MAX_USD });

  const add = async () => {
    if (usd === null) return;
    const done = await run(() => api.addPaperCash(usd), { invalidates: ['account', 'activity', 'history', 'transfers'], success: `${formatUsd(usd)} added to your free cash` });
    if (done) setOpen(false);
  };

  return (
    <>
      <TextButton label="Add cash" icon="plus" onPress={() => { setAmount(''); setOpen(true); }} style={[styles.button, style]} />
      <Sheet
        visible={open}
        onClose={() => setOpen(false)}
        kind="confirm"
        title="Add paper cash"
        footer={<Button label={usd === null ? 'Add' : `Add ${formatUsd(usd)}`} variant="primary" onPress={() => void add()} disabled={usd === null} loading={busy} />}
      >
        <AmountField label="Amount" value={amount} onChange={setAmount} min={1} max={MAX_USD} hint="It's there at once, and never counts as a gain." autoFocus />
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({ button: { alignSelf: 'flex-start' } });
