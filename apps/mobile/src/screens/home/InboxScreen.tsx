import type { InboxMessage } from '@osprey/shared';
import { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useInbox, useRun } from '../../api/hooks';
import { SidePicker } from '../../components/AppBar';
import { Icon } from '../../components/Icon';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Empty, ErrorBox, Loaded, Meta, Section, Tap, TextButton } from '../../components/ui';
import { usePullToRefresh } from '../../hooks/refresh';
import { formatWhen, zoneNote } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { PAGE, usePaged } from '../activity/paging';
import { kindLabel, opensApprovals, unreadMeta } from './inbox';
import { InboxSkeleton } from './skeletons';

/** In-app messages (the bell in the app bar opens it): tap one to mark it read (or to see the trade it is about), or
 * mark them all. A trade that was waiting and has been decided says what happened. Marking read shows at once; if
 * the server says no, the message goes back to unread and a toast says why. */
export function InboxScreen() {
  const { side, cryptoBook } = useSession();
  // Each side has its own messages: the other's start the list again.
  return <Messages key={`${side}-${cryptoBook}`} />;
}

function Messages() {
  const nav = useNav();
  const inbox = useInbox();
  const fetchOlder = useCallback((before: string) => api.getInbox({ limit: PAGE, before }), []);
  const paged = usePaged(inbox, fetchOlder);
  const { run } = useRun();
  const refresh = usePullToRefresh(() => void inbox.refresh(), inbox.refreshing);
  // Marked read here: older pages aren't refetched, so remember it.
  const [readHere, setReadHere] = useState<string[]>([]);

  const isRead = (m: InboxMessage) => m.read || readHere.includes(m.id);
  const unread = paged.items?.filter((m) => !isRead(m)).length ?? 0;

  const markRead = async (ids: string[], call: () => Promise<unknown>) => {
    const done = await run(call, { invalidates: ['inbox'] });
    if (done !== undefined) setReadHere((had) => [...had, ...ids]);
  };
  const markOne = (m: InboxMessage) => markRead([m.id], () => api.markRead(m.id));
  const open = (m: InboxMessage) => {
    if (!isRead(m)) void markOne(m);
    // A recurring stock buy waits on its own screen, with its Approve and Skip.
    nav.push(m.kind === 'stock_recurring_waiting' ? { name: 'stockRecurring' } : { name: 'approvals' });
  };
  const markAll = () => {
    const ids = (paged.items ?? []).filter((m) => !isRead(m)).map((m) => m.id);
    void markRead(ids, api.markAllRead);
  };

  return (
    <ScreenFrame
      title="Inbox"
      refresh={refresh}
      headerRight={unread > 0 ? <TextButton label="Mark all read" icon="check" onPress={markAll} haptic="select" /> : undefined}
    >
      <SidePicker />
      <Section n="01" title="Messages" meta={paged.items ? <Meta led={<Dot unread={unread > 0} />}>{unreadMeta(unread)}</Meta> : undefined}>
        <Loaded q={inbox} label="Loading messages" skeleton={<InboxSkeleton />}>
          {() => {
            const items = paged.items ?? [];
            if (items.length === 0) {
              return (
                <Empty
                  icon="bell"
                  title="No messages yet"
                  body="Trades made for you, approvals waiting, pauses and finished transfers show up here."
                />
              );
            }
            return (
              <>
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
                  <Button label="Load older messages" onPress={() => void paged.loadMore()} loading={paged.loadingMore} style={styles.gap16} />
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

/** Unread: a filled ink dot (a notice, so ink, never orange). Read: an empty ring. */
function Dot({ unread }: { unread: boolean }) {
  return <View style={[styles.dot, unread ? styles.dotOn : styles.dotOff]} />;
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
      <View style={styles.dotCol}>
        <Dot unread={!read} />
      </View>
      <View style={styles.grow}>
        <View style={styles.head}>
          <Text style={[text.label, !read && text.labelStrong]}>{kindLabel(message.kind)}</Text>
          <Text style={[text.label, styles.time]}>{formatWhen(message.at)}</Text>
        </View>
        <Text style={[text.name, styles.gap4, read && styles.readTitle]}>{message.title}</Text>
        <Text style={[text.body, styles.gap4]}>{message.body}</Text>
        {onOpen ? (
          <Text style={[text.fine, styles.gap4, styles.hint]}>Open to approve or skip it</Text>
        ) : !read ? (
          <Text style={[text.fine, styles.gap4]}>Tap to mark read</Text>
        ) : null}
      </View>
      {onOpen ? (
        <View style={styles.chevron}>
          <Icon name="chevron" color={color.ink2} size={20} />
        </View>
      ) : null}
    </>
  );
  const style = [styles.row, !first && styles.rule];
  if (read && !onOpen) return <View style={style}>{body}</View>;
  return (
    <Tap
      onPress={onOpen ?? onRead}
      feedback="highlight"
      insetRing
      accessibilityRole="button"
      accessibilityLabel={`${read ? '' : 'Unread: '}${message.title}. ${message.body}. ${onOpen ? 'Open approvals' : 'Mark read'}`}
      style={style}
    >
      {body}
    </Tap>
  );
}

const styles = StyleSheet.create({
  list: { overflow: 'hidden' },
  row: { paddingHorizontal: 16, paddingVertical: 16, flexDirection: 'row', gap: 12 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  dotCol: { width: 8, paddingTop: 4 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  dotOn: { backgroundColor: color.ink },
  dotOff: { borderWidth: 1.5, borderColor: color.ink2 },
  grow: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  time: { fontVariant: ['tabular-nums'] },
  readTitle: { color: color.ink2 },
  hint: { color: color.ink },
  chevron: { alignSelf: 'center' },
  gap4: { marginTop: 4 },
  gap16: { marginTop: 16 },
  end: { marginTop: 16, textAlign: 'center' },
});
