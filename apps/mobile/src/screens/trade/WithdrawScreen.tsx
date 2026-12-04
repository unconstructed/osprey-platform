import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useAccount, useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { AmountField, Button, Card, ConfirmSheet, Empty, Loaded, PlaceholderBadge, Section } from '../../components/ui';
import { checkAmount, formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { text } from '../../theme';
import { MAX_TRANSFER_USD, MIN_TRANSFER_USD, PRETEND_BANK_NOTE } from './bank';
import { CASH_CHANGES, CashReceipt, TransferList, useBank } from './BankParts';

/** Cash out to the pretend bank: at most the free cash. Cash out is pinned, and asks once with the facts. */
export function WithdrawScreen() {
  const bank = useBank();
  const account = useAccount();
  const nav = useNav();
  const { run, busy } = useRun();
  const [amount, setAmount] = useState('');
  const [asking, setAsking] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const linked = bank.data?.linked;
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
    setAsking(false);
    if (r) {
      setSent(usd);
      setAmount('');
    }
  };

  const ready = bank.data && account.data && linked;
  const pinned = !ready ? undefined : sent !== null ? (
    <Button label="Done" variant="secondary" onPress={nav.back} />
  ) : (
    <Button
      label={usd !== null ? `Cash out ${formatUsd(usd)}` : 'Cash out'}
      variant="primary"
      onPress={() => setAsking(true)}
      disabled={usd === null}
      disabledReason={cash < MIN_TRANSFER_USD ? 'You have no free cash to cash out.' : amount.trim() === '' ? 'Enter an amount of at least $1.' : null}
    />
  );

  return (
    <ScreenFrame title="Cash out" pinned={pinned}>
      <Loaded q={bank} label="Loading your pretend bank">
        {(b) => (
          <Loaded q={account} label="Loading your free cash">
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
                        {sent !== null ? (
                          <CashReceipt
                            title={`${formatUsd(sent)} on its way`}
                            body={`It left your free cash and arrives at ${b.linked.name} in about 20 seconds. Pretend money only.`}
                          />
                        ) : (
                          <>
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
                          </>
                        )}
                      </View>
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

      <ConfirmSheet
        visible={asking && usd !== null && !!linked}
        title={usd !== null ? `Cash out ${formatUsd(usd)}?` : 'Cash out?'}
        body={
          usd !== null && linked
            ? `It leaves your free cash now and arrives at ${linked.name} ••${linked.last4} in about 20 seconds. Free cash after: ${formatUsd(Math.max(0, cash - usd))}. Pretend money only.`
            : undefined
        }
        confirmLabel="Cash out"
        cancelLabel="Keep cash"
        busy={busy}
        onConfirm={() => void send()}
        onCancel={() => setAsking(false)}
      />
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
});
