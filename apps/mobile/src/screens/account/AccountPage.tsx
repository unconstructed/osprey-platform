import { Children, cloneElement, useState, type ReactElement, type ReactNode } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';

import type { Trades } from '@osprey/shared';

import type { ApiQuery } from '../../api/hooks';
import { Icon } from '../../components/Icon';
import { Sheet } from '../../components/Sheet';
import { Button, Card, Label, Loaded, MoneyText, Row, Section, Skeleton, Tap } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { color, font, radius, shadow, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { brokerSite, transferText, transferTitle, type HistoryLine } from './accounts';

// The parts every account page is made of (Osprey, its Stocks and Crypto, a connected broker; owner, 2026-12-26: "i should be able to
// tap on the accounts and open them for more details, deposits, withdrawals"): the dark card with what is in it and its
// Deposit and Withdraw, what you own there, and its history.

const KINDS: Record<Trades, string> = { crypto: 'Crypto', stocks: 'Stocks' };

/** An account's square mark: its letters ("CB"), or the picture for crypto or stocks. */
export function AccountMark({ letters, kind }: { letters?: string; kind?: Trades }) {
  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.mark}>
      {kind ? <Icon name={kind} color={color.ink} size={18} strokeWidth={2} /> : <Text style={styles.markText}>{letters}</Text>}
    </View>
  );
}

/** What an account trades, as small tags: Crypto, Stocks. */
export function TradeTags({ trades }: { trades: readonly Trades[] }) {
  return trades.map((t) => (
    <View key={t} style={styles.tag}>
      <Text style={styles.tagText}>{KINDS[t]}</Text>
    </View>
  ));
}

/** What is in the account, and its two buttons (`actions`). `total` undefined: still loading; null: not known. */
export function AccountCard({ name, total, cash, invested, actions }: { name: string; total: number | null | undefined; cash?: number; invested?: number | null; actions?: ReactNode }) {
  return (
    <View style={styles.dark}>
      <Label title={name} dark />
      <View style={styles.total}>
        {total === undefined ? <Skeleton width={160} height={36} radius={radius.inner} dark /> : <MoneyText value={total} format={formatUsd} style={styles.big} numberOfLines={1} />}
      </View>
      <View style={styles.parts}>
        <Part label="Cash" usd={cash} />
        <Part label="Invested" usd={invested ?? undefined} />
      </View>
      {actions ? <View style={styles.actions}>{actions}</View> : null}
    </View>
  );
}

function Part({ label, usd }: { label: string; usd: number | undefined }) {
  return (
    <Text style={styles.part}>
      {label} <Text style={styles.partValue}>{usd === undefined ? '—' : formatUsd(usd)}</Text>
    </Text>
  );
}

/** One place money can go to or come from: `go` opens our own page for it; `broker` moves it itself, on its own site. */
export type MoneyWay = { kind: Trades; detail: string } & ({ go: (out: boolean) => void } | { broker: string });

/** Deposit and Withdraw, side by side. More than one way: a sheet asks which, crypto or stocks. At a broker Osprey can't
 * move money, so the sheet says how, then opens its site. `quiet`: neither is the screen's main action. */
export function MoveMoney({ ways, quiet = false }: { ways: readonly MoneyWay[]; quiet?: boolean }) {
  const [shown, setShown] = useState(false);
  // Both keep their words while the sheet slides away.
  const [out, setOut] = useState(false);
  const [broker, setBroker] = useState<string | null>(null);
  const only = ways.length === 1 ? ways[0] : null;
  const away = only && 'broker' in only ? only.broker : null;
  const site = broker ? brokerSite(broker) : undefined;

  const pick = (way: MoneyWay, isOut: boolean) => {
    if ('broker' in way) return setBroker(way.broker);
    setShown(false);
    way.go(isOut);
  };
  const start = (isOut: boolean) => {
    if (only && 'go' in only) return only.go(isOut);
    setOut(isOut);
    setBroker(away);
    setShown(true);
  };
  const key = (label: string, isOut: boolean) => (
    <Button
      label={away ? `${label} ↗` : label}
      accessibilityLabel={away ? `${label}, at ${away}` : label}
      variant={isOut || quiet ? 'dark' : 'primary'}
      onPress={() => start(isOut)}
      style={styles.grow}
    />
  );
  return (
    <>
      {key('Deposit', false)}
      {key('Withdraw', true)}
      <Sheet
        visible={shown}
        onClose={() => setShown(false)}
        kind="confirm"
        title={broker ? transferTitle(broker, out) : out ? 'Withdraw from' : 'Deposit to'}
        footer={
          site ? (
            <Button
              label={`Open ${broker}`}
              variant="primary"
              icon="external"
              onPress={() => {
                void Linking.openURL(site);
                setShown(false);
              }}
            />
          ) : undefined
        }
      >
        {broker ? (
          <Text style={text.body}>{transferText(broker, out)}</Text>
        ) : (
          <Rows>
            {ways.map((w) => (
              <Row key={w.kind} mark={<AccountMark kind={w.kind} />} label={KINDS[w.kind]} detail={w.detail} onPress={() => pick(w, out)} />
            ))}
          </Rows>
        )}
      </Sheet>
    </>
  );
}

/** Deposit and Withdraw for one account at a broker. */
export const MoveMoneyAt = ({ broker }: { broker: string }) => <MoveMoney ways={[{ kind: 'stocks', detail: '', broker }]} />;

/** "What you own": the rows, or that there is nothing yet. */
export function OwnedSection({ n, children, empty }: { n: string; children: ReactNode[]; empty: string }) {
  return (
    <Section n={n} title="What you own">
      <Card style={styles.clip}>{children.length ? children : <Row first label={empty} />}</Card>
    </Section>
  );
}

/** Rows in a card, some of which may not show: the first that does has no rule above it. Nothing without a row. */
export function Rows({ children }: { children: ReactNode }) {
  const rows = Children.toArray(children) as ReactElement<{ first?: boolean }>[];
  return rows.length ? <Card style={styles.clip}>{rows.map((row, i) => cloneElement(row, { first: i === 0 }))}</Card> : null;
}

/** "This account": its switches and links, one row each. Nothing without a row. */
export function ThisAccount({ n, children }: { n: string; children: ReactNode }) {
  return Children.toArray(children).length ? (
    <Section n={n} title="This account">
      <Rows>{children}</Rows>
    </Section>
  ) : null;
}

const SHOWN = 5;

/** An account's history, the newest five first. */
export function HistorySection<T>({ n, q, lines, meta }: { n: string; q: ApiQuery<T>; lines: (data: T) => HistoryLine[]; meta?: ReactNode }) {
  const [all, setAll] = useState(false);
  return (
    <Section n={n} title="History" meta={meta}>
      <Loaded q={q} label="Loading its history" skeleton={<RowsSkeleton label="Loading its history" rows={3} />}>
        {(data) => {
          const every = lines(data);
          return (
            <Card style={styles.clip}>
              {every.length === 0 ? <Row first label="Nothing yet" /> : null}
              {(all ? every : every.slice(0, SHOWN)).map((l, i) => (
                <Row key={l.id} first={i === 0} label={l.title} detail={l.detail} value={l.value} />
              ))}
              {every.length > SHOWN ? (
                <Tap onPress={() => setAll((a) => !a)} feedback="highlight" insetRing accessibilityRole="button" style={styles.all}>
                  <Text style={text.name}>{all ? 'Show less' : 'See all'}</Text>
                </Tap>
              ) : null}
            </Card>
          );
        }}
      </Loaded>
    </Section>
  );
}

const styles = StyleSheet.create({
  mark: { width: 40, height: 40, borderRadius: radius.key, borderWidth: 1, borderColor: color.borderSubtle, backgroundColor: color.canvas, alignItems: 'center', justifyContent: 'center' },
  tag: { height: 24, paddingHorizontal: 6, borderRadius: radius.sm, borderWidth: 1, borderColor: color.ink, justifyContent: 'center' },
  tagText: { fontFamily: font.monoMedium, fontSize: 12, lineHeight: 16, color: color.ink },
  markText: { fontFamily: font.monoMedium, fontSize: 13, lineHeight: 16, color: color.ink },
  dark: { marginTop: 24, padding: 16, borderRadius: radius.card, backgroundColor: color.display, boxShadow: shadow.displayEdge },
  total: { height: 48, marginTop: 4, justifyContent: 'center' },
  big: { fontFamily: font.light, fontSize: 39, lineHeight: 48, letterSpacing: -1, color: color.onDisplay },
  parts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 24, marginTop: 4 },
  part: { fontFamily: font.mono, fontSize: 13, lineHeight: 20, color: color.onDisplay2 },
  partValue: { fontFamily: font.monoMedium, color: color.onDisplay, fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', gap: 8, marginTop: 16 },
  grow: { flex: 1 },
  clip: { overflow: 'hidden' },
  all: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderTopWidth: 1, borderTopColor: color.line },
});
