import { CASH, type RecurringBuy, type RiskLevel, type TradeCoin } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { AmountField, Button, Card, Choice, Empty, Loaded, Section, Skeleton } from '../../components/ui';
import { levelCutNote, overTradeLimit } from '../../lib/buyLimits';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, font, text } from '../../theme';
import { RECURRING_CHANGES } from './RecurringScreen';
import {
  checkRecurringAmount,
  clock,
  describeBuy,
  describeSchedule,
  draftOf,
  EVERY,
  EVERY_LABEL,
  localOffsetMinutes,
  MAX_RECURRING_USD,
  MIN_RECURRING_USD,
  newDraft,
  toLocal,
  toRequest,
  WEEKDAY_SHORT,
  WEEKDAYS,
  type RecurringDraft,
} from './schedule';

const MODES = ['approve', 'auto'] as const;
const MODE_LABEL: Record<(typeof MODES)[number], string> = { approve: 'Approve each trade', auto: 'Auto-trade' };

/** Set up a recurring buy (no id) or change one. */
export function RecurringEditScreen({ id }: { id?: string }) {
  const list = useApi(id ? 'recurring' : null, api.getRecurring);
  const levels = useApi('riskLevels', api.getRiskLevels);
  const nav = useNav();
  const title = id ? 'Change recurring buy' : 'New recurring buy';
  const rb = id ? list.data?.find((r) => r.id === id) : undefined;

  // Loaded: the form brings its own frame, so it can pin Save in the thumb zone.
  if (levels.data && (!id || rb)) return <RecurringForm title={title} levels={levels.data} existing={rb} />;
  return (
    <ScreenFrame title={title}>
      {id ? (
        <Loaded q={list} skeleton={<FormSkeleton />}>
          {() => (rb ? null : <Empty title="This recurring buy is gone" body="It may have been deleted." action={{ label: 'Back to recurring buys', onPress: nav.back }} />)}
        </Loaded>
      ) : null}
      {!id || rb ? (
        <Loaded q={levels} skeleton={<FormSkeleton />}>
          {() => null}
        </Loaded>
      ) : null}
    </ScreenFrame>
  );
}

/** While the form's facts load: its three cards, sized like the real ones. */
function FormSkeleton() {
  return (
    <View accessibilityRole="progressbar" accessibilityLabel="Loading your coins" aria-busy>
      {[120, 140, 96].map((h, i) => (
        <View key={i} style={i > 0 ? styles.gap32 : null}>
          <Skeleton width={120} height={12} />
          <Card padded style={styles.gap8}>
            <Skeleton width="40%" height={12} />
            <Skeleton width="100%" height={h - 40} radius={12} style={styles.gap8} />
          </Card>
        </View>
      ))}
    </View>
  );
}

function RecurringForm({ title, levels, existing }: { title: string; levels: RiskLevel[]; existing?: RecurringBuy }) {
  const { me } = useSession();
  const nav = useNav();
  const { run, busy } = useRun();
  const [d, setD] = useState<RecurringDraft>(() => (existing ? draftOf(existing) : newDraft()));
  const set = (patch: Partial<RecurringDraft>) => setD((old) => ({ ...old, ...patch }));

  const level = levels.find((l) => l.id === me.riskLevel);
  const levelCoins = (level?.coins ?? []).filter((c): c is TradeCoin => c !== CASH);
  // A buy set up before the level dropped keeps its coin.
  const coins = existing && !levelCoins.includes(existing.coin) ? [...levelCoins, existing.coin] : levelCoins;
  const coin = coins.includes(d.coin) ? d.coin : (coins[0] ?? d.coin);

  const offset = localOffsetMinutes();
  const body = toRequest({ ...d, coin });
  const amountError = checkRecurringAmount(d.amount).error;
  const overLimit = overTradeLimit(body?.usd ?? null, me.limits);
  const cutNote = levelCutNote(level);

  const save = async () => {
    if (!body) return;
    const done = await run(() => (existing ? api.updateRecurring(existing.id, body) : api.createRecurring(body)), {
      invalidates: RECURRING_CHANGES,
      success: existing ? 'Recurring buy saved.' : 'Recurring buy set up.',
    });
    if (done) nav.back();
  };

  // Save is the screen's one action, pinned in the thumb zone (above the keyboard while typing the amount).
  const pinned = (
    <Button
      label={existing ? 'Save changes' : 'Set up buy'}
      accessibilityLabel={existing ? 'Save changes' : 'Set up recurring buy'}
      variant="primary"
      onPress={() => void save()}
      loading={busy}
      disabledReason={amountError ?? (body ? (coins.length === 0 ? 'Your risk level has no coins to buy.' : null) : 'Enter an amount.')}
    />
  );

  return (
    <ScreenFrame title={title} pinned={pinned}>
      <Section n="01" title="What to buy">
        <Card padded>
          {coins.length > 0 ? (
            <Choice label="Coin" options={coins} value={coin} onChange={(c) => set({ coin: c })} />
          ) : (
            <Text style={text.body}>Your risk level has no coins to buy.</Text>
          )}
          <Text style={[text.fine, styles.gap4]}>{`Coins in your risk level${level ? ` (${level.name})` : ''}. Change your level in Strategies for more.`}</Text>
          <View style={styles.gap16}>
            <AmountField
              label="Amount each time"
              value={d.amount}
              onChange={(t) => set({ amount: t })}
              min={MIN_RECURRING_USD}
              max={MAX_RECURRING_USD}
              hint="From your free cash, with the 0.3% fee."
            />
          </View>
          {overLimit ? <Text style={[text.fine, styles.gap8, styles.warn]}>{overLimit}</Text> : null}
          {cutNote ? <Text style={[text.fine, styles.gap8]}>{cutNote}</Text> : null}
        </Card>
      </Section>

      <Section n="02" title="When">
        <Card padded>
          <Choice label="Every" options={EVERY} value={d.every} onChange={(every) => set({ every })} format={(e) => EVERY_LABEL[e]} />
          {d.every === 'week' ? (
            <View style={styles.gap16}>
              <Choice label="Day (UTC)" options={[0, 1, 2, 3, 4, 5, 6]} value={d.weekday} onChange={(weekday) => set({ weekday })} format={(w) => WEEKDAY_SHORT[w]} />
            </View>
          ) : null}
          {d.every !== 'hour' ? (
            <View style={styles.gap16}>
              <HourPicker hourUtc={d.hourUtc} weekday={d.every === 'week' ? d.weekday : null} offset={offset} onChange={(hourUtc) => set({ hourUtc })} />
            </View>
          ) : null}
          <Text style={[text.body, styles.ink, styles.gap16]}>{`${body ? `${describeBuy(body)}: ` : ''}${describeSchedule({ every: d.every, weekday: d.weekday, hourUtc: d.hourUtc }, offset)}.`}</Text>
          {d.every === 'month' ? <Text style={[text.fine, styles.gap4]}>Monthly buys run on the 1st.</Text> : null}
        </Card>
      </Section>

      <Section n="03" title="How it trades">
        <Card padded>
          <Choice options={MODES} value={d.mode} onChange={(mode) => set({ mode })} format={(m) => MODE_LABEL[m]} />
          <Text style={[text.fine, styles.gap8]}>
            {d.mode === 'approve'
              ? 'Each run waits up to 30 minutes for your OK on Home, then lapses.'
              : 'Each run buys on its own, also while the app is closed.'}
          </Text>
          {d.mode === 'auto' ? <PermissionNote /> : null}
        </Card>
      </Section>

      <Text style={[text.fine, styles.gap16]}>Pretend money only. You can pause or delete it any time.</Text>
    </ScreenFrame>
  );
}

/** The hour, in UTC (what the server keeps), with the same moment in local time. */
function HourPicker({ hourUtc, weekday, offset, onChange }: { hourUtc: number; weekday: number | null; offset: number; onChange: (h: number) => void }) {
  const local = toLocal(weekday, hourUtc, offset);
  const localText = offset === 0 ? 'Your time is UTC' : `${local.weekday !== null ? `${WEEKDAYS[local.weekday]} ` : ''}${local.time} your time`;
  return (
    <View>
      <Text style={text.label}>Time (UTC)</Text>
      <View style={styles.hourRow}>
        <Button label="−" onPress={() => onChange((hourUtc + 23) % 24)} style={styles.step} />
        <View style={styles.hourValue} accessibilityLiveRegion="polite" accessibilityLabel={`${clock(hourUtc * 60)} UTC, ${localText}`}>
          <Text style={styles.hour}>{`${clock(hourUtc * 60)} UTC`}</Text>
          <Text style={text.fine}>{localText}</Text>
        </View>
        <Button label="+" onPress={() => onChange((hourUtc + 1) % 24)} style={styles.step} />
      </View>
    </View>
  );
}

function PermissionNote() {
  const q = useApi('permission', api.getPermission);
  const nav = useNav();
  if (!q.data || q.data.status === 'active') return null;
  return (
    <View style={styles.gap8}>
      <Text style={[text.fine, styles.warn]}>Auto-trade needs the auto-trading permission. Without it each run is blocked, and your inbox says so.</Text>
      <Button label="Turn on the permission" onPress={() => nav.push({ name: 'permission' })} style={styles.gap8} />
    </View>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  gap32: { marginTop: 32 },
  ink: { color: color.ink },
  warn: { color: color.loss },
  hourRow: { marginTop: 4, flexDirection: 'row', alignItems: 'center', gap: 8 },
  step: { width: 56 },
  hourValue: { flex: 1, alignItems: 'center' },
  hour: { fontFamily: font.medium, fontSize: 25, lineHeight: 32, color: color.ink, fontVariant: ['tabular-nums'] },
});
