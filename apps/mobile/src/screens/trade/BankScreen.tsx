import type { Bank } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, Led, Loaded, Meta, PlaceholderBadge, Row, Section, TextField } from '../../components/ui';
import { formatWhen } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { last4Problem, PRETEND_BANK_NOTE } from './bank';
import { CASH_CHANGES, TransferList, useBank } from './BankParts';

/** The pretend bank: link or unlink it, add cash, cash out, and the transfers. Other tabs push it too. */
export function BankScreen() {
  const q = useBank();
  return (
    <ScreenFrame title="Pretend bank">
      <Loaded q={q} label="Loading your pretend bank">
        {(bank) => <BankBody bank={bank} />}
      </Loaded>
    </ScreenFrame>
  );
}

function BankBody({ bank }: { bank: Bank }) {
  const nav = useNav();
  const { run, busy } = useRun();
  const [unlinking, setUnlinking] = useState(false);
  const linked = bank.linked;

  const unlink = async () => {
    const done = await run(() => api.unlinkBank(), { invalidates: CASH_CHANGES, success: 'Pretend bank unlinked.' });
    if (done) setUnlinking(false);
  };

  return (
    <>
      <Section n="01" title="Your bank" meta={<PlaceholderBadge label="Pretend" />}>
        {linked ? (
          <Card>
            <View style={styles.head}>
              <View style={styles.line}>
                <Led on tint={color.accent} />
                <Text style={text.label}>Linked</Text>
              </View>
              <Text style={[text.heading, styles.gap8]}>{`${linked.name} ••${linked.last4}`}</Text>
              <Text style={[text.fine, styles.gap4]}>{`Linked ${formatWhen(linked.linkedAt)}. ${PRETEND_BANK_NOTE}`}</Text>
            </View>
            <Row label="Add cash" detail="By pretend ACH or a pretend card" onPress={() => nav.push({ name: 'deposit' })} />
            <Row label="Cash out" detail="Back to this pretend bank" onPress={() => nav.push({ name: 'withdraw' })} />
            <View style={styles.head}>
              <Button label="Unlink this bank" variant="ghost" onPress={() => setUnlinking(true)} />
            </View>
          </Card>
        ) : (
          <LinkForm />
        )}
      </Section>

      <Section n="02" title="Transfers" meta={<Meta>{`${bank.transfers.length} shown`}</Meta>}>
        <TransferList transfers={bank.transfers} />
        <Text style={[text.fine, styles.gap8]}>Pretend ACH takes about 20 seconds. Cash outs leave your free cash at once.</Text>
      </Section>

      <ConfirmSheet
        visible={unlinking}
        title="Unlink your pretend bank?"
        body="You can link one again any time. Transfers already on their way still arrive. Pretend money only."
        confirmLabel="Unlink"
        danger
        busy={busy}
        onConfirm={() => void unlink()}
        onCancel={() => setUnlinking(false)}
      />
    </>
  );
}

function LinkForm() {
  const { run, busy } = useRun();
  const [name, setName] = useState('Pretend Bank');
  const [last4, setLast4] = useState('');
  const nameProblem = name.trim().length === 0 ? 'Pick a name for your pretend bank.' : null;
  const digitsProblem = last4Problem(last4);
  const link = () =>
    void run(() => api.linkBank({ name: name.trim(), last4 }), { invalidates: CASH_CHANGES, success: 'Pretend bank linked.' });
  return (
    <Card padded>
      <Text style={text.heading}>Link a pretend bank</Text>
      <Text style={[text.body, styles.gap8]}>{`Pick any name and four made-up digits. ${PRETEND_BANK_NOTE}`}</Text>
      <View style={styles.gap16}>
        <TextField label="Bank name" value={name} onChange={setName} maxLength={40} placeholder="Pretend Bank" />
      </View>
      <View style={styles.gap16}>
        <TextField
          label="Last 4 digits (made up)"
          value={last4}
          onChange={(t) => setLast4(t.replace(/\D/g, '').slice(0, 4))}
          keyboardType="number-pad"
          maxLength={4}
          placeholder="1234"
          error={last4.length > 0 ? digitsProblem : null}
        />
      </View>
      <Button
        label="Link pretend bank"
        variant="primary"
        onPress={link}
        loading={busy}
        disabledReason={nameProblem ?? (digitsProblem ? 'Enter four made-up digits.' : null)}
        style={styles.gap16}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  head: { padding: 16 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
