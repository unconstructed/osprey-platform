import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useAccount, useRun } from '../../api/hooks';
import { SidePicker } from '../../components/AppBar';
import { Hint } from '../../components/Hint';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Choice, Meta, OptionalAmountField, Section } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { useSession } from '../../state/session';
import { text } from '../../theme';
import { SavedBar, useSavedFlash } from '../../components/SavedBar';
import { formatCap, LIMIT_MAX_USD, LIMIT_MIN_USD, limitsPatch, limitsSummary, optionalAmount, SLIPPAGE_OPTIONS, withCurrent } from './logic';

// The most per trade, the most per day and slippage (PUT /me/limits). The trade and day limits are optional: none
// by default (owner decision). The API checks them; its message shows as is.

const asText = (usd: number | null) => (usd === null ? '' : Number.isInteger(usd) ? String(usd) : usd.toFixed(2));
const BOUNDS = { min: LIMIT_MIN_USD, max: LIMIT_MAX_USD };

export function LimitsScreen() {
  const { side, cryptoBook } = useSession();
  // Each side has its own limits: the other's start the form again.
  return <LimitsForm key={`${side}-${cryptoBook}`} />;
}

function LimitsForm() {
  const { me, side } = useSession();
  const { run, busy } = useRun();
  const account = useAccount();
  const limits = me.limits;
  const [tradeOn, setTradeOn] = useState(limits.maxPerTradeUsd !== null);
  const [dayOn, setDayOn] = useState(limits.maxPerDayUsd !== null);
  const [perTrade, setPerTrade] = useState(() => asText(limits.maxPerTradeUsd));
  const [perDay, setPerDay] = useState(() => asText(limits.maxPerDayUsd));
  const [slippage, setSlippage] = useState(limits.slippagePct);
  const [saved, flash] = useSavedFlash();

  const form = { maxPerTradeUsd: optionalAmount(tradeOn, perTrade), maxPerDayUsd: optionalAmount(dayOn, perDay), slippagePct: slippage };
  const patch = limitsPatch(limits, form);
  const reason =
    form.maxPerTradeUsd === undefined || form.maxPerDayUsd === undefined
      ? 'Enter an amount, or pick No limit.'
      : patch === null
        ? 'Nothing changed yet.'
        : null;

  async function save() {
    if (!patch) return;
    const done = await run(() => api.setLimits(patch), { invalidates: ['me', 'permission', 'activity'] });
    if (done) flash();
  }

  return (
    <ScreenFrame
      title="Limits"
      pinned={
        saved ? (
          <SavedBar label="Limits saved" />
        ) : (
          <Button label="Save limits" variant="primary" onPress={() => void save()} loading={busy} disabledReason={reason} />
        )
      }
    >
      <SidePicker />
      <Section n="01" title="Limits" hint={<Hint id="limits" />} meta={<Meta>Every trade</Meta>}>
        <Card padded>
          <Text style={text.body}>
            You can trade any amount: there is no limit unless you set one. Once set, Osprey checks every trade against it, by hand or
            automatic. A trade over a limit is refused, and Activity says why.
          </Text>
          <View style={styles.gap16}>
            <OptionalAmountField
              label="Most per trade"
              on={tradeOn}
              onToggle={setTradeOn}
              value={perTrade}
              onChange={setPerTrade}
              offLabel="No limit"
              onLabel="Set a limit"
              {...BOUNDS}
              hint="Any one trade."
            />
          </View>
          <View style={styles.gap16}>
            <OptionalAmountField
              label="Most per day"
              on={dayOn}
              onToggle={setDayOn}
              value={perDay}
              onChange={setPerDay}
              offLabel="No limit"
              onLabel="Set a limit"
              {...BOUNDS}
              hint="All your trades in one day (UTC) together."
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
        </Card>
      </Section>

      <Section n="02" title="Now">
        <Card padded>
          <Text style={text.name}>{limitsSummary(limits)}</Text>
          {side === 'crypto' && account.data ? (
            <Text style={[text.body, styles.gap8]}>
              {limits.maxPerDayUsd !== null
                ? `Traded today: ${formatUsd(account.data.tradedTodayUsd)} of your ${formatCap(limits.maxPerDayUsd)} a day (every trade counts, by hand too; the day is UTC).`
                : `Traded today: ${formatUsd(account.data.tradedTodayUsd)} (the day is UTC).`}
            </Text>
          ) : null}
          <Text style={[text.fine, styles.gap8]}>The auto-trading permission can have its own caps, set when you grant it.</Text>
        </Card>
      </Section>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
});
