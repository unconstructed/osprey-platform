import type { Transfer } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { AmountField, Button, Card, Choice, Loaded, PlaceholderBadge, Section } from '../../components/ui';
import { checkAmount, formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { MAX_TRANSFER_USD, MIN_TRANSFER_USD, PRETEND_BANK_NOTE } from './bank';
import { CASH_CHANGES, CashReceipt, CashSkeleton, TransferList, useBank } from './BankParts';
import { Chip } from './parts';

type Method = 'ach' | 'card';
const METHOD_LABEL: Record<Method, string> = { ach: 'Bank (ACH)', card: 'Card' };
const PRESETS = [100, 500, 1000];

/** Add pretend cash by pretend ACH (about 20 seconds) or a pretend card (instant). Add is pinned in the thumb zone. */
export function DepositScreen() {
  const q = useBank();
  const nav = useNav();
  const { run, busy } = useRun();
  const bank = q.data;
  // Set once, when the bank first loads: ACH if a bank is linked, else the card. Linking a bank later doesn't switch it.
  const [chosen, setMethod] = useState<Method | null>(null);
  if (bank && chosen === null) setMethod(bank.linked ? 'ach' : 'card');
  const method: Method = chosen ?? 'card';
  const [amount, setAmount] = useState('');
  const [done, setDone] = useState<Transfer | null>(null);
  const { usd } = checkAmount(amount, { min: MIN_TRANSFER_USD, max: MAX_TRANSFER_USD });
  const needsBank = method === 'ach' && !bank?.linked;

  const type = (t: string) => {
    setAmount(t);
    setDone(null);
  };
  const send = async () => {
    if (usd === null) return;
    const r = await run(() => (method === 'ach' ? api.deposit(usd) : api.addCashByCard(usd)), { invalidates: CASH_CHANGES });
    if (r) {
      setDone(r.transfers[0] ?? null);
      setAmount('');
    }
  };

  const pinned = !bank ? undefined : (
    <Button
      label={usd !== null ? `Add ${formatUsd(usd)}` : 'Add cash'}
      variant="primary"
      onPress={() => void send()}
      loading={busy}
      disabled={usd === null}
      disabledReason={needsBank ? 'Link a pretend bank first, or pick Card.' : amount.trim() === '' && !done ? 'Enter an amount of at least $1.' : null}
    />
  );

  return (
    <ScreenFrame title="Add cash" pinned={pinned}>
      <Loaded q={q} skeleton={<CashSkeleton label="Loading your pretend bank" />}>
        {(b) => (
          <>
            <Section n="01" title="How" meta={<PlaceholderBadge label="Pretend" />}>
              <Card padded>
                <Choice options={['ach', 'card'] as const} value={method} onChange={setMethod} format={(m) => METHOD_LABEL[m]} />
                <Text style={[text.body, styles.gap8]}>
                  {method === 'ach'
                    ? b.linked
                      ? `From ${b.linked.name} ••${b.linked.last4}. Arrives in about 20 seconds (pretend ACH).`
                      : 'Pretend ACH needs a linked pretend bank.'
                    : 'A pretend card: the cash is there at once. No card details needed.'}
                </Text>
                {needsBank ? <Button label="Link a pretend bank" onPress={() => nav.push({ name: 'bank' })} style={styles.gap8} /> : null}
                <Text style={[text.fine, styles.gap8]}>{PRETEND_BANK_NOTE}</Text>
              </Card>
            </Section>

            <Section n="02" title="Amount">
              <Card padded>
                <AmountField label="Amount to add" value={amount} onChange={type} min={MIN_TRANSFER_USD} max={MAX_TRANSFER_USD} hint="At least $1." />
                <View style={styles.chips}>
                  {PRESETS.map((p) => (
                    <Chip key={p} label={formatUsd(p, 0)} on={amount === String(p)} onPress={() => type(String(p))} />
                  ))}
                </View>
                {done ? (
                  <View style={styles.receipt}>
                    <CashReceipt
                      title={done.status === 'completed' ? `Added ${formatUsd(done.usd)}` : `${formatUsd(done.usd)} on its way`}
                      body={
                        done.status === 'completed'
                          ? "Added with a pretend card. It's in your free cash now."
                          : 'Pretend ACH: it arrives in your free cash in about 20 seconds. Pretend money only.'
                      }
                    />
                  </View>
                ) : null}
              </Card>
            </Section>

            <Section n="03" title="Recent transfers">
              <TransferList transfers={b.transfers} limit={3} />
              {b.transfers.length > 3 ? <Button label="All transfers" variant="ghost" onPress={() => nav.push({ name: 'bank' })} style={styles.gap8} /> : null}
            </Section>
          </>
        )}
      </Loaded>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  chips: { flexDirection: 'row', gap: 8, marginTop: 8 },
  receipt: { marginTop: 16, paddingTop: 16, borderTopWidth: 1, borderTopColor: color.line },
});
