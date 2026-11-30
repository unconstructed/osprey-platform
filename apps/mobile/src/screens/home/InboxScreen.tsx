import type { InboxMessage } from '@osprey/shared';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useInbox, useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Empty, ErrorBox, Led, Loaded, Meta, Section } from '../../components/ui';
import { formatWhen, zoneNote } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { PAGE, usePaged } from '../activity/paging';

/** A message about a trade still waiting for an OK: tapping it opens the approvals. */
export const opensApprovals = (m: Pick<InboxMessage, 'kind'>) => m.kind === 'approval_waiting';

/** In-app messages (the bell in the app bar opens it): tap one to mark it read (or to see the trade it is about), or
 * mark them all. A trade that was waiting and has been decided says what happened. */
export function InboxScreen() {
  const nav = useNav();
  const inbox = useInbox();
  const fetchOlder = useCallback((before: string) => api.getInbox({ limit: PAGE, before }), []);
  const paged = usePaged(inbox, fetchOlder);
  const { run, busy } = useRun();
  // Marked read here: older pages aren't refetched, so remember it.
  const [readHere, setReadHere] = useState<string[]>([]);

  const isRead = (m: InboxMessage) => m.read || readHere.includes(m.id);
  const unread = paged.items?.filter((m) => !isRead(m)).length ?? 0;

  const markOne = async (m: InboxMessage) => {
    const done = await run(() => api.markRead(m.id), { invalidates: ['inbox'] });
    if (done) setReadHere((ids) => [...ids, m.id]);
  };
  const open = (m: InboxMessage) => {
    if (!isRead(m)) void markOne(m);
    nav.push({ name: 'approvals' });
  };
  const markAll = async () => {
    const shown = (paged.items ?? []).map((m) => m.id);
    const done = await run(api.markAllRead, { invalidates: ['inbox'] });
    if (done) setReadHere((ids) => [...ids, ...shown]);
  };

  return (
    <ScreenFrame title="Inbox">
      <Section n="01" title="Messages" meta={paged.items ? <Meta led={<Led on={unread > 0} />}>{`${unread} unread`}</Meta> : undefined}>
        <Loaded q={inbox} label="Loading messages">
          {() => {
            const items = paged.items ?? [];
            if (items.length === 0) {
              return (
                <Empty
                  title="No messages yet"
                  body="Auto-trade fills, approvals waiting, blocked trades, pauses and finished transfers show up here."
                />
              );
            }
            return (
              <>
                <Button
                  label="Mark all read"
                  icon="check"
                  onPress={() => void markAll()}
                  loading={busy}
                  disabledReason={unread === 0 ? 'Everything is read.' : null}
                />
                <Card style={styles.list}>
                  {items.map((m, i) => (
                    <MessageRow
                      key={m.id}
                      message={m}
                      read={isRead(m)}
                      first={i === 0}
                      onRead={() => void markOne(m)}
                      onOpen={opensApprovals(m) ? () => open(m) : undefined}
                    />
                  ))}
                </Card>
                {paged.moreError ? (
                  <View style={styles.gap16}>
                    <ErrorBox error={paged.moreError} onRetry={() => void paged.loadMore()} retrying={paged.loadingMore} />
                  </View>
                ) : paged.hasMore ? (
                  <Button label="Load more" onPress={() => void paged.loadMore()} loading={paged.loadingMore} style={styles.gap16} />
                ) : (
                  <Text style={[text.fine, styles.end]}>That&apos;s every message.</Text>
                )}
                <Text style={[text.fine, styles.end]}>{zoneNote()}</Text>
              </>
            );
          }}
        </Loaded>
      </Section>
    </ScreenFrame>
  );
}

function MessageRow({
  message,
  read,
  first,
  onRead,
  onOpen,
}: {
  message: InboxMessage;
  read: boolean;
  first: boolean;
  onRead: () => void;
  /** Set when the message is about something to open (a trade waiting for an OK). */
  onOpen?: () => void;
}) {
  const body = (
    <>
      <View style={styles.led}>
        <Led on={!read} size={8} />
      </View>
      <View style={styles.grow}>
        <View style={styles.head}>
          <Text style={[text.name, styles.grow, read && styles.readTitle]}>{message.title}</Text>
          <Text style={text.fine}>{formatWhen(message.at)}</Text>
        </View>
        <Text style={[text.body, styles.gap4]}>{message.body}</Text>
        {onOpen ? (
          <Text style={[text.fine, styles.gap4]}>Tap to approve or skip it</Text>
        ) : !read ? (
          <Text style={[text.fine, styles.gap4]}>Tap to mark read</Text>
        ) : null}
      </View>
    </>
  );
  const style = [styles.row, !first && styles.rule];
  if (read && !onOpen) return <View style={style}>{body}</View>;
  return (
    <Pressable
      onPress={onOpen ?? onRead}
      accessibilityRole="button"
      accessibilityLabel={`${read ? '' : 'Unread: '}${message.title}. ${message.body}. ${onOpen ? 'Open approvals' : 'Mark read'}`}
      style={({ pressed }) => [...style, pressed && styles.pressed]}
    >
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  list: { marginTop: 16, overflow: 'hidden' },
  row: { paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', gap: 12 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  pressed: { backgroundColor: color.sunk },
  led: { width: 8, paddingTop: 6 },
  grow: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  readTitle: { color: color.ink2 },
  gap4: { marginTop: 4 },
  gap16: { marginTop: 16 },
  end: { marginTop: 16, textAlign: 'center' },
});
