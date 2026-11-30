import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useAccount, useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { AmountField, Button, Card, Choice, Meta, Section } from '../../components/ui';
import { checkAmount, formatUsd } from '../../lib/format';
import { useSession } from '../../state/session';
import { text } from '../../theme';
import { formatCap, LIMIT_MAX_USD, LIMIT_MIN_USD, limitsPatch, limitsSummary, SLIPPAGE_OPTIONS, withCurrent } from './logic';

// The most per trade, the most per day and slippage (PUT /me/limits). The API checks them; its message shows as is.

const asText = (usd: number) => (Number.isInteger(usd) ? String(usd) : usd.toFixed(2));
const BOUNDS = { min: LIMIT_MIN_USD, max: LIMIT_MAX_USD };

export function LimitsScreen() {
  const { me } = useSession();
  const { run, busy } = useRun();
  const account = useAccount();
  const limits = me.limits;
  const [perTrade, setPerTrade] = useState(() => asText(limits.maxPerTradeUsd));
  const [perDay, setPerDay] = useState(() => asText(limits.maxPerDayUsd));
  const [slippage, setSlippage] = useState(limits.slippagePct);

  const form = { maxPerTradeUsd: checkAmount(perTrade, BOUNDS).usd, maxPerDayUsd: checkAmount(perDay, BOUNDS).usd, slippagePct: slippage };
  const patch = limitsPatch(limits, form);
  const reason =
    form.maxPerTradeUsd === null || form.maxPerDayUsd === null
      ? 'Enter both amounts first.'
      : patch === null
        ? 'Nothing changed yet.'
        : null;

  async function save() {
    if (patch) await run(() => api.setLimits(patch), { invalidates: ['me', 'permission', 'activity'], success: 'Limits saved.' });
  }

  return (
    <ScreenFrame title="Limits">
      <Section n="01" title="Limits" meta={<Meta>Every trade</Meta>}>
        <Card padded>
          <Text style={text.body}>
            Osprey checks every trade against these, by hand or automatic. A trade over a limit is refused, and Activity says why.
          </Text>
          <View style={styles.gap16}>
            <AmountField
              label="Most per trade"
              value={perTrade}
              onChange={(t) => setPerTrade(t)}
              {...BOUNDS}
              hint={`Any one trade. Default ${formatCap(2500)}.`}
            />
          </View>
          <View style={styles.gap16}>
            <AmountField
              label="Most per day"
              value={perDay}
              onChange={(t) => setPerDay(t)}
              {...BOUNDS}
              hint={`All your trades in one day (UTC) together. Default ${formatCap(10000)}.`}
            />
          </View>
          <View style={styles.gap16}>
            <Choice
              label="Slippage"
              options={withCurrent(SLIPPAGE_OPTIONS, limits.slippagePct)}
              value={slippage}
              onChange={setSlippage}
              unit="%"
            />
            <Text style={[text.fine, styles.gap4]}>
              For a strategy&apos;s suggestion: how far the price may move from the price when it was made before the trade is dropped.
              Default 2%.
            </Text>
          </View>
          <Button
            label="Save limits"
            variant="primary"
            onPress={() => void save()}
            loading={busy}
            disabledReason={reason}
            style={styles.gap24}
          />
        </Card>
      </Section>

      <Section n="02" title="Now">
        <Card padded>
          <Text style={text.name}>{limitsSummary(limits)}</Text>
          {account.data ? (
            <Text style={[text.body, styles.gap8]}>
              {`Traded today: ${formatUsd(account.data.tradedTodayUsd)} of your ${formatCap(limits.maxPerDayUsd)} a day (every trade counts, by hand too; the day is UTC).`}
            </Text>
          ) : null}
          <Text style={[text.fine, styles.gap8]}>The auto-trading permission has its own caps, set when you grant it.</Text>
        </Card>
      </Section>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  gap24: { marginTop: 24 },
});
