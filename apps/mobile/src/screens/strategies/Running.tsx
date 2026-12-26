import type { StockSubscription } from '@osprey/shared';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { inBook, type Book } from '../../api/client';
import { POLL, useApi, useRun, type ApiKey, type ApiQuery } from '../../api/hooks';
import { useOpenOnSide } from '../../components/AppBar';
import { Icon } from '../../components/Icon';
import { ModeBar } from '../../components/ModeBar';
import { PermissionWarning } from '../../components/PermissionWarning';
import { runnableOf, subscriptionStatus } from '../../components/StrategiesCard';
import { Button, Card, ErrorBox, Led, Meta, Section, Tap } from '../../components/ui';
import { formatSignedUsd, formatUsd, readsAsLoss } from '../../lib/format';
import { PLACE_NAME, stockPlaceName } from '../../lib/places';
import { runState, runText, type RunState } from '../../lib/runState';
import { useNav } from '../../nav/nav';
import type { Route } from '../../nav/routes';
import { useCryptoBooks, useSession } from '../../state/session';
import { color, text } from '../../theme';
import { automationRunnables } from '../home/AutomationsCard';
import { RowsSkeleton } from '../home/skeletons';
import { describeBuy, describeSchedule, localOffsetMinutes } from '../trade/schedule';
import { describeStockBuy, describeStockSchedule } from '../trade/stockSchedule';
import { stocksBlocked } from '../trade/stocks';
import { ruleBuys } from './logic';
import { shared } from './parts';
import { runStatusText } from './stockMixes';
import { ruleRowValue, ruleStatusText } from './stockRules';

// Everything that trades for you, in every account, in one list: strategies, stock mixes, rules and recurring buys, each
// with its account's name. It is the same list whichever account the app shows; tapping one opens it in its own.

type Mode = StockSubscription['mode'];
type RowValue = { top: string | null; bottom: string; loss: boolean };
type Item = {
  key: string;
  name: string;
  /** "Rule", "Recurring buy"; none for a strategy or a mix. */
  kind?: string;
  place: string;
  status: string;
  light: 'on' | 'wait' | 'off';
  value?: RowValue;
  mode: Mode;
  onMode?: (mode: Mode) => Promise<unknown>;
  onPress: () => void;
};
/** One account's part of the list. `used`: there is such an account. */
type Part = { used: boolean; items: Item[]; queries: ApiQuery<unknown>[]; loading: boolean; needsPermission: boolean };

const AFTER_RULE: ApiKey[] = ['rules', 'activity', 'approvals'];
const AFTER_STOCK: ApiKey[] = ['stockSubscriptions', 'stockRules', 'stockRebalances', 'stocks', 'activity', 'inbox'];

const light = (s: RunState): Item['light'] => (s === 'running' ? 'on' : s === 'needsPermission' ? 'wait' : 'off');

/** A value and its change on the money put in. */
function gain(value: number | null, put: number): RowValue {
  if (value === null) return { top: formatUsd(put), bottom: 'put in', loss: false };
  const change = formatSignedUsd(value - put);
  return { top: formatUsd(value), bottom: change, loss: readsAsLoss(change) };
}

/** What runs in one crypto account (a wallet on Base, a Coinbase, or the paper account's crypto). `on`: read it. */
function useCryptoPart(book: Book, on: boolean, place: string): Part {
  const openOnSide = useOpenOnSide();
  const { run } = useRun();
  const key = <K extends ApiKey>(k: K) => (on ? k : null);
  // Polled: a loss limit can pause things in an account the app doesn't show, and only the shown one's inbox is watched.
  const live = { book, pollMs: POLL.me };
  const me = useApi(key('me'), api.getMe, live);
  const subs = useApi(key('subscriptions'), api.getSubscriptions, live);
  const strategies = useApi(key('strategies'), api.getStrategies, { book });
  const permission = useApi(key('permission'), api.getPermission, { book });
  const rules = useApi(key('rules'), api.getRules, live);
  const recurring = useApi(key('recurring'), api.getRecurring, live);
  const paused = me.data?.pause.paused ?? false;
  const open = (route: Route) => () => void openOnSide(route, 'crypto', book === 'coinbase' ? 'coinbase' : 'real');

  const strategyRuns = (subs.data ?? []).map((s) => runnableOf(s, strategies.data));
  const ruleRuns = automationRunnables(rules.data ?? [], []);
  const buyRuns = automationRunnables([], recurring.data ?? []);
  const items: Item[] = [
    ...(subs.data ?? []).map((s, i): Item => ({
      key: `${book}:${s.id}`,
      name: s.name,
      place,
      status: subscriptionStatus(s, paused, strategies.data, permission.data),
      light: light(runState(strategyRuns[i], paused, permission.data)),
      value: gain(s.sleeve.valueUsd, s.allocationUsd),
      mode: s.mode,
      onMode: (mode) => run(() => inBook(book, () => api.updateSubscription(s.id, { mode })), { invalidates: ['subscriptions', 'activity'] }),
      onPress: open({ name: 'subscription', id: s.id }),
    })),
    ...(rules.data ?? []).map((r, i): Item => ({
      key: `${book}:${r.id}`,
      name: r.name,
      kind: 'Rule',
      place,
      status: runText(ruleRuns[i], paused, permission.data),
      light: light(runState(ruleRuns[i], paused, permission.data)),
      mode: r.mode,
      onMode: (mode) => run(() => inBook(book, () => api.updateRule(r.id, { mode })), { invalidates: AFTER_RULE }),
      onPress: open({ name: 'rule', id: r.id }),
    })),
    ...(recurring.data ?? []).map((b, i): Item => ({
      key: `${book}:${b.id}`,
      name: describeBuy(b),
      kind: 'Recurring buy',
      place,
      status: runState(buyRuns[i], paused, permission.data) === 'running' ? describeSchedule(b, localOffsetMinutes()) : runText(buyRuns[i], paused, permission.data),
      light: light(runState(buyRuns[i], paused, permission.data)),
      mode: b.mode,
      onPress: open({ name: 'recurring' }),
    })),
  ];
  const queries = [me, subs, strategies, permission, rules, recurring];
  return {
    used: on,
    items,
    queries,
    loading: on && [subs, rules, recurring].some((q) => q.loading),
    needsPermission: [...strategyRuns, ...ruleRuns, ...buyRuns].some((x) => runState(x, paused, permission.data) === 'needsPermission'),
  };
}

/** What runs in the stock account. Nothing to read while stocks aren't set up. */
function useStockPart(book: Book, place: (broker: string | undefined) => string): Part {
  const openOnSide = useOpenOnSide();
  const { run } = useRun();
  const account = useApi('stocks', api.getStockAccount, { book, pollMs: POLL.account });
  const on = account.data !== undefined;
  const key = <K extends ApiKey>(k: K) => (on ? k : null);
  const me = useApi('me', api.getMe, { book, pollMs: POLL.me });
  const mixes = useApi(key('stockSubscriptions'), api.getStockSubscriptions, { book, pollMs: POLL.account });
  const rules = useApi(key('stockRules'), api.getStockRules, { book, pollMs: POLL.account });
  const recurring = useApi(key('stockRecurring'), api.getStockRecurring, { book, pollMs: POLL.account });
  const rebalances = useApi(key('stockRebalances'), () => api.getStockRebalances(), { book, pollMs: POLL.stockRebalances });
  const allPaused = me.data?.pause.paused ?? false;
  const placing = new Set(rebalances.data?.filter((r) => r.status === 'placing').map((r) => r.subscriptionId));
  const open = (route: Route) => () => void openOnSide(route, 'stocks');
  const broker = place(account.data?.broker);
  const lit = (status: 'active' | 'paused' | 'stopped'): Item['light'] => (status === 'active' && !allPaused ? 'on' : 'off');
  const items: Item[] = [
    ...(mixes.data ?? []).filter((m) => m.status !== 'stopped').map((m): Item => ({
      key: `stocks:${m.id}`,
      name: m.name,
      place: broker,
      status: runStatusText(m, { allPaused, placing: placing.has(m.id) }),
      light: lit(m.status),
      value: gain(m.valueUsd, m.allocationUsd),
      mode: m.mode,
      onMode: (mode) => run(() => inBook(book, () => api.updateStockMix(m.id, { mode })), { invalidates: AFTER_STOCK }),
      onPress: open({ name: 'stockRun', id: m.id }),
    })),
    ...(rules.data ?? []).filter((r) => r.status !== 'stopped').map((r): Item => ({
      key: `stocks:${r.id}`,
      name: r.name,
      kind: 'Rule',
      place: broker,
      status: ruleStatusText(r, { allPaused, placing: placing.has(r.id) }),
      light: lit(r.status),
      value: ruleRowValue(r, ruleBuys(r.template)),
      mode: r.mode,
      onMode: (mode) => run(() => inBook(book, () => api.updateStockRule(r.id, { mode })), { invalidates: AFTER_STOCK }),
      onPress: open({ name: 'stockRule', id: r.id }),
    })),
    ...(recurring.data ?? []).map((b): Item => ({
      key: `stocks:${b.id}`,
      name: describeStockBuy(b),
      kind: 'Recurring buy',
      place: broker,
      status: b.status === 'paused' ? 'Paused' : allPaused ? 'Paused with everything' : describeStockSchedule(b),
      light: lit(b.status),
      mode: b.mode,
      onPress: open({ name: 'stockRecurring' }),
    })),
  ];
  // "Not switched on yet" isn't a failure: there is just nothing there.
  const used = !stocksBlocked(account.error);
  const queries = used ? [account, mixes, rules, recurring] : [];
  return { used, items, queries, loading: used && (account.loading || (on && [mixes, rules, recurring].some((q) => q.loading))), needsPermission: false };
}

/** Everything that runs for you, everywhere. */
export function useRunning() {
  const { paper, side, cryptoBook } = useSession();
  const books = useCryptoBooks();
  const paperCrypto = useCryptoPart('paper', paper, 'Crypto');
  const base = useCryptoPart('real', books.includes('real'), PLACE_NAME.real);
  const coinbase = useCryptoPart('coinbase', books.includes('coinbase'), PLACE_NAME.coinbase);
  const stocks = useStockPart(paper ? 'paper' : 'own', paper ? () => 'Stocks' : stockPlaceName);
  const shown: Part = side === 'stocks' ? stocks : paper ? paperCrypto : cryptoBook === 'coinbase' ? coinbase : base;
  const parts = paper ? [paperCrypto, stocks] : [base, coinbase, stocks];
  // The account on screen first.
  const ordered = [shown, ...parts.filter((p) => p !== shown)];
  const queries = parts.flatMap((p) => p.queries);
  return {
    items: ordered.flatMap((p) => p.items),
    /** Accounts there are to name: with one, the rows don't. */
    places: parts.filter((p) => p.used).length,
    loading: parts.some((p) => p.loading),
    failed: queries.filter((q) => q.error && q.data === undefined),
    needsPermission: shown.needsPermission,
    refresh: () => queries.forEach((q) => void q.refresh()),
    refreshing: queries.some((q) => q.refreshing),
  };
}

export type RunningList = ReturnType<typeof useRunning>;

/** "3 of 4 running". */
export const runningMeta = (items: readonly Pick<Item, 'light'>[]): string => `${items.filter((i) => i.light === 'on').length} of ${items.length} running`;

/** The list, at the top of Strategies on both sides. `waiting`: stock trades that wait for your OK. */
export function Running({ n, list, waiting = 0, quiet = false }: { n: string; list: RunningList; waiting?: number; quiet?: boolean }) {
  const { paper } = useSession();
  const nav = useNav();
  const { items } = list;
  const first = list.loading && items.length === 0;
  return (
    <Section n={n} title="Running" meta={items.length ? <Meta led={<Led on={items.some((i) => i.light === 'on')} />}>{runningMeta(items)}</Meta> : undefined}>
      {list.failed.length && !quiet ? (
        <View style={styles.below}>
          <ErrorBox error={items.length ? "Some of what you run didn't load." : (list.failed[0].error ?? '')} onRetry={() => list.failed.forEach((q) => void q.refresh())} retrying={list.failed.some((q) => q.refreshing)} />
        </View>
      ) : null}
      {first ? (
        <RowsSkeleton label="Loading what you run" rows={1} rowHeight={64} />
      ) : items.length ? (
        <Card style={styles.clip}>
          {items.map((item, i) => (
            <RunRow key={item.key} item={item} first={i === 0} named={list.places > 1} />
          ))}
        </Card>
      ) : list.failed.length ? null : (
        <Card padded>
          <Text style={text.name}>Nothing running yet</Text>
          <Text style={[text.body, shared.gap4]}>
            Pick a strategy below to run it with {paper ? 'paper' : 'real'} money. You choose {paper ? '' : 'the account, '}how much and how it trades.
          </Text>
        </Card>
      )}
      {list.needsPermission ? <PermissionWarning /> : null}
      {waiting ? (
        <Button label={`Review ${waiting === 1 ? 'the trade' : `${waiting} waiting trades`}`} variant="secondary" onPress={() => nav.push({ name: 'approvals' })} style={shared.gap8} />
      ) : null}
    </Section>
  );
}

/** One of them: a light (orange while it trades), its name, its account and status, and its value and change. */
function RunRow({ item, first, named }: { item: Item; first: boolean; named: boolean }) {
  const { name, value } = item;
  const where = [named ? item.place : null, item.kind].filter(Boolean).join(' · ');
  return (
    <View style={!first && styles.rule}>
      <Tap
        onPress={item.onPress}
        feedback="highlight"
        insetRing
        accessibilityRole="button"
        accessibilityLabel={[name, where, item.status, value?.top, value?.bottom].filter(Boolean).join(', ')}
        style={styles.row}
      >
        <View style={styles.led}>
          <Led on={item.light !== 'off'} tint={item.light === 'on' ? color.accent : color.mustard} />
        </View>
        <View style={shared.grow}>
          <Text style={text.name} numberOfLines={1}>
            {name}
          </Text>
          {where ? <Text style={[text.label, shared.ink, shared.gap4]}>{where}</Text> : null}
          <Text style={[text.fine, shared.gap4]} numberOfLines={2}>
            {item.status}
          </Text>
        </View>
        {value ? (
          <View style={styles.right}>
            {value.top !== null ? <Text style={text.number}>{value.top}</Text> : null}
            <Text style={[text.readout, value.top !== null && shared.gap4, value.loss && shared.loss]}>{value.bottom}</Text>
          </View>
        ) : null}
        <Icon name="chevron" color={color.ink2} size={20} />
      </Tap>
      {item.onMode ? <ModeBar mode={item.mode} name={name} onChange={item.onMode} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  below: { marginBottom: 8 },
  clip: { overflow: 'hidden' },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  row: { minHeight: 64, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  led: { width: 8, alignItems: 'center' },
  right: { alignItems: 'flex-end' },
});
