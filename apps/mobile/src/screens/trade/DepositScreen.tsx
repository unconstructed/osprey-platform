import type { Bank, Transfer } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import * as api from '../../api/client';
import { useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { AmountField, Button, Card, Choice, Loaded, PlaceholderBadge, Section } from '../../components/ui';
import { checkAmount, formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { MAX_TRANSFER_USD, MIN_TRANSFER_USD, PRETEND_BANK_NOTE } from './bank';
import { CASH_CHANGES, TransferList, useBank } from './BankParts';

type Method = 'ach' | 'card';
const METHOD_LABEL: Record<Method, string> = { ach: 'Bank (ACH)', card: 'Card' };

/** Add pretend cash by pretend ACH (about 20 seconds) or a pretend card (instant). */
export function DepositScreen() {
  const q = useBank();
  return (
    <ScreenFrame title="Add cash">
      <Loaded q={q} label="Loading your pretend bank">
        {(bank) => <DepositForm bank={bank} />}
      </Loaded>
    </ScreenFrame>
  );
}

function DepositForm({ bank }: { bank: Bank }) {
  const nav = useNav();
  const { run, busy } = useRun();
  const [method, setMethod] = useState<Method>(bank.linked ? 'ach' : 'card');
  const [amount, setAmount] = useState('');
  const [done, setDone] = useState<Transfer | null>(null);
  const { usd } = checkAmount(amount, { min: MIN_TRANSFER_USD, max: MAX_TRANSFER_USD });
  const needsBank = method === 'ach' && !bank.linked;

  const send = async () => {
    if (usd === null) return;
    const r = await run(() => (method === 'ach' ? api.deposit(usd) : api.addCashByCard(usd)), { invalidates: CASH_CHANGES });
    if (r) {
      setDone(r.transfers[0] ?? null);
      setAmount('');
    }
  };

  return (
    <>
      <Section n="01" title="How" meta={<PlaceholderBadge label="Pretend" />}>
        <Card padded>
          <Choice options={['ach', 'card'] as const} value={method} onChange={setMethod} format={(m) => METHOD_LABEL[m]} />
          <Text style={[text.body, styles.gap8]}>
            {method === 'ach'
              ? bank.linked
                ? `From ${bank.linked.name} ••${bank.linked.last4}. Arrives in about 20 seconds (pretend ACH).`
                : 'Pretend ACH needs a linked pretend bank.'
              : 'A pretend card: the cash is there at once. No card details needed.'}
          </Text>
          {needsBank ? <Button label="Link a pretend bank" onPress={() => nav.push({ name: 'bank' })} style={styles.gap8} /> : null}
          <Text style={[text.fine, styles.gap8]}>{PRETEND_BANK_NOTE}</Text>
        </Card>
      </Section>

      <Section n="02" title="Amount">
        <Card padded>
          <AmountField
            label="Amount to add"
            value={amount}
            onChange={(t) => {
              setAmount(t);
              setDone(null);
            }}
            min={MIN_TRANSFER_USD}
            max={MAX_TRANSFER_USD}
            hint="From $1 to $25,000 at a time."
          />
          <Button
            label={usd !== null ? `Add ${formatUsd(usd)}` : 'Add cash'}
            variant="primary"
            onPress={() => void send()}
            loading={busy}
            disabled={usd === null}
            disabledReason={needsBank ? 'Link a pretend bank first, or pick Card.' : amount.trim() === '' ? 'Enter an amount.' : null}
            style={styles.gap16}
          />
          {done ? (
            <Text style={[text.body, styles.done]} accessibilityLiveRegion="polite">
              {done.status === 'completed'
                ? `Added ${formatUsd(done.usd)} with a pretend card. It's in your free cash now.`
                : `On its way: ${formatUsd(done.usd)} arrives in about 20 seconds. Pretend money only.`}
            </Text>
          ) : null}
        </Card>
      </Section>

      <Section n="03" title="Recent transfers">
        <TransferList transfers={bank.transfers} limit={3} />
        {bank.transfers.length > 3 ? <Button label="All transfers" variant="ghost" onPress={() => nav.push({ name: 'bank' })} style={styles.gap8} /> : null}
      </Section>
    </>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  done: { marginTop: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: color.line, color: color.ink },
});
