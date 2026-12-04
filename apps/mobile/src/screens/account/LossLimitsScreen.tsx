import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { invalidateAll, useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Choice, Led, Meta, Section } from '../../components/ui';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { SavedBar, useSavedFlash } from './parts';
import { LOSS_LIMIT_OPTIONS, lossLimitsPatch, lossLimitsSummary, pauseText, withCurrent, type LossLimit } from './logic';

// Daily and weekly loss limits (PUT /me/limits). When one is hit, everything automatic pauses until you resume.

export function LossLimitsScreen() {
  const { me } = useSession();
  const { run, busy } = useRun();
  const limits = me.limits;
  const [daily, setDaily] = useState<LossLimit>(limits.dailyLossLimitPct as LossLimit);
  const [weekly, setWeekly] = useState<LossLimit>(limits.weeklyLossLimitPct as LossLimit);
  const patch = lossLimitsPatch(limits, { daily, weekly });
  const byLossLimit = me.pause.paused && me.pause.reason !== 'user';
  const [saved, flash] = useSavedFlash();

  async function save() {
    if (!patch) return;
    const done = await run(() => api.setLimits(patch), { invalidates: ['me', 'activity'], success: 'Loss limits saved.' });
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
            disabledReason={patch ? null : 'Nothing changed yet.'}
          />
        )
      }
    >
      <Section n="01" title="Loss limits" meta={<Meta>{lossLimitsSummary(limits)}</Meta>}>
        <Card padded>
          <Text style={text.body}>Pick how far your account may fall before Osprey stops all automatic trading. Off means no limit.</Text>
          <View style={styles.gap16}>
            <Choice
              label="Daily loss limit"
              options={withCurrent<LossLimit>(LOSS_LIMIT_OPTIONS, limits.dailyLossLimitPct as LossLimit)}
              value={daily}
              onChange={setDaily}
              unit="%"
            />
            <Text style={[text.fine, styles.gap4]}>Counted from your account&apos;s value at the start of the day (UTC).</Text>
          </View>
          <View style={styles.gap16}>
            <Choice
              label="Weekly loss limit"
              options={withCurrent<LossLimit>(LOSS_LIMIT_OPTIONS, limits.weeklyLossLimitPct as LossLimit)}
              value={weekly}
              onChange={setWeekly}
              unit="%"
            />
            <Text style={[text.fine, styles.gap4]}>Counted from its value at the start of the week (Monday, UTC).</Text>
          </View>
        </Card>
      </Section>

      <Section n="02" title="When one is hit">
        <Card padded>
          <Text style={text.body}>
            Osprey pauses everything automatic: strategies, rules and recurring buys. It doesn&apos;t sell anything. You get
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
