import type { StockLevels, StockMix, StockProfile, StockQuote, StockTest } from '@osprey/shared';
import { useEffect, useId, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun, useStockLevels, useStockMixes, useStockProfile } from '../../api/hooks';
import { Field, SearchField } from '../../components/Field';
import { Hint } from '../../components/Hint';
import { Icon } from '../../components/Icon';
import { ScreenFrame } from '../../components/ScreenFrame';
import { TwoLineChart } from '../../components/TwoLineChart';
import { Button, Card, Choice, Empty, Led, Loaded, Row, Section, Tap } from '../../components/ui';
import { formatPrice } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { color, radius, shadow, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { accessNote, splitPopular, unlocksAt } from '../trade/access';
import { stocksAreOff } from '../trade/stocks';
import { StocksOff } from '../trade/StocksPanel';
import { MeasureTable, MixBar, NumberSetting, shared } from './parts';
import { FormSkeleton } from './skeletons';
import {
  addProblem,
  BAND_PICKS,
  BAND_RANGE,
  cashLeftText,
  chartLabel,
  draftOf,
  GUARD_PICKS,
  GUARD_RANGE,
  holdingsPreview,
  lockedProblem,
  mixProblem,
  newHoldingPct,
  OWN_BAND,
  OWN_GUARD,
  OWN_STOCKS,
  PROTECT_NAMES,
  PROTECT_PICKS,
  protectionText,
  settingsOf,
  shortSpanText,
  stepPct,
  testCostText,
  testState,
  testText,
  wholeOf,
  type DraftHolding,
  type MixDraft,
} from './stockMixes';

/** How often a test still waiting or running is asked about again. */
const TEST_POLL_MS = 2_500;
const TESTING = 'Testing on real past prices… about a minute.';

/**
 * Your own stock mix's builder, empty or a "Make it mine" copy of an Osprey mix (`from`): holdings found with the
 * stock search (what your access allows), gain protection, the drop guard and the drift band. Then Test it first on
 * real past prices; Start is offered once a finished test of exactly these settings exists.
 */
export function StockBuildScreen({ from }: { from?: string }) {
  const mixes = useStockMixes();
  if (!from) return <Builder />;
  return (
    <Loaded q={mixes} label="Loading the mix" skeleton={<FormSkeleton label="Loading the mix" />}>
      {(list) => <Builder source={list.find((m) => m.slug === from)} />}
    </Loaded>
  );
}

function Builder({ source }: { source?: StockMix }) {
  const nav = useNav();
  const { run, busy } = useRun();
  const profile = useStockProfile().data;
  const guide = useStockLevels().data;
  const [draft, setDraft] = useState<MixDraft>(() => draftOf(source));
  const [testId, setTestId] = useState<string | null>(null);
  const test = useApi(testId ? `stockTest:${testId}` : null, () => api.getStockTest(testId ?? ''));

  const settings = settingsOf(draft);
  const problem = mixProblem(settings) ?? lockedProblem(draft.holdings, profile, guide);
  const state = testState(test.data, settings);
  // A test still waiting or running is asked about every few seconds; one of other settings isn't.
  const { refresh } = test;
  useEffect(() => {
    if (state !== 'testing') return;
    const id = setInterval(() => void refresh(), TEST_POLL_MS);
    return () => clearInterval(id);
  }, [state, refresh]);

  const change = (f: (d: MixDraft) => MixDraft) => setDraft((d) => f(d));
  const setHolding = (symbol: string, pctText: string) =>
    change((d) => ({ ...d, holdings: d.holdings.map((h) => (h.symbol === symbol ? { ...h, pctText } : h)) }));
  const remove = (symbol: string) => change((d) => ({ ...d, holdings: d.holdings.filter((h) => h.symbol !== symbol) }));
  const add = (q: StockQuote) =>
    change((d) =>
      addProblem(d.holdings, q.symbol)
        ? d
        : { ...d, holdings: [...d.holdings, { symbol: q.symbol, name: q.name, kind: q.kind, pctText: String(newHoldingPct(settingsOf(d).holdings)) }] },
    );

  async function testIt() {
    if (problem) return;
    const t = await run(() => api.requestStockTest(settings));
    if (t) setTestId(t.id);
  }

  const done = test.data && (state === 'done' || state === 'failed') ? test.data : null;
  const pinned = done ? (
    <Button label="Start this mix" variant="primary" onPress={() => nav.push({ name: 'stockStart', mix: OWN_STOCKS, settings: done.settings, testId: done.id })} />
  ) : (
    <Button
      label={state === 'stale' ? 'Test it again' : 'Test it first'}
      variant="primary"
      onPress={() => void testIt()}
      loading={busy}
      disabledReason={problem ?? (state === 'testing' ? TESTING : null)}
    />
  );
  const preview = holdingsPreview(settings.holdings.map((h) => ({ symbol: h.symbol, pct: Number.isFinite(h.pct) ? h.pct : 0 })), 'Your mix');

  return (
    <ScreenFrame title="Your own stock mix" pinned={pinned}>
      <Section n="01" title="Your mix" hint={<Hint id="ownStockMix" />}>
        <Card padded>
          {source ? <Text style={[text.fine, styles.bottom8]}>{`A copy of ${source.name}. Change anything; ${source.name} itself stays as it is.`}</Text> : null}
          {draft.holdings.length ? (
            <MixBar preview={preview} tints={preview.tints} />
          ) : (
            <Text style={text.body}>Add funds or stocks below, then give each a share of the money. The rest stays in cash.</Text>
          )}
        </Card>
        {draft.holdings.length ? (
          <Card style={[styles.clip, shared.gap8]}>
            {draft.holdings.map((h, i) => (
              <HoldingRow key={h.symbol} h={h} first={i === 0} profile={profile} guide={guide} onChange={(t) => setHolding(h.symbol, t)} onRemove={() => remove(h.symbol)} />
            ))}
            <View style={styles.cashLeft}>
              <Text style={[text.readout, shared.ink]}>{cashLeftText(settings.holdings)}</Text>
            </View>
          </Card>
        ) : null}
      </Section>

      <Section n="02" title="Add holdings">
        <AddHoldings holdings={draft.holdings} profile={profile} guide={guide} onAdd={add} />
      </Section>

      <Section n="03" title="Gain protection" hint={<Hint id="gainProtection" />}>
        <Card padded>
          <Choice<number>
            label="Moves to T-bills"
            options={PROTECT_PICKS}
            value={draft.protectPct}
            onChange={(p) => change((d) => ({ ...d, protectPct: p }))}
            format={(p) => PROTECT_NAMES[p] ?? `${p}%`}
          />
          <Text style={[text.fine, shared.gap8]}>{protectionText('Your mix', { protectPct: draft.protectPct, dropGuardPct: 0 })}</Text>
          <View style={shared.gap16}>
            <NumberSetting
              label="Drop guard"
              unit="%"
              offLabel="Off"
              options={GUARD_PICKS}
              recommended={OWN_GUARD}
              range={GUARD_RANGE}
              value={draft.guardText}
              onChange={(t) => change((d) => ({ ...d, guardText: t }))}
              help="When your mix falls this far from its high, the gain-protection part moves to T-bills until the S&P 500 has stayed above its 200-day average for 20 sessions."
            />
          </View>
          {draft.guardText.trim() !== '' && draft.protectPct === 0 ? <Text style={[text.body, shared.gap8, shared.ink]}>Pick how much gain protection moves first.</Text> : null}
        </Card>
      </Section>

      <Section n="04" title="Rebalancing">
        <Card padded>
          <NumberSetting
            label="Drift band"
            unit="%"
            options={BAND_PICKS}
            recommended={OWN_BAND}
            range={BAND_RANGE}
            value={draft.bandText}
            onChange={(t) => change((d) => ({ ...d, bandText: t }))}
            help="It trades back to your mix on the first trading day of each month, or sooner when a holding drifts this far from its share: at 25%, a 40% share moves back once it passes 30% or 50%."
          />
        </Card>
      </Section>

      <Section n="05" title="Test it first" hint={<Hint id="stockTestFirst" />}>
        <TestCard test={test.data} state={state} loadError={test.error?.message} onRetry={() => void testIt()} retryProblem={problem} busy={busy} />
      </Section>
    </ScreenFrame>
  );
}

/** One holding: its name and symbol, a whole-percent stepper, and Remove. A holding your access doesn't allow says so. */
function HoldingRow({
  h,
  first,
  profile,
  guide,
  onChange,
  onRemove,
}: {
  h: DraftHolding;
  first: boolean;
  profile?: StockProfile;
  guide?: StockLevels;
  onChange: (pctText: string) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const lock = profile && guide ? unlocksAt(h.kind, profile, guide) : null;
  const n = wholeOf(h.pctText);
  return (
    <View style={[styles.holding, !first && styles.rule]}>
      <View style={styles.holdingHead}>
        <View style={shared.grow}>
          <Text style={text.name} numberOfLines={2}>
            {h.name}
          </Text>
          <Text style={[text.fine, shared.gap4]}>{lock ? `${h.symbol} · ${lock}` : h.symbol}</Text>
        </View>
        <Tap onPress={onRemove} feedback="highlight" accessibilityRole="button" accessibilityLabel={`Remove ${h.symbol}`} style={styles.iconTap}>
          <Icon name="close" color={color.ink2} size={20} />
        </Tap>
      </View>
      <View style={styles.stepper}>
        <Tap
          onPress={() => onChange(stepPct(h.pctText, -1))}
          disabled={Number.isFinite(n) && n <= 1}
          accessibilityRole="button"
          accessibilityLabel={`${h.symbol}: 1% less`}
          style={styles.stepTap}
        >
          <Icon name="dash" color={color.ink} size={20} />
        </Tap>
        <Field
          label={`${h.symbol} share, in percent`}
          hideLabel
          size="text"
          nativeID={`pct${id}`}
          value={h.pctText}
          onChangeText={onChange}
          error={Number.isFinite(n) && n >= 1 && n <= 100 ? null : 'A whole percent from 1 to 100.'}
          keyboardType="number-pad"
          inputMode="numeric"
          maxLength={3}
          style={styles.pctField}
        />
        <Text style={[text.name, styles.pctUnit]}>%</Text>
        <Tap
          onPress={() => onChange(stepPct(h.pctText, 1))}
          disabled={Number.isFinite(n) && n >= 100}
          accessibilityRole="button"
          accessibilityLabel={`${h.symbol}: 1% more`}
          style={styles.stepTap}
        >
          <Icon name="plus" color={color.ink} size={20} />
        </Tap>
      </View>
    </View>
  );
}

/** The stock search (funds first before anything is typed): tap one to add it. One your access doesn't allow yet says
 * where it unlocks, in step 3's words, and can't be added. */
function AddHoldings({
  holdings,
  profile,
  guide,
  onAdd,
}: {
  holdings: readonly DraftHolding[];
  profile?: StockProfile;
  guide?: StockLevels;
  onAdd: (q: StockQuote) => void;
}) {
  const searchId = useId();
  const [query, setQuery] = useState('');
  const trimmed = query.trim();
  const found = useApi(`stockSearch:${trimmed.toUpperCase()}`, () => api.searchStocks(trimmed));
  if (stocksAreOff(found.error)) return <StocksOff />;
  return (
    <>
      <SearchField label="Find a fund or stock" nativeID={`build${searchId}`} value={query} onChangeText={setQuery} placeholder="Name or symbol, like BND or Apple" />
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
            const note = profile && guide ? accessNote(profile, guide, list.map((q) => q.kind)) : null;
            return (
              <>
                <Card style={styles.clip}>
                  {groups.map((g, gi) => (
                    <View key={g.heading ?? 'found'} style={gi > 0 ? styles.group : null}>
                      {g.heading ? <Text style={[text.label, styles.listHead]}>{g.heading}</Text> : null}
                      {g.list.map((q, i) => {
                        const why = (profile && guide ? unlocksAt(q.kind, profile, guide) : null) ?? addProblem(holdings, q.symbol);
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
      <Text style={[text.fine, shared.gap8]}>Funds and stocks Alpaca can trade in parts of a share. At most 30 holdings.</Text>
    </>
  );
}

/**
 * Test it first: what it does before it runs, the wait, then the result (hypothetical, on past prices) against the
 * S&P 500, or why it couldn't run. A test of other settings is marked out of date.
 */
function TestCard({
  test,
  state,
  loadError,
  onRetry,
  retryProblem,
  busy,
}: {
  test: StockTest | undefined;
  state: ReturnType<typeof testState>;
  loadError?: string;
  onRetry: () => void;
  retryProblem: string | null;
  busy: boolean;
}) {
  if (state === 'none' || !test) {
    return (
      <Card padded>
        <Text style={text.body}>
          {loadError
            ? `Can’t load the test: ${loadError}`
            : 'Runs your mix on real past prices from about 10 years back, trading costs included, against the S&P 500. It takes about a minute. Your mix starts only after a test of exactly these settings.'}
        </Text>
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
        <Text style={[text.fine, shared.gap8]}>Changing your mix now makes this test out of date.</Text>
      </Card>
    );
  }
  const r = test.status === 'done' ? test.result : null;
  const words = r ? testText(r) : null;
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
            <TwoLineChart points={r.points} startUsd={r.startUsd} label={chartLabel(r)} style={shared.gap16} />
            <MeasureTable rows={words.rows} style={shared.gap16} />
            {words.short ? <Text style={[text.fine, shared.gap8]}>{words.short}</Text> : null}
            {shortSpanText(r.years) ? <Text style={[text.body, shared.gap8, shared.ink]}>{shortSpanText(r.years)}</Text> : null}
            <Text style={[text.fine, shared.gap8]}>{testCostText(r)}</Text>
          </>
        ) : test.status === 'failed' ? (
          <>
            <Text style={[text.body, shared.ink]}>{test.error ?? 'The test didn’t finish. Try again.'}</Text>
            {state === 'failed' ? <Text style={[text.fine, shared.gap8]}>You can still start this mix, or change it and test again.</Text> : null}
          </>
        ) : (
          <Text style={text.body}>{TESTING}</Text>
        )}
      </View>
      {state === 'failed' ? <Button label="Test it again" variant="ghost" onPress={onRetry} loading={busy} disabledReason={retryProblem} style={shared.gap8} /> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  bottom8: { marginBottom: 8 },
  faded: { opacity: 0.5 },
  holding: { paddingHorizontal: 16, paddingVertical: 12 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  holdingHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  iconTap: { width: 44, height: 44, marginTop: -12, marginRight: -12, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm },
  stepper: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginTop: 8 },
  stepTap: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm, backgroundColor: color.sunk },
  pctField: { width: 72 },
  pctUnit: { lineHeight: 48 },
  cashLeft: { paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderTopColor: color.line },
  listHead: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  group: { borderTopWidth: 1, borderTopColor: color.line },
  lockNote: { marginTop: 8, padding: 12, borderRadius: radius.sm, backgroundColor: color.sunk, boxShadow: shadow.inset },
});
