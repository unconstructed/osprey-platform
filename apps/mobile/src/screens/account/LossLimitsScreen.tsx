import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { invalidateAll, useApi, useRun } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { SidePicker } from '../../components/AppBar';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Details, Led, Meta, Section } from '../../components/ui';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { SavedBar, useSavedFlash } from '../../components/SavedBar';
import { LEVEL_NAMES, levelFit } from '../strategies/logic';
import { Lines, NumberSetting } from '../strategies/parts';
import { ACCOUNT_LOSS_RANGE, lossLimitPicks, lossLimitsPatch, lossLimitsProblem, lossLimitsSummary, pauseText, readLossLimit, suggestionLevel, SUGGESTED_LOSS_LIMITS } from './logic';

// Daily, weekly and monthly loss limits (PUT /me/limits): typed, with our suggestion as quick picks, for the riskiest
// strategy you run (Steady when none). When one is hit, everything automatic pauses until you resume. Few words on the
// page; the rest folds away (owner, 2026-12-24: "still too wordy").

export function LossLimitsScreen() {
  // Each crypto book has its own: the other's start the form again.
  return <LossLimitsForm key={useSession().cryptoBook} />;
}

function LossLimitsForm() {
  const { me } = useSession();
  const { run, busy } = useRun();
  const limits = me.limits;
  const [daily, setDaily] = useState(limits.dailyLossLimitPct === null ? '' : String(limits.dailyLossLimitPct));
  const [weekly, setWeekly] = useState(limits.weeklyLossLimitPct === null ? '' : String(limits.weeklyLossLimitPct));
  const [monthly, setMonthly] = useState(limits.monthlyLossLimitPct === null ? '' : String(limits.monthlyLossLimitPct));
  const form = { daily: readLossLimit(daily), weekly: readLossLimit(weekly), monthly: readLossLimit(monthly) };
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
  const why = subs.data?.length ? `the riskiest level you run (${LEVEL_NAMES[level]})` : `the ${LEVEL_NAMES[level]} level`;
  const problem = lossLimitsProblem(form) ?? (patch ? null : 'Nothing changed yet.');
  const byLossLimit = me.pause.paused && !!me.pause.reason?.endsWith('_loss_limit');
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
      <SidePicker cryptoOnly />
      <Section n="01" title="Loss limits" hint={<Hint id="lossLimits" />} meta={<Meta>{lossLimitsSummary(limits)}</Meta>}>
        <Card padded>
          <Text style={text.body}>Pause automatic trading if your account falls this much.</Text>
          {(
            [
              ['Daily', daily, setDaily, suggested.daily],
              ['Weekly', weekly, setWeekly, suggested.weekly],
              ['Monthly', monthly, setMonthly, suggested.monthly],
            ] as const
          ).map(([label, value, onChange, pick]) => (
            <View key={label} style={styles.gap16}>
              <NumberSetting
                label={label}
                unit="%"
                options={lossLimitPicks(pick)}
                recommended={pick}
                range={ACCOUNT_LOSS_RANGE}
                value={value}
                onChange={onChange}
                offLabel="Off"
              />
            </View>
          ))}
        </Card>
      </Section>

      <Section n="02" title="When one is hit">
        <Card padded>
          <Text style={text.body}>Trading pauses. Nothing is sold. You turn it back on.</Text>
          <Details label="More" style={styles.gap8}>
            <Lines
              items={[
                'Strategies, rules and recurring buys stop.',
                'You keep your coins, and they still move with prices.',
                'Your inbox tells you.',
                'Adding or taking out cash doesn’t count as a loss.',
                'A day starts at midnight UTC, a week on Monday, a month on the 1st.',
                `Our picks are for ${why}.`,
              ]}
            />
          </Details>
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
