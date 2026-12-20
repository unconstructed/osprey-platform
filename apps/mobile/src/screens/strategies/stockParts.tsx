import type { StockLevels, StockProfile, StockQuote, StockTest, StockTestResult } from '@osprey/shared';
import { useId, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi } from '../../api/hooks';
import { SearchField } from '../../components/Field';
import { Icon } from '../../components/Icon';
import { TwoLineChart } from '../../components/TwoLineChart';
import { Button, Card, Empty, Led, Loaded, Row } from '../../components/ui';
import { formatPrice } from '../../lib/format';
import { color, radius, shadow, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { accessNote, splitPopular, unlocksAt } from '../trade/access';
import { stocksAreOff } from '../trade/stocks';
import { StocksOff } from '../trade/StocksPanel';
import { MeasureTable, shared } from './parts';
import { type CellTone, doubleCostsText, hasPowerTools, nearbyView, rangeText } from './powerTools';
import { beforeTestText, chartLabel, shortSpanText, subjectName, testCostText, testText, type TestState, type TestSubject } from './stockMixes';

// Pieces Your own stock mix's builder (StockBuildScreen) and the stock rule form (StockRuleNewScreen) share: the stock
// search and Test it first's card, worded for a mix or a rule.

/** How often a test still waiting or running is asked about again. */
export const TEST_POLL_MS = 2_500;
export const TESTING = 'Testing on real past prices… about a minute.';

/**
 * The stock search (funds first before anything is typed): tap one to add it. `whyNot` says why one can't be added
 * (in already, or full). With `locks` (a mix's holdings, a rule's buys), one your access doesn't allow yet says where
 * it unlocks, in step 3's words, and can't be added; selling is never locked, so a rule that only sells passes false.
 */
export function StockSearch({
  whyNot,
  locks,
  profile,
  guide,
  onAdd,
  footnote,
}: {
  whyNot: (symbol: string) => string | null;
  locks: boolean;
  profile?: StockProfile;
  guide?: StockLevels;
  onAdd: (q: StockQuote) => void;
  footnote: string;
}) {
  const searchId = useId();
  const [query, setQuery] = useState('');
  const trimmed = query.trim();
  const found = useApi(`stockSearch:${trimmed.toUpperCase()}`, () => api.searchStocks(trimmed));
  if (stocksAreOff(found.error)) return <StocksOff />;
  const access = locks && profile && guide ? { profile, guide } : null;
  return (
    <>
      <SearchField label="Find a fund or stock" nativeID={`search${searchId}`} value={query} onChangeText={setQuery} placeholder="Name or symbol, like BND or Apple" />
      <View style={shared.gap8}>
        <Loaded q={found} skeleton={<RowsSkeleton label="Searching" rows={3} />}>
          {(list) => {
            if (!list.length) {
              return <Empty title={`No matches for “${trimmed}”`} body="Try a symbol like BND or a name like Vanguard." action={{ label: 'Clear search', onPress: () => setQuery(''), variant: 'ghost' }} />;
            }
            const groups = trimmed
              ? [{ heading: null, list }]
              : [
                  { heading: 'Funds', list: splitPopular(list).funds },
                  { heading: 'Stocks', list: splitPopular(list).stocks },
                ].filter((g) => g.list.length > 0);
            const note = access ? accessNote(access.profile, access.guide, list.map((q) => q.kind)) : null;
            return (
              <>
                <Card style={styles.clip}>
                  {groups.map((g, gi) => (
                    <View key={g.heading ?? 'found'} style={gi > 0 ? styles.group : null}>
                      {g.heading ? <Text style={[text.label, styles.listHead]}>{g.heading}</Text> : null}
                      {g.list.map((q, i) => {
                        const why = (access ? unlocksAt(q.kind, access.profile, access.guide) : null) ?? whyNot(q.symbol);
                        return (
                          <Row
                            key={q.symbol}
                            first={!g.heading && i === 0}
                            label={q.name}
                            detail={why ? `${q.symbol} · ${why}` : `${q.symbol} · Tap to add`}
                            value={q.price !== null ? formatPrice(q.price) : '—'}
                            onPress={why ? undefined : () => onAdd(q)}
                            chevron={false}
                            right={why ? undefined : <Icon name="plus" color={color.ink} size={20} />}
                          />
                        );
                      })}
                    </View>
                  ))}
                </Card>
                {note ? (
                  <View style={styles.lockNote}>
                    <Text style={[text.fine, shared.ink]}>{note}</Text>
                  </View>
                ) : null}
              </>
            );
          }}
        </Loaded>
      </View>
      <Text style={[text.fine, shared.gap8]}>{footnote}</Text>
    </>
  );
}

/**
 * Test it first: what it does before it runs, the wait, then the result (hypothetical, on past prices) against the
 * S&P 500, or why it couldn't run. A test of other settings is marked out of date. `subject`: a mix or a rule.
 */
export function TestCard({
  test,
  state,
  subject,
  loadError,
  onRetry,
  retryProblem,
  busy,
}: {
  test: Pick<StockTest, 'status' | 'result' | 'error'> | undefined;
  state: TestState;
  subject: TestSubject;
  loadError?: string;
  onRetry: () => void;
  retryProblem: string | null;
  busy: boolean;
}) {
  const what = subject === 'mix' ? 'your mix' : 'this rule';
  if (state === 'none' || !test) {
    return (
      <Card padded>
        <Text style={text.body}>{loadError ? `Can’t load the test: ${loadError}` : beforeTestText(subject)}</Text>
      </Card>
    );
  }
  if (state === 'testing') {
    return (
      <Card padded>
        <View style={shared.head} accessibilityLiveRegion="polite">
          <Led on blink tint={color.ink} />
          <Text style={[text.body, shared.ink, shared.grow]}>{TESTING}</Text>
        </View>
        <Text style={[text.fine, shared.gap8]}>{`Changing ${what} now makes this test out of date.`}</Text>
      </Card>
    );
  }
  const r = test.status === 'done' ? test.result : null;
  const words = r ? testText(r, subject) : null;
  const name = subjectName(subject);
  return (
    <Card padded>
      {state === 'stale' ? (
        <View style={[shared.head, styles.bottom8]}>
          <Led on still tint={color.mustard} />
          <Text style={[text.body, shared.ink, shared.grow]}>Out of date: test again</Text>
        </View>
      ) : null}
      <View style={state === 'stale' ? styles.faded : undefined}>
        {r && words ? (
          <>
            <Text style={text.fine}>{words.caption}</Text>
            <TwoLineChart points={r.points} startUsd={r.startUsd} label={chartLabel(r, name)} mixName={name} style={shared.gap16} />
            <MeasureTable rows={words.rows} name={name} style={shared.gap16} />
            {words.short ? <Text style={[text.fine, shared.gap8]}>{words.short}</Text> : null}
            {shortSpanText(r.years, subject) ? <Text style={[text.body, shared.gap8, shared.ink]}>{shortSpanText(r.years, subject)}</Text> : null}
            <Text style={[text.fine, shared.gap8]}>{testCostText(r)}</Text>
            {hasPowerTools(r) ? <DeeperLook r={r} subject={subject === 'mix' ? 'mix' : 'rule'} /> : null}
          </>
        ) : test.status === 'failed' ? (
          <>
            <Text style={[text.body, shared.ink]}>{test.error ?? 'The test didn’t finish. Try again.'}</Text>
            {state === 'failed' ? <Text style={[text.fine, shared.gap8]}>{`You can still start ${subject === 'mix' ? 'this mix' : 'this rule'}, or change it and test again.`}</Text> : null}
          </>
        ) : (
          <Text style={text.body}>{TESTING}</Text>
        )}
      </View>
      {state === 'failed' ? <Button label="Test it again" variant="ghost" onPress={onRetry} loading={busy} disabledReason={retryProblem} style={shared.gap8} /> : null}
    </Card>
  );
}

/**
 * Test it first's power tools, folded away until asked for: the range of outcomes, "what if trading costs twice as
 * much?" and the nearby settings (docs/power-user-tools.md).
 */
function DeeperLook({ r, subject }: { r: StockTestResult; subject: 'mix' | 'rule' }) {
  const [open, setOpen] = useState(false);
  const [doubled, setDoubled] = useState(false);
  const range = rangeText(r);
  const fees = doubleCostsText(r, subject);
  const near = nearbyView(r);
  return (
    <View style={[shared.gap16, styles.deeper]}>
      <Button label={open ? 'Hide the deeper look' : 'Deeper look'} variant="ghost" fit onPress={() => setOpen(!open)} toggledOn={open} onVariant="ink" />
      {open ? (
        <View style={shared.stack}>
          {range ? (
            <View>
              <Text style={[text.label, styles.bottom8]}>Range of outcomes</Text>
              {range.rows.map((row) => (
                <View key={row.label} style={[shared.between, styles.line]} accessible accessibilityLabel={`${row.label}: ${row.value}`}>
                  <Text style={text.fine}>{row.label}</Text>
                  <Text style={[text.number, shared.ink]}>{row.value}</Text>
                </View>
              ))}
              <Text style={[text.fine, shared.gap8]}>{range.bump}</Text>
              <Text style={[text.fine, shared.gap4]}>{range.how}</Text>
            </View>
          ) : null}
          {fees ? (
            <View>
              <Button label="What if trading costs twice as much?" variant="ghost" onPress={() => setDoubled(!doubled)} toggledOn={doubled} onVariant="ink" accessibilityLabel={`What if trading costs twice as much? ${doubled ? 'On' : 'Off'}`} />
              {doubled ? (
                <View style={shared.gap8}>
                  <View style={[styles.line, shared.between]} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                    <View style={shared.grow} />
                    <Text style={[text.small, styles.col]}>Now</Text>
                    <Text style={[text.small, styles.col, shared.ink]}>Doubled</Text>
                  </View>
                  {fees.rows.map((row) => (
                    <View key={row.label} style={[styles.line, shared.between]} accessible accessibilityLabel={`${row.label}: now ${row.now}, at double costs ${row.doubled}`}>
                      <Text style={[text.fine, shared.grow]}>{row.label}</Text>
                      <Text style={[text.number, styles.col, styles.dim]}>{row.now}</Text>
                      <Text style={[text.number, styles.col, shared.ink]}>{row.doubled}</Text>
                    </View>
                  ))}
                  <Text style={[text.fine, shared.gap8]}>{fees.line}</Text>
                  {fees.warning ? <Text style={[text.body, shared.gap4, shared.loss]}>{fees.warning}</Text> : null}
                </View>
              ) : null}
            </View>
          ) : null}
          {near ? (
            <View>
              <Text style={[text.label, styles.bottom8]}>Nearby settings</Text>
              <Text style={[text.body, near.tone === 'bad' ? shared.loss : shared.ink]}>{near.verdict}</Text>
              {near.grid ? (
                <View style={shared.gap8}>
                  {near.grid.colLabel ? <Text style={[text.fine, styles.colHead]}>{`${near.grid.colLabel} →`}</Text> : null}
                  {near.grid.colHeads.length ? (
                    <View style={styles.gridRow} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                      <View style={styles.rowHead} />
                      {near.grid.colHeads.map((h) => (
                        <Text key={h} style={[text.small, styles.gridCell]}>{h}</Text>
                      ))}
                    </View>
                  ) : null}
                  {near.grid.cells.map((cells, i) => (
                    <View key={near.grid?.rowHeads[i]} style={styles.gridRow}>
                      <Text style={[text.small, styles.rowHead]}>{`${near.grid?.rowLabel} ${near.grid?.rowHeads[i]}`}</Text>
                      {cells.map((c) => (
                        <View key={c.label} style={[styles.gridCell, styles.cell, TONE[c.tone]]} accessible accessibilityLabel={c.label}>
                          <Text style={[text.number, shared.ink]}>{c.text}</Text>
                        </View>
                      ))}
                    </View>
                  ))}
                </View>
              ) : null}
              {near.list.map((l) => (
                <Text key={l.text} style={[text.fine, shared.gap4, l.tone === 'lost' ? shared.loss : null]}>{l.text}</Text>
              ))}
              <Text style={[text.fine, shared.gap8]}>{near.note}</Text>
            </View>
          ) : null}
          <Text style={text.fine}>All of this is hypothetical, from past prices. It shows how sure a test can be, not what will happen.</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  deeper: { borderTopWidth: 1, borderTopColor: color.line, paddingTop: 12 },
  line: { paddingVertical: 4 },
  col: { width: 84, textAlign: 'right' },
  dim: { color: color.ink2 },
  colHead: { textAlign: 'right' },
  gridRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  rowHead: { flex: 1.4 },
  gridCell: { flex: 1, textAlign: 'center' },
  cell: { alignItems: 'center', paddingVertical: 8, borderRadius: radius.sm },
  pick: { borderWidth: 2, borderColor: color.ink },
  kept: { backgroundColor: 'rgba(141,167,161,0.35)' },
  lost: { backgroundColor: color.lossWash },
  none: { backgroundColor: color.sunk },
  clip: { overflow: 'hidden' },
  bottom8: { marginBottom: 8 },
  faded: { opacity: 0.5 },
  listHead: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  group: { borderTopWidth: 1, borderTopColor: color.line },
  lockNote: { marginTop: 8, padding: 12, borderRadius: radius.sm, backgroundColor: color.sunk, boxShadow: shadow.inset },
});

/** A nearby cell's look: the pick outlined, neighbours that keep the gain in sage, those that lose it in the loss
 * wash, and untested ones plain. */
const TONE: Record<CellTone, object> = { pick: styles.pick, kept: styles.kept, lost: styles.lost, none: styles.none };
