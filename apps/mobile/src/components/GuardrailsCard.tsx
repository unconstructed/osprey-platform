import type { Account, Me } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../api/client';
import { useRun, type ApiKey } from '../api/hooks';
import { formatPct, formatUsd, formatWhen } from '../lib/format';
import { useNav } from '../nav/nav';
import { lossToday, pauseText } from '../screens/home/summary';
import { color, font, radius, shadow, text } from '../theme';
import { Icon } from './Icon';
import { Button, Card, ConfirmSheet, Tap } from './ui';

/** Lit meter segments turn to the loss colour once this much of the limit is used. */
const WARN_AT = 0.8;

// Your guardrails: the daily loss limit and what is lost today (crypto), the trade limits you set (none by default), and
// Pause everything / Resume.

const AFTER_PAUSE: ApiKey[] = ['me', 'account', 'approvals', 'permission', 'subscriptions', 'rules', 'recurring', 'activity', 'inbox'];

const PAUSE_BODY =
  'Every strategy, rule, recurring buy and the mix stop. Approvals waiting are cancelled and the auto-trading ' +
  'permission is turned off. Nothing is sold: you keep what you hold, and it keeps rising and falling with prices. You can still trade by hand.';
const RESUME_BODY =
  'Strategies, rules, recurring buys and the mix start again. Strategies catch up to their latest targets at ' +
  'today’s prices; recurring buys that fell due while paused are not made up. The auto-trading permission stays ' +
  'off: grant it again under Account for Auto-trade to work (Auto strategies catch up then).';

/** `account`: the crypto book, whose value the loss limits watch; stocks leave it out, with no loss limits to show. */
export function GuardrailsCard({ me, account, stocks = false }: { me: Me; account?: Account; stocks?: boolean }) {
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
      {stocks ? null : (
      <>
      <Line
        label="Daily loss limit"
        value={loss.limitUsd === null ? (limits.dailyLossLimitPct === null ? 'Off' : `${formatPct(limits.dailyLossLimitPct, 1)}`) : `${lost} / ${formatUsd(loss.limitUsd)}`}
        onPress={() => push({ name: 'lossLimits' })}
      />
      {loss.limitUsd !== null ? (
        <View style={styles.meter} accessible accessibilityLabel={`Daily loss limit: ${Math.round((loss.used ?? 0) * 100)} percent used`}>
          {Array.from({ length: 10 }, (_, i) => (
            <View key={i} style={[styles.segment, i < lit && ((loss.used ?? 0) >= WARN_AT ? styles.segmentWarn : styles.segmentLit)]} />
          ))}
        </View>
      ) : null}
      <Text style={[text.fine, styles.gap4]}>
        {limits.dailyLossLimitPct === null ? `Lost today: ${lost}. ` : `${formatPct(limits.dailyLossLimitPct, 1)} of today's starting value. `}
        Weekly loss limit: {limits.weeklyLossLimitPct === null ? 'off' : formatPct(limits.weeklyLossLimitPct, 1)}.
      </Text>
      </>
      )}
      {perTrade === null && perDay === null ? <Line label="Trade limits" value="None" onPress={() => push({ name: 'limits' })} gap={!stocks} /> : null}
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
        confirmLabel={pause.paused ? 'Resume trading' : 'Pause everything'}
        cancelLabel={pause.paused ? 'Stay paused' : 'Keep trading'}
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
    <Tap
      onPress={onPress}
      feedback="highlight"
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}. Change it`}
      style={[styles.row, gap && styles.gap16]}
    >
      <Text style={styles.key}>{label}</Text>
      <View style={styles.end}>
        <Text style={styles.val}>{value}</Text>
        <Icon name="chevron" color={color.ink2} size={16} />
      </View>
    </Tap>
  );
}

const styles = StyleSheet.create({
  // 44 tall to tap, reaching 8 into the card's padding so the wash has room.
  row: { minHeight: 44, marginHorizontal: -8, paddingHorizontal: 8, borderRadius: radius.sm, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  end: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  gap4: { marginTop: 4 },
  gap16: { marginTop: 16 },
  key: { fontFamily: font.regular, fontSize: 16, lineHeight: 24, color: color.ink },
  val: { fontFamily: font.mono, fontSize: 13, lineHeight: 24, color: color.ink2 },
  meter: { flexDirection: 'row', gap: 4, height: 8, marginTop: 8 },
  segment: { flex: 1, borderRadius: 2, backgroundColor: color.sunk, boxShadow: shadow.inset },
  // Ink, not orange: a meter is a reading, not something to act on.
  segmentLit: { backgroundColor: color.ink },
  segmentWarn: { backgroundColor: color.loss },
  fine: { marginTop: 8, textAlign: 'center' },
});
