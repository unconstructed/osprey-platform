import type { ActivityEntry } from '@osprey/shared';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Line } from 'react-native-svg';

import * as api from '../../api/client';
import { useApi } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { Icon } from '../../components/Icon';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Choice, Empty, ErrorBox, Loaded, Meta, ScrollRow, Section, Skeleton, Tap } from '../../components/ui';
import { usePullToRefresh } from '../../hooks/refresh';
import { zoneNote } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { ActiveSwapsSection } from '../trade/RealSwaps';
import {
  amountText,
  clockTime,
  emptyText,
  FILTER_LABEL,
  FILTERS,
  filterEntries,
  groupByDay,
  kindTag,
  noMatchText,
  rememberEntries,
  type Filter,
} from './entries';
import { PAGE, usePaged } from './paging';

const ACTIVITY_POLL_MS = 30_000;

/** Every ledger entry with its why, newest first, by day: filters, older pages, and a tap for the receipt. */
export function ActivityScreen() {
  const nav = useNav();
  // REAL MONEY mode: the swaps on their way show above the ledger until they end.
  const real = useSession().mode === 'real';
  // Auto-trade fills, expiries and transfers land while you look, so the newest page refreshes now and then.
  const first = useApi('activity', () => api.getActivity({ limit: PAGE }), { pollMs: ACTIVITY_POLL_MS });
  const fetchOlder = useCallback((before: string) => api.getActivity({ limit: PAGE, before }), []);
  const paged = usePaged(first, fetchOlder);
  const [filter, setFilter] = useState<Filter>('all');
  const refresh = usePullToRefresh(() => void first.refresh(), first.refreshing);

  const items = paged.items;
  useEffect(() => {
    if (items) rememberEntries(items);
  }, [items]);

  const shown = items ? filterEntries(items, filter) : [];
  const count = items ? `${shown.length}${paged.hasMore ? '+' : ''} ${shown.length === 1 ? 'entry' : 'entries'}` : '';

  // Older pages: a row of skeletons while one loads, Try again if it didn't, else the way further back.
  const more = paged.loadingMore ? (
    <View style={styles.day}>
      <ActivitySkeleton label="Loading older entries" days={1} rows={2} />
    </View>
  ) : paged.moreError ? (
    <View style={styles.gap16}>
      <ErrorBox error={paged.moreError} onRetry={() => void paged.loadMore()} />
    </View>
  ) : paged.hasMore ? (
    <Button label="Load older entries" onPress={() => void paged.loadMore()} style={styles.gap16} />
  ) : (
    <Text style={[text.fine, styles.end]}>That&apos;s everything since you started.</Text>
  );

  return (
    <ScreenFrame title="Activity" refresh={refresh}>
      {real ? <ActiveSwapsSection n="00" /> : null}
      <Section n="01" title="Ledger" hint={<Hint id="activity" />} meta={items ? <Meta>{count}</Meta> : undefined}>
        <ScrollRow>
          <Choice options={FILTERS} value={filter} onChange={setFilter} format={(f) => FILTER_LABEL[f]} />
        </ScrollRow>
        <View style={styles.gap16}>
          <Loaded q={first} label="Loading activity" skeleton={<ActivitySkeleton label="Loading activity" />}>
            {() => {
              if (!items?.length && !paged.hasMore) {
                return (
                  <View>
                    <Empty
                      icon="activity"
                      title="Nothing here yet"
                      body="Every trade, cash move, approval and settings change lands here, each with why it happened."
                      action={{ label: 'Try a Demo trade', variant: 'primary', onPress: () => nav.selectTab('trade') }}
                    />
                  </View>
                );
              }
              return (
                <>
                  {shown.length === 0 ? (
                    <View>
                      <Empty
                        title={noMatchText(filter)}
                        body={`${emptyText(filter)}${paged.hasMore ? " in what's loaded. Older entries may have some." : '.'}`}
                        action={{ label: 'Clear filter', variant: 'ghost', onPress: () => setFilter('all') }}
                      />
                    </View>
                  ) : (
                    groupByDay(shown).map((day, i) => (
                      <View key={day.key} style={i > 0 && styles.day}>
                        <DayHead label={day.label} count={day.items.length} />
                        <Card style={styles.list}>
                          {day.items.map((e, i) => (
                            <EntryRow key={e.id} entry={e} first={i === 0} onPress={() => nav.push({ name: 'activityEntry', id: e.id })} />
                          ))}
                        </Card>
                      </View>
                    ))
                  )}
                  {more}
                  <Text style={[text.fine, styles.zone]}>{zoneNote()}</Text>
                </>
              );
            }}
          </Loaded>
        </View>
      </Section>
    </ScreenFrame>
  );
}

/** A day's printed heading: its name, a dotted leader, how many entries. */
function DayHead({ label, count }: { label: string; count: number }) {
  return (
    <View style={styles.dayHead} accessibilityRole="header" accessibilityLabel={`${label}, ${count} ${count === 1 ? 'entry' : 'entries'}`}>
      <Text style={[text.label, text.labelStrong]}>{label}</Text>
      <View style={styles.leader}>
        <Svg width="100%" height={1}>
          <Line x1="0" y1="0.5" x2="100%" y2="0.5" stroke={color.ink2} strokeWidth={1} strokeDasharray="1 3" />
        </Svg>
      </View>
      <Text style={[text.label, styles.tabular]}>{String(count).padStart(2, '0')}</Text>
    </View>
  );
}

/** One entry: its tag and time, what happened in bold, the money with its sign, and why. */
function EntryRow({ entry, first, onPress }: { entry: ActivityEntry; first: boolean; onPress: () => void }) {
  const amount = amountText(entry);
  const refused = entry.kind === 'blocked' || entry.kind === 'dropped';
  const tag = kindTag(entry);
  const time = clockTime(entry.at);
  const real = useSession().mode === 'real';
  return (
    <Tap
      onPress={onPress}
      feedback="highlight"
      insetRing
      accessibilityRole="button"
      accessibilityLabel={`${tag}, ${time}. ${entry.title}.${amount ? ` ${amount}${refused ? ', not traded' : ''}.` : ''} ${entry.detail}${entry.why ? ` Why: ${entry.why}` : ''}. Details`}
      style={[styles.row, !first && styles.rule]}
    >
      <View style={styles.grow}>
        <View style={styles.stamp}>
          <Text style={[text.label, refused && styles.refusedTag]} numberOfLines={1}>
            {tag}
            {entry.fill ? (real ? ' · On Base' : ' · Pretend') : ''}
          </Text>
          <Text style={[text.label, styles.tabular]}>{time}</Text>
        </View>
        <View style={styles.head}>
          <Text style={[text.name, styles.grow]} numberOfLines={2}>
            {entry.title}
          </Text>
          {amount ? <Text style={[text.number, refused && styles.struck]}>{amount}</Text> : null}
        </View>
        {entry.detail ? (
          <Text style={[text.fine, styles.gap4]} numberOfLines={2}>
            {entry.detail}
          </Text>
        ) : null}
        {entry.why ? (
          <View style={styles.why}>
            <Text style={styles.whyKey}>Why</Text>
            <Text style={[text.fine, styles.grow, styles.whyText]} numberOfLines={2}>
              {entry.why}
            </Text>
          </View>
        ) : null}
      </View>
      <Icon name="chevron" color={color.ink2} size={20} />
    </Tap>
  );
}

/** Shaped like the list: a day's heading, then rows of tag and time, a title with its amount, and a detail. */
function ActivitySkeleton({ label, days = 2, rows = 3 }: { label: string; days?: number; rows?: number }) {
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={label} aria-busy>
      {Array.from({ length: days }, (_, d) => (
        <View key={d} style={d > 0 && styles.day}>
          <View style={styles.dayHead}>
            <Skeleton width={72} height={11} />
          </View>
          <Card style={styles.list}>
            {Array.from({ length: d === 0 ? rows : 1 }, (_, i) => (
              <View key={i} style={[styles.row, i > 0 && styles.rule]}>
                <View style={styles.grow}>
                  <View style={styles.stamp}>
                    <Skeleton width={56} height={11} />
                    <Skeleton width={40} height={11} />
                  </View>
                  <View style={styles.head}>
                    <Skeleton width="55%" height={16} />
                    <View style={styles.grow} />
                    <Skeleton width={72} height={16} />
                  </View>
                  <Skeleton width="75%" height={13} style={styles.gap8} />
                </View>
              </View>
            ))}
          </Card>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { overflow: 'hidden' },
  day: { marginTop: 24 },
  dayHead: { flexDirection: 'row', alignItems: 'center', height: 16, marginBottom: 8 },
  leader: { flex: 1, height: 1, marginHorizontal: 8, opacity: 0.4 },
  tabular: { fontVariant: ['tabular-nums'] },
  row: { paddingHorizontal: 16, paddingVertical: 16, flexDirection: 'row', alignItems: 'center', gap: 8 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  grow: { flex: 1 },
  stamp: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  refusedTag: { color: color.loss },
  struck: { color: color.ink2, textDecorationLine: 'line-through' },
  why: { flexDirection: 'row', gap: 8, marginTop: 8 },
  whyKey: { width: 28, fontFamily: text.label.fontFamily, fontSize: 10, lineHeight: 20, letterSpacing: 0.8, textTransform: 'uppercase', color: color.ink },
  whyText: { color: color.ink },
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  end: { marginTop: 16, textAlign: 'center' },
  zone: { marginTop: 8, textAlign: 'center' },
});
