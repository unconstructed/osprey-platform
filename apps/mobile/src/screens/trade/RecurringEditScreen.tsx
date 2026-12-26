import type { RecurringBuy, TradeCoin } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useCryptoAt, useRun } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { RunIn, useRunIn } from '../../components/RunIn';
import { MoneyNote } from '../../components/Money';
import { ScreenFrame } from '../../components/ScreenFrame';
import { CoinChoice } from '../../components/CoinPicker';
import { AmountField, Button, Card, Choice, Empty, Loaded, Section, Skeleton } from '../../components/ui';
import { overTradeLimit } from '../../lib/buyLimits';
import { useNav } from '../../nav/nav';
import { useKeptDraft } from '../../state/draft';
import { useSession, useTradeCoins } from '../../state/session';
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
  recurringCopy,
  toLocal,
  toRequest,
  WEEKDAY_SHORT,
  WEEKDAYS,
  type RecurringDraft,
} from './schedule';

const DRAFT = 'recurring';
const MODES = ['approve', 'auto'] as const;
const MODE_LABEL: Record<(typeof MODES)[number], string> = { approve: 'Approve each trade', auto: 'Auto-trade' };

/** Set up a recurring buy (no id) or change one. */
export function RecurringEditScreen({ id }: { id?: string }) {
  const list = useApi(id ? 'recurring' : null, api.getRecurring);
  const nav = useNav();
  const title = id ? 'Change recurring buy' : 'New recurring buy';
  const rb = id ? list.data?.find((r) => r.id === id) : undefined;

  // Loaded: the form brings its own frame, so it can pin Save in the thumb zone.
  if (!id || rb) return <RecurringForm title={title} existing={rb} />;
  return (
    <ScreenFrame title={title}>
      <Loaded q={list} skeleton={<FormSkeleton />}>
        {() => <Empty title="This recurring buy is gone" body="It may have been deleted." action={{ label: 'Back to recurring buys', onPress: nav.back }} />}
      </Loaded>
    </ScreenFrame>
  );
}

/** While the form's facts load: its three cards, sized like the real ones. */
function FormSkeleton() {
  return (
    <View accessibilityRole="progressbar" accessibilityLabel="Loading the recurring buy" aria-busy>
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

function RecurringForm({ title, existing }: { title: string; existing?: RecurringBuy }) {
  const { me, paper } = useSession();
  const copy = recurringCopy(paper, useCryptoAt().coinbase);
  const nav = useNav();
  const { run, busy } = useRun();
  const place = useRunIn();
  const runIn = existing ? null : place; // one already set up stays in its account
  const kept = useKeptDraft<RecurringDraft>(DRAFT);
  const [d, setD] = useState<RecurringDraft>(() => (existing ? draftOf(existing) : (kept ?? newDraft())));
  const set = (patch: Partial<RecurringDraft>) => setD((old) => ({ ...old, ...patch }));

  // Any coin we trade (customers have no risk level since 2026-12-05).
  const coins: readonly TradeCoin[] = useTradeCoins();
  const coin = d.coin;

  let section = 0;
  const n = () => String(++section).padStart(2, '0');

  const offset = localOffsetMinutes();
  const body = toRequest({ ...d, coin });
  const amountError = checkRecurringAmount(d.amount).error;
  const overLimit = overTradeLimit(body?.usd ?? null, me.limits);

  const save = async () => {
    if (!body) return;
    const done = await run(() => (existing ? api.updateRecurring(existing.id, body) : api.createRecurring(body)), {
      invalidates: RECURRING_CHANGES,
      success: existing ? 'Recurring buy saved.' : runIn ? `Recurring buy set up in ${runIn.name}.` : 'Recurring buy set up.',
    });
    if (done) nav.back();
  };

  // Save is the screen's one action, pinned in the thumb zone (above the keyboard while typing the amount).
  const pinned = (
    <Button
      label={existing ? 'Save changes' : runIn ? `Set up in ${runIn.name}` : 'Set up buy'}
      accessibilityLabel={existing ? 'Save changes' : `Set up recurring buy${runIn ? ` in ${runIn.name}` : ''}`}
      variant="primary"
      onPress={() => void save()}
      loading={busy}
      disabledReason={runIn?.problem([coin]) ?? amountError ?? (body ? null : 'Enter an amount.')}
    />
  );

  return (
    <ScreenFrame title={title} pinned={pinned}>
      {runIn ? <RunIn n={n()} coins={[coin]} draftKey={DRAFT} draft={d} /> : null}
      <Section n={n()} title="What to buy">
        <Card padded>
          <CoinChoice label="Coin" coins={coins} value={coin} onChange={(c) => set({ coin: c })} />
          <View style={styles.gap16}>
            <AmountField
              label="Amount each time"
              value={d.amount}
              onChange={(t) => set({ amount: t })}
              min={MIN_RECURRING_USD}
              max={MAX_RECURRING_USD}
              hint={copy.amountHint}
            />
          </View>
          {overLimit ? <Text style={[text.fine, styles.gap8, styles.warn]}>{overLimit}</Text> : null}
        </Card>
      </Section>

      <Section n={n()} title="When">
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

      <Section n={n()} title="How it trades" hint={<Hint id="howItTrades" />}>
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

      <MoneyNote body={copy.footer} style={styles.gap16} />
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

/** Under Auto-trade: the auto-trading permission, when it's off. */
export function PermissionNote() {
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
