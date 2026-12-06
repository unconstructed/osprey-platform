import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { invalidateAll, useApi, useRun } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Led, Meta, Section } from '../../components/ui';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { SavedBar, useSavedFlash } from '../../components/SavedBar';
import { LEVEL_NAMES, levelFit } from '../strategies/logic';
import { NumberSetting } from '../strategies/parts';
import { ACCOUNT_LOSS_RANGE, lossLimitPicks, lossLimitsPatch, lossLimitsSummary, pauseText, readLossLimit, suggestionLevel, SUGGESTED_LOSS_LIMITS } from './logic';

// Daily and weekly loss limits (PUT /me/limits): typed, with our suggestion as quick picks, for the riskiest strategy
// you run (Steady when none). When one is hit, everything automatic pauses until you resume.

export function LossLimitsScreen() {
  const { me } = useSession();
  const { run, busy } = useRun();
  const limits = me.limits;
  const [daily, setDaily] = useState(limits.dailyLossLimitPct === null ? '' : String(limits.dailyLossLimitPct));
  const [weekly, setWeekly] = useState(limits.weeklyLossLimitPct === null ? '' : String(limits.weeklyLossLimitPct));
  const form = { daily: readLossLimit(daily), weekly: readLossLimit(weekly) };
  const patch = lossLimitsPatch(limits, form);
  const subs = useApi('subscriptions', api.getSubscriptions);
  const strategies = useApi('strategies', api.getStrategies);
  const riskLevels = useApi('riskLevels', api.getRiskLevels);
  const running = (subs.data ?? []).map((sub) => {
    const s = strategies.data?.find((x) => x.slug === sub.strategy);
    return s ? levelFit(s, sub.settings, riskLevels.data).level : null;
  });
  const level = suggestionLevel(running);
  const suggested = SUGGESTED_LOSS_LIMITS[level];
  const why = subs.data?.length ? `the numbers for ${LEVEL_NAMES[level]}, the riskiest level you run` : `${LEVEL_NAMES[level]}'s numbers, as you run no strategy yet`;
  const problem =
    form.daily === undefined || form.weekly === undefined
      ? `Type a number from ${ACCOUNT_LOSS_RANGE.min}% to ${ACCOUNT_LOSS_RANGE.max}%, or leave it empty for off.`
      : form.daily !== null && form.weekly !== null && form.weekly < form.daily
        ? "The weekly limit can't be smaller than the daily one: a day's fall counts toward the week."
        : patch
          ? null
          : 'Nothing changed yet.';
  const byLossLimit = me.pause.paused && me.pause.reason !== 'user';
  const [saved, flash] = useSavedFlash();

  async function save() {
    if (!patch) return;
    const done = await run(() => api.setLimits(patch), { invalidates: ['me', 'activity'] });
    if (done) flash();
  }
  async function resume() {
    await run(api.resumeTrading, { success: 'Trading is back on.' });
    void invalidateAll();
  }

  return (
    <ScreenFrame
      title="Loss limits"
      pinned={
        saved ? (
          <SavedBar label="Loss limits saved" />
        ) : (
          <Button
            label="Save loss limits"
            variant="primary"
            onPress={() => void save()}
            loading={busy}
            disabledReason={problem}
          />
        )
      }
    >
      <Section n="01" title="Loss limits" hint={<Hint id="lossLimits" />} meta={<Meta>{lossLimitsSummary(limits)}</Meta>}>
        <Card padded>
          <Text style={text.body}>
            {`Type how far your account may fall before Osprey stops all automatic trading, or tap one of our picks. Empty means no limit. We suggest ${suggested.daily}% a day and ${suggested.weekly}% a week: ${why}.`}
          </Text>
          <View style={styles.gap16}>
            <NumberSetting
              label="Daily loss limit"
              unit="%"
              options={lossLimitPicks(suggested.daily)}
              recommended={suggested.daily}
              range={ACCOUNT_LOSS_RANGE}
              value={daily}
              onChange={setDaily}
              offLabel="Off"
              help="Counted from your account's value at the start of the day (UTC)."
            />
          </View>
          <View style={styles.gap16}>
            <NumberSetting
              label="Weekly loss limit"
              unit="%"
              options={lossLimitPicks(suggested.weekly)}
              recommended={suggested.weekly}
              range={ACCOUNT_LOSS_RANGE}
              value={weekly}
              onChange={setWeekly}
              offLabel="Off"
              help="Counted from its value at the start of the week (Monday, UTC)."
            />
          </View>
        </Card>
      </Section>

      <Section n="02" title="When one is hit">
        <Card padded>
          <Text style={text.body}>
            Osprey pauses everything automatic: strategies, rules and recurring buys. It doesn&apos;t sell anything: you still hold your coins, and they keep rising and falling with prices. You get
            an inbox message, and trading stays paused until you resume it yourself, here or in Account. Cash you add or take out
            doesn&apos;t count as a loss.
          </Text>
        </Card>
      </Section>

      {byLossLimit ? (
        <Section n="03" title="Paused" meta={<Meta led={<Led on tint={color.loss} />}>Paused</Meta>}>
          <Card padded>
            <Text style={text.heading}>{pauseText(me.pause).title}</Text>
            <Text style={[text.body, styles.gap8]}>{pauseText(me.pause).detail}</Text>
            <Button
              label="Resume trading"
              variant="ink"
              icon="play"
              onPress={() => void resume()}
              loading={busy}
              style={styles.gap16}
            />
          </Card>
        </Section>
      ) : null}
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
});
