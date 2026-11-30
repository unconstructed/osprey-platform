import type { ActivityEntry } from '@osprey/shared';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi } from '../../api/hooks';
import { Icon } from '../../components/Icon';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Choice, Empty, ErrorBox, Loaded, Meta, PRETEND_TRADE, Section } from '../../components/ui';
import { formatWhen, zoneNote } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { amountText, emptyText, FILTER_LABEL, FILTERS, filterEntries, rememberEntries, type Filter } from './entries';
import { PAGE, usePaged } from './paging';

const ACTIVITY_POLL_MS = 30_000;

/** Every ledger entry with its why, newest first: filters, load more, and a tap for the details. */
export function ActivityScreen() {
  const { push } = useNav();
  // Auto-trade fills, expiries and transfers land while you look, so the newest page refreshes now and then.
  const first = useApi('activity', () => api.getActivity({ limit: PAGE }), { pollMs: ACTIVITY_POLL_MS });
  const fetchOlder = useCallback((before: string) => api.getActivity({ limit: PAGE, before }), []);
  const paged = usePaged(first, fetchOlder);
  const [filter, setFilter] = useState<Filter>('all');

  const items = paged.items;
  useEffect(() => {
    if (items) rememberEntries(items);
  }, [items]);

  const shown = items ? filterEntries(items, filter) : [];
  const count = items ? `${shown.length}${paged.hasMore ? '+' : ''} ${shown.length === 1 ? 'entry' : 'entries'}` : '';

  return (
    <ScreenFrame title="Activity">
      <Section n="01" title="Activity" meta={items ? <Meta>{count}</Meta> : undefined}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <Choice options={FILTERS} value={filter} onChange={setFilter} format={(f) => FILTER_LABEL[f]} />
        </ScrollView>
        <Text style={[text.fine, styles.gap8]}>{zoneNote()}</Text>
        <View style={styles.gap16}>
          <Loaded q={first} label="Loading activity">
            {() =>
              shown.length === 0 && !paged.hasMore ? (
                <Empty
                  title={emptyText(filter)}
                  body={filter === 'all' ? 'Trades, cash moves, approvals and changes to your settings show up here, each with why it happened.' : undefined}
                  action={filter === 'all' ? undefined : { label: 'Show all', onPress: () => setFilter('all') }}
                />
              ) : (
                <>
                  {shown.length > 0 ? (
                    <Card style={styles.list}>
                      {shown.map((e, i) => (
                        <EntryRow key={e.id} entry={e} first={i === 0} onPress={() => push({ name: 'activityEntry', id: e.id })} />
                      ))}
                    </Card>
                  ) : (
                    <Card padded>
                      <Text style={text.body}>{`${emptyText(filter)} in what's loaded so far. Load more to look further back.`}</Text>
                    </Card>
                  )}
                  {paged.moreError ? (
                    <View style={styles.gap16}>
                      <ErrorBox error={paged.moreError} onRetry={() => void paged.loadMore()} retrying={paged.loadingMore} />
                    </View>
                  ) : paged.hasMore ? (
                    <Button label="Load more" onPress={() => void paged.loadMore()} loading={paged.loadingMore} style={styles.gap16} />
                  ) : (
                    <Text style={[text.fine, styles.end]}>That&apos;s everything since you started.</Text>
                  )}
                </>
              )
            }
          </Loaded>
        </View>
      </Section>
    </ScreenFrame>
  );
}

function EntryRow({ entry, first, onPress }: { entry: ActivityEntry; first: boolean; onPress: () => void }) {
  const amount = amountText(entry);
  const refused = entry.kind === 'blocked' || entry.kind === 'dropped';
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${entry.title}. ${entry.detail}${entry.why ? ` Why: ${entry.why}` : ''}. Details`}
      style={({ pressed }) => [styles.row, !first && styles.rule, pressed && styles.pressed]}
    >
      <View style={styles.grow}>
        <View style={styles.head}>
          <Text style={[text.name, styles.grow]}>{entry.title}</Text>
          {amount ? <Text style={[text.number, refused && styles.muted]}>{amount}</Text> : null}
        </View>
        {entry.detail ? <Text style={[text.fine, styles.gap4]}>{entry.detail}</Text> : null}
        {entry.why ? (
          <View style={styles.why}>
            <Text style={styles.whyKey}>Why</Text>
            <Text style={[text.fine, styles.grow, styles.whyText]}>{entry.why}</Text>
          </View>
        ) : null}
        <Text style={[text.fine, styles.gap4]}>
          {formatWhen(entry.at, undefined, true)}
          {entry.fill ? ` · ${PRETEND_TRADE}` : ''}
        </Text>
      </View>
      <Icon name="chevron" color={color.ink2} size={20} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  list: { overflow: 'hidden' },
  row: { paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  pressed: { backgroundColor: color.sunk },
  grow: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  muted: { color: color.ink2 },
  why: { flexDirection: 'row', gap: 8, marginTop: 4 },
  whyKey: { width: 28, fontFamily: text.label.fontFamily, fontSize: 10, lineHeight: 16, letterSpacing: 0.8, textTransform: 'uppercase', color: color.ink },
  whyText: { color: color.ink },
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  end: { marginTop: 16, textAlign: 'center' },
});
