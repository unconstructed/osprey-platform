import type { Account, Bank } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useAccount, useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { AmountField, Button, Card, Empty, Loaded, PlaceholderBadge, Section } from '../../components/ui';
import { checkAmount, formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { MAX_TRANSFER_USD, MIN_TRANSFER_USD, PRETEND_BANK_NOTE } from './bank';
import { CASH_CHANGES, TransferList, useBank } from './BankParts';

/** Cash out to the pretend bank: at most the free cash (and $25,000 at a time). */
export function WithdrawScreen() {
  const bank = useBank();
  const account = useAccount();
  return (
    <ScreenFrame title="Cash out">
      <Loaded q={bank} label="Loading your pretend bank">
        {(b) => <Loaded q={account}>{(a) => <WithdrawForm bank={b} account={a} />}</Loaded>}
      </Loaded>
    </ScreenFrame>
  );
}

function WithdrawForm({ bank, account }: { bank: Bank; account: Account }) {
  const nav = useNav();
  const { run, busy } = useRun();
  const [amount, setAmount] = useState('');
  const [sent, setSent] = useState<number | null>(null);
  const cash = account.free.cash;
  const max = Math.min(cash, MAX_TRANSFER_USD);
  const { usd } = checkAmount(amount, { min: MIN_TRANSFER_USD, max });
  const linked = bank.linked;

  if (!linked) {
    return (
      <Section n="01" title="Cash out" meta={<PlaceholderBadge label="Pretend" />}>
        <Empty
          title="Link a pretend bank first"
          body={`Cash goes out to a pretend bank you link. ${PRETEND_BANK_NOTE}`}
          action={{ label: 'Link a pretend bank', onPress: () => nav.push({ name: 'bank' }) }}
        />
      </Section>
    );
  }

  const send = async () => {
    if (usd === null) return;
    const r = await run(() => api.withdraw(usd), { invalidates: CASH_CHANGES });
    if (r) {
      setSent(usd);
      setAmount('');
    }
  };

  return (
    <>
      <Section n="01" title="Cash out" meta={<PlaceholderBadge label="Pretend" />}>
        <Card padded>
          <Text style={text.label}>To</Text>
          <Text style={[text.heading, styles.gap4]}>{`${linked.name} ••${linked.last4}`}</Text>
          <Text style={[text.fine, styles.gap4]}>{PRETEND_BANK_NOTE}</Text>
          <View style={styles.gap16}>
            <AmountField
              label="Amount to cash out"
              value={amount}
              onChange={(t) => {
                setAmount(t);
                setSent(null);
              }}
              min={MIN_TRANSFER_USD}
              max={max}
              hint={`You have ${formatUsd(cash)} of free cash. Money in strategies stays there until you stop them.`}
            />
          </View>
          {cash >= MIN_TRANSFER_USD ? (
            <Button
              label={`Use ${cash > MAX_TRANSFER_USD ? 'the most at once' : 'all free cash'}: ${formatUsd(max)}`}
              variant="ghost"
              onPress={() => {
                setAmount((Math.floor(max * 100) / 100).toFixed(2));
                setSent(null);
              }}
              style={styles.gap8}
            />
          ) : null}
          <Button
            label={usd !== null ? `Cash out ${formatUsd(usd)}` : 'Cash out'}
            variant="primary"
            onPress={() => void send()}
            loading={busy}
            disabled={usd === null}
            disabledReason={cash < MIN_TRANSFER_USD ? 'You have no free cash to cash out.' : amount.trim() === '' ? 'Enter an amount.' : null}
            style={styles.gap16}
          />
          {sent !== null ? (
            <Text style={[text.body, styles.done]} accessibilityLiveRegion="polite">
              {`On its way: ${formatUsd(sent)} left your free cash and arrives at ${linked.name} in about 20 seconds. Pretend money only.`}
            </Text>
          ) : null}
        </Card>
      </Section>

      <Section n="02" title="Recent transfers">
        <TransferList transfers={bank.transfers} limit={3} />
        {bank.transfers.length > 3 ? <Button label="All transfers" variant="ghost" onPress={() => nav.push({ name: 'bank' })} style={styles.gap8} /> : null}
      </Section>
    </>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  done: { marginTop: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: color.line, color: color.ink },
});
