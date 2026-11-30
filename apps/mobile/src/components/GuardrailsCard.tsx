import type { Account, Me } from '@osprey/shared';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import * as api from '../api/client';
import { useRun, type ApiKey } from '../api/hooks';
import { formatPct, formatUsd, formatWhen } from '../lib/format';
import { useNav } from '../nav/nav';
import { lossToday, pauseText } from '../screens/home/summary';
import { color, font, text } from '../theme';
import { Icon } from './Icon';
import { Button, Card, ConfirmSheet } from './ui';

// Your guardrails: the daily loss limit and what is lost today, the trade limits you set (none by default), and
// Pause everything / Resume.

const AFTER_PAUSE: ApiKey[] = ['me', 'account', 'approvals', 'permission', 'subscriptions', 'rules', 'recurring', 'holdMix', 'activity', 'inbox'];

const PAUSE_BODY =
  'Every strategy, rule, recurring buy and the mix stop. Approvals waiting are cancelled and the auto-trading ' +
  'permission is turned off. Nothing is sold. You can still trade by hand.';
const RESUME_BODY =
  'Strategies, rules, recurring buys and the mix start again. Strategies catch up to their latest targets at ' +
  'today’s prices; recurring buys that fell due while paused are not made up. The auto-trading permission stays ' +
  'off: grant it again under Account for Auto-trade to work (Auto strategies catch up then).';

export function GuardrailsCard({ me, account }: { me: Me; account: Account | undefined }) {
  const { push } = useNav();
  const { run, busy } = useRun();
  const [asking, setAsking] = useState(false);
  const { limits, pause } = me;
  const { maxPerTradeUsd: perTrade, maxPerDayUsd: perDay } = limits;
  const loss = lossToday(account, limits);
  const lit = loss.used === null ? 0 : Math.round(loss.used * 10);
  const lost = loss.lostUsd === null ? '—' : formatUsd(loss.lostUsd);

  const confirm = async () => {
    const done = await run(pause.paused ? api.resumeTrading : api.pauseEverything, {
      invalidates: AFTER_PAUSE,
      success: pause.paused ? 'Trading is back on.' : 'Everything is paused.',
    });
    if (done) setAsking(false);
  };

  return (
    <Card padded>
      <Line
        label="Daily loss limit"
        value={loss.limitUsd === null ? (limits.dailyLossLimitPct === null ? 'Off' : `${formatPct(limits.dailyLossLimitPct)}`) : `${lost} / ${formatUsd(loss.limitUsd)}`}
        onPress={() => push({ name: 'lossLimits' })}
      />
      {loss.limitUsd !== null ? (
        <View style={styles.meter} accessible accessibilityLabel={`Daily loss limit: ${Math.round((loss.used ?? 0) * 100)} percent used`}>
          {Array.from({ length: 10 }, (_, i) => (
            <View key={i} style={[styles.segment, i < lit && styles.segmentLit]} />
          ))}
        </View>
      ) : null}
      <Text style={[text.fine, styles.gap4]}>
        {limits.dailyLossLimitPct === null ? `Lost today: ${lost}. ` : `${formatPct(limits.dailyLossLimitPct)} of today's starting value. `}
        Weekly loss limit: {limits.weeklyLossLimitPct === null ? 'off' : formatPct(limits.weeklyLossLimitPct)}.
      </Text>
      {perTrade === null && perDay === null ? <Line label="Trade limits" value="None" onPress={() => push({ name: 'limits' })} gap /> : null}
      {perTrade !== null ? <Line label="Most per trade" value={formatUsd(perTrade, 0)} onPress={() => push({ name: 'limits' })} gap /> : null}
      {perDay !== null ? (
        <>
          <Line
            label="Most per day"
            value={account ? `${formatUsd(account.tradedTodayUsd)} / ${formatUsd(perDay, 0)}` : formatUsd(perDay, 0)}
            onPress={() => push({ name: 'limits' })}
            gap={perTrade === null}
          />
          {account ? <Text style={[text.fine, styles.gap4]}>Traded today, every trade counted (by hand too). The day is UTC.</Text> : null}
        </>
      ) : null}
      <Button
        label={pause.paused ? 'Resume trading' : 'Pause everything'}
        icon={pause.paused ? 'play' : 'pause'}
        variant="ink"
        toggledOn={pause.paused}
        onPress={() => setAsking(true)}
        style={styles.gap16}
      />
      <Text style={[text.fine, styles.fine]}>
        {pauseText(pause)}
        {pause.paused && pause.since ? ` Since ${formatWhen(pause.since)}.` : ''}
      </Text>
      <ConfirmSheet
        visible={asking}
        title={pause.paused ? 'Resume trading?' : 'Pause everything?'}
        body={pause.paused ? RESUME_BODY : PAUSE_BODY}
        confirmLabel={pause.paused ? 'Resume' : 'Pause everything'}
        danger={!pause.paused}
        busy={busy}
        onConfirm={() => void confirm()}
        onCancel={() => setAsking(false)}
      />
    </Card>
  );
}

/** A guardrail and its value; tapping it opens where it is set. */
function Line({ label, value, onPress, gap = false }: { label: string; value: string; onPress: () => void; gap?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}. Change it`}
      style={({ pressed }) => [styles.row, gap && styles.gap16, pressed && styles.pressed]}
    >
      <Text style={styles.key}>{label}</Text>
      <View style={styles.end}>
        <Text style={styles.val}>{value}</Text>
        <Icon name="chevron" color={color.ink2} size={16} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 32, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  pressed: { opacity: 0.6 },
  end: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  gap4: { marginTop: 4 },
  gap16: { marginTop: 16 },
  key: { fontFamily: font.regular, fontSize: 16, lineHeight: 24, color: color.ink },
  val: { fontFamily: font.mono, fontSize: 13, lineHeight: 24, color: color.ink2 },
  meter: { flexDirection: 'row', gap: 4, height: 8, marginTop: 8 },
  segment: { flex: 1, borderRadius: 2, backgroundColor: color.sunk, boxShadow: 'inset 0 0 0 1px rgba(26,26,24,0.05)' },
  segmentLit: { backgroundColor: color.accent },
  fine: { marginTop: 8, textAlign: 'center' },
});
