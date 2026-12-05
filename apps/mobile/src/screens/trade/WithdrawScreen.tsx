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
import { CASH_CHANGES, CashReceipt, CashSkeleton, TransferList, useBank } from './BankParts';

/** Cash out to the pretend bank: at most the free cash. Cash out is pinned in the thumb zone and sends at once. */
export function WithdrawScreen() {
  const bank = useBank();
  const account = useAccount();
  const nav = useNav();
  const { run, busy } = useRun();
  const [amount, setAmount] = useState('');
  const [sent, setSent] = useState<number | null>(null);
  const cash = account.data?.free.cash ?? 0;
  const max = Math.min(cash, MAX_TRANSFER_USD);
  const { usd } = checkAmount(amount, { min: MIN_TRANSFER_USD, max });

  const type = (t: string) => {
    setAmount(t);
    setSent(null);
  };
  const send = async () => {
    if (usd === null) return;
    const r = await run(() => api.withdraw(usd), { invalidates: CASH_CHANGES });
    if (r) {
      setSent(usd);
      setAmount('');
    }
  };

  const ready = bank.data?.linked && account.data;
  const pinned = !ready ? undefined : (
    <Button
      label={usd !== null ? `Cash out ${formatUsd(usd)}` : 'Cash out'}
      variant="primary"
      onPress={() => void send()}
      loading={busy}
      disabled={usd === null}
      disabledReason={cash < MIN_TRANSFER_USD ? 'You have no free cash to cash out.' : amount.trim() === '' && sent === null ? 'Enter an amount of at least $1.' : null}
    />
  );

  // Both waits draw the same skeleton, so it reads as one.
  const skeleton = <CashSkeleton label="Loading your pretend bank and free cash" />;

  return (
    <ScreenFrame title="Cash out" pinned={pinned}>
      <Loaded q={bank} skeleton={skeleton}>
        {(b) => (
          <Loaded q={account} skeleton={skeleton}>
            {() =>
              !b.linked ? (
                <Section n="01" title="Cash out" meta={<PlaceholderBadge label="Pretend" />}>
                  <Empty
                    title="Link a pretend bank first"
                    body={`Cash goes out to a pretend bank you link. ${PRETEND_BANK_NOTE}`}
                    action={{ label: 'Link a pretend bank', onPress: () => nav.push({ name: 'bank' }), variant: 'primary' }}
                  />
                </Section>
              ) : (
                <>
                  <Section n="01" title="Cash out" meta={<PlaceholderBadge label="Pretend" />}>
                    <Card padded>
                      <Text style={text.label}>To</Text>
                      <Text style={[text.heading, styles.gap4]}>{`${b.linked.name} ••${b.linked.last4}`}</Text>
                      <Text style={[text.fine, styles.gap4]}>{PRETEND_BANK_NOTE}</Text>
                      <View style={styles.gap16}>
                        <AmountField
                          label="Amount to cash out"
                          value={amount}
                          onChange={type}
                          min={MIN_TRANSFER_USD}
                          max={max}
                          hint={`You have ${formatUsd(cash)} of free cash. Money in strategies stays there until you stop them.`}
                        />
                        {cash >= MIN_TRANSFER_USD ? (
                          <Button
                            label={`Use ${cash > MAX_TRANSFER_USD ? 'the most at once' : 'all free cash'}: ${formatUsd(max)}`}
                            variant="ghost"
                            haptic="select"
                            onPress={() => type((Math.floor(max * 100) / 100).toFixed(2))}
                            style={styles.gap8}
                          />
                        ) : null}
                      </View>
                      {sent !== null ? (
                        <View style={styles.receipt}>
                          <CashReceipt
                            title={`${formatUsd(sent)} on its way`}
                            body={`It left your free cash and arrives at ${b.linked.name} in about 20 seconds. Pretend money only.`}
                          />
                        </View>
                      ) : null}
                    </Card>
                  </Section>

                  <Section n="02" title="Recent transfers">
                    <TransferList transfers={b.transfers} limit={3} />
                    {b.transfers.length > 3 ? <Button label="All transfers" variant="ghost" onPress={() => nav.push({ name: 'bank' })} style={styles.gap8} /> : null}
                  </Section>
                </>
              )
            }
          </Loaded>
        )}
      </Loaded>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  receipt: { marginTop: 16, paddingTop: 16, borderTopWidth: 1, borderTopColor: color.line },
});
