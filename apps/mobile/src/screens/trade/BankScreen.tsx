import type { Bank } from '@osprey/shared';
import { useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, Led, Loaded, Meta, PlaceholderBadge, Row, Section, TextField } from '../../components/ui';
import { formatWhen } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { last4Problem, PRETEND_BANK_NOTE } from './bank';
import { CASH_CHANGES, CashSkeleton, TransferList, useBank } from './BankParts';

/** The pretend bank: link or unlink it, add cash, cash out, and the transfers. Other tabs push it too. */
export function BankScreen() {
  const q = useBank();
  const { run, busy } = useRun();
  const [name, setName] = useState('Pretend Bank');
  const [last4, setLast4] = useState('');
  const nameProblem = name.trim().length === 0 ? 'Pick a name for your pretend bank.' : null;
  const digitsProblem = last4Problem(last4);
  const link = () => void run(() => api.linkBank({ name: name.trim(), last4 }), { invalidates: CASH_CHANGES, success: 'Pretend bank linked.' });
  // Not linked yet: Link is the screen's one action, pinned in the thumb zone (above the keyboard while typing).
  const pinned =
    q.data && !q.data.linked ? (
      <Button
        label="Link pretend bank"
        variant="primary"
        onPress={link}
        loading={busy}
        disabledReason={nameProblem ?? (digitsProblem ? 'Enter four made-up digits.' : null)}
      />
    ) : undefined;
  return (
    <ScreenFrame title="Pretend bank" pinned={pinned}>
      <Loaded q={q} skeleton={<CashSkeleton label="Loading your pretend bank" />}>
        {(bank) => (
          <BankBody
            bank={bank}
            form={<LinkForm name={name} last4={last4} onName={setName} onLast4={setLast4} digitsProblem={digitsProblem} />}
          />
        )}
      </Loaded>
    </ScreenFrame>
  );
}

function BankBody({ bank, form }: { bank: Bank; form: ReactNode }) {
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
          form
        )}
      </Section>

      <Section n="02" title="Transfers" meta={<Meta>{`${bank.transfers.length} shown`}</Meta>}>
        <TransferList transfers={bank.transfers} />
        <Text style={[text.fine, styles.gap8]}>Pretend ACH takes about 20 seconds. Cash outs leave your free cash at once.</Text>
      </Section>

      <ConfirmSheet
        visible={unlinking}
        title="Unlink your pretend bank?"
        body={linked ? `${linked.name} ••${linked.last4} goes from Osprey. Transfers already on their way still arrive, and you can link a bank again any time. Pretend money only.` : undefined}
        confirmLabel="Unlink bank"
        cancelLabel="Keep bank"
        danger
        busy={busy}
        onConfirm={() => void unlink()}
        onCancel={() => setUnlinking(false)}
      />
    </>
  );
}

function LinkForm({
  name,
  last4,
  onName,
  onLast4,
  digitsProblem,
}: {
  name: string;
  last4: string;
  onName: (t: string) => void;
  onLast4: (t: string) => void;
  digitsProblem: string | null;
}) {
  return (
    <Card padded>
      <Text style={text.heading}>Link a pretend bank</Text>
      <Text style={[text.body, styles.gap8]}>{`Pick any name and four made-up digits. ${PRETEND_BANK_NOTE}`}</Text>
      <View style={styles.gap16}>
        <TextField label="Bank name" value={name} onChange={onName} maxLength={40} placeholder="Pretend Bank" />
      </View>
      <View style={styles.gap16}>
        <TextField
          label="Last 4 digits (made up)"
          value={last4}
          onChange={(t) => onLast4(t.replace(/\D/g, '').slice(0, 4))}
          keyboardType="number-pad"
          maxLength={4}
          placeholder="1234"
          error={last4.length > 0 ? digitsProblem : null}
        />
      </View>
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
