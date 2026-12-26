import { Children, cloneElement, useState, type ReactElement, type ReactNode } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';

import type { ApiQuery } from '../../api/hooks';
import { Sheet } from '../../components/Sheet';
import { Button, Card, Label, Loaded, MoneyText, Row, Section, Skeleton, Tap } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { color, font, radius, shadow, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { brokerSite, transferText, type HistoryLine } from './accounts';

// The parts every account page is made of (Stocks, Crypto, a connected broker; owner, 2026-12-26: "i should be able to
// tap on the accounts and open them for more details, deposits, withdrawals"): the dark card with what is in it and its
// Deposit and Withdraw, what you own there, and its history.

/** An account's square mark: "S", "CB". */
export function AccountMark({ letters }: { letters: string }) {
  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.mark}>
      <Text style={styles.markText}>{letters}</Text>
    </View>
  );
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

/** Deposit and Withdraw, side by side. `quiet`: neither is the screen's main action. `away`: they open the broker. */
export function MoveMoney({ onDeposit, onWithdraw, away, quiet = false }: { onDeposit: () => void; onWithdraw: () => void; away?: string; quiet?: boolean }) {
  const key = (label: string, onPress: () => void, main: boolean) => (
    <Button
      label={away ? `${label} ↗` : label}
      accessibilityLabel={away ? `${label}, at ${away}` : label}
      variant={main && !quiet ? 'primary' : 'dark'}
      onPress={onPress}
      style={styles.grow}
    />
  );
  return (
    <>
      {key('Deposit', onDeposit, true)}
      {key('Withdraw', onWithdraw, false)}
    </>
  );
}

/** Deposit and Withdraw for an account at a broker: Osprey can't move money there, so a sheet says how, then opens it. */
export function MoveMoneyAt({ broker }: { broker: string }) {
  const [sheet, setSheet] = useState<'in' | 'out' | null>(null);
  // Keeps its words while it slides away.
  const [out, setOut] = useState(false);
  const site = brokerSite(broker);
  const open = (which: 'in' | 'out') => {
    setOut(which === 'out');
    setSheet(which);
  };
  return (
    <>
      <MoveMoney away={broker} onDeposit={() => open('in')} onWithdraw={() => open('out')} />
      <Sheet
        visible={sheet !== null}
        onClose={() => setSheet(null)}
        kind="confirm"
        title={`${out ? 'Withdraw from' : 'Deposit to'} ${broker}`}
        footer={
          site ? (
            <Button
              label={`Open ${broker}`}
              variant="primary"
              icon="external"
              onPress={() => {
                void Linking.openURL(site);
                setSheet(null);
              }}
            />
          ) : undefined
        }
      >
        <Text style={text.body}>{transferText(broker, out)}</Text>
      </Sheet>
    </>
  );
}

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
