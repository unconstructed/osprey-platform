import type { StockLevels, StockMix, StockProfile, StockQuote } from '@osprey/shared';
import { useEffect, useId, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun, useStockLevels, useStockMixes, useStockProfile } from '../../api/hooks';
import { Field } from '../../components/Field';
import { Hint } from '../../components/Hint';
import { Icon } from '../../components/Icon';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Choice, Loaded, Section, Tap } from '../../components/ui';
import { useNav } from '../../nav/nav';
import { color, radius, text } from '../../theme';
import { unlocksAt } from '../trade/access';
import { StockMoney } from './HowMuch';
import { tappable } from './logic';
import { MixBar, NumberSetting, shared } from './parts';
import { FormSkeleton } from './skeletons';
import { StockSearch, TestCard, TEST_POLL_MS, TESTING } from './stockParts';
import {
  addProblem,
  BAND_PICKS,
  BAND_RANGE,
  cashLeftText,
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
  OWN_STOCKS_NAME,
  OWN_PROTECTION_NOTE,
  PROTECT_NAMES,
  PROTECT_PICKS,
  protectionText,
  settingsOf,
  stepPct,
  testState,
  wholeOf,
  type DraftHolding,
  type MixDraft,
  stockMixDoes,
} from './stockMixes';
import { NameTile, SettingSheet, TapToEdit } from './tiles';
import { WhatItDoes } from './WhatItDoes';

/**
 * Your own stock mix's builder, empty or a "Make it mine" copy of an Osprey mix (`from`): holdings found with the
 * stock search (what your access allows), gain protection, the drop guard and the drift band. Then Test it first on
 * real past prices; Start is offered once a finished test of exactly these settings exists.
 */
export function StockBuildScreen({ from, amount }: { from?: string; amount?: string }) {
  const mixes = useStockMixes();
  if (!from) return <Builder typed={amount} />;
  return (
    <Loaded q={mixes} label="Loading the mix" skeleton={<FormSkeleton label="Loading the mix" />}>
      {(list) => <Builder source={list.find((m) => m.slug === from)} typed={amount} />}
    </Loaded>
  );
}

function Builder({ source, typed }: { source?: StockMix; typed?: string }) {
  const nav = useNav();
  const { run, busy } = useRun();
  const profile = useStockProfile().data;
  const guide = useStockLevels().data;
  const [draft, setDraft] = useState<MixDraft>(() => draftOf(source));
  const [amount, setAmount] = useState(typed ?? '');
  const [named, setNamed] = useState('');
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
    <Button label="Start this mix" variant="primary" onPress={() => nav.push({ name: 'stockStart', mix: OWN_STOCKS, settings: done.settings, testId: done.id, amount, named })} />
  ) : (
    <Button
      label={state === 'stale' ? 'Test it again' : 'Test it first'}
      variant="primary"
      onPress={() => void testIt()}
      loading={busy}
      disabledReason={problem ?? (state === 'testing' ? TESTING : null)}
    />
  );
  const preview = holdingsPreview(settings.holdings.map((h) => ({ symbol: h.symbol, pct: Number.isFinite(h.pct) ? h.pct : 0 })));
  const protection = (
    <Choice<number>
      label="Moves to T-bills"
      options={PROTECT_PICKS}
      value={draft.protectPct}
      onChange={(p) => change((d) => ({ ...d, protectPct: p }))}
      format={(p) => PROTECT_NAMES[p] ?? `${p}%`}
    />
  );
  const band = (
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
  );

  return (
    <ScreenFrame title="Your own stock mix" pinned={pinned}>
      <TapToEdit>
        {draft.holdings.length ? (
          <WhatItDoes
            summary={problem ? 'Give each holding a share of the money, 100% or less in all. The rest stays in cash.' : stockMixDoes(settings.holdings, settings, tappable)}
            picture={<MixBar dark preview={preview} tints={preview.tints} />}
            style={shared.gap16}
          />
        ) : null}
        <StockMoney n="01" value={amount} onChange={setAmount} />

        <Section n="02" title="Your mix" hint={<Hint id="ownStockMix" />}>
          {source ? <Text style={[text.fine, styles.bottom8]}>{`A copy of ${source.name}. Change anything; ${source.name} itself stays as it is.`}</Text> : null}
          <NameTile value={named} onChange={setNamed} unnamed={OWN_STOCKS_NAME} />
          {!draft.holdings.length ? (
            <Card padded>
              <Text style={text.body}>Add funds or stocks below, then give each a share of the money. The rest stays in cash.</Text>
            </Card>
          ) : null}
          {draft.holdings.length ? (
            <Card style={styles.clip}>
              {draft.holdings.map((h, i) => (
                <HoldingRow key={h.symbol} h={h} first={i === 0} profile={profile} guide={guide} onChange={(t) => setHolding(h.symbol, t)} onRemove={() => remove(h.symbol)} />
              ))}
              <View style={styles.cashLeft}>
                <Text style={[text.readout, shared.ink]}>{cashLeftText(settings.holdings)}</Text>
              </View>
            </Card>
          ) : null}
        </Section>

        <Section n="03" title="Add holdings">
          <StockSearch
            whyNot={(symbol) => addProblem(draft.holdings, symbol)}
            locks
            profile={profile}
            guide={guide}
            onAdd={add}
            footnote="Funds and stocks Alpaca can trade in parts of a share. At most 30 holdings."
          />
        </Section>

        <Section n="04" title="Gain protection" hint={<Hint id="gainProtection" />}>
          <Card padded>
            {protection}
            <Text style={[text.fine, shared.gap8]}>{protectionText('Your mix', { protectPct: draft.protectPct, dropGuardPct: 0 })}</Text>
            <Text style={[text.fine, shared.gap8]}>{OWN_PROTECTION_NOTE}</Text>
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
                help="When your mix falls this far from its high, the gain-protection part moves to T-bills until the S&P 500 has stayed above its 200-day average for 20 sessions. Osprey tested drop guards too, and none passed."
              />
            </View>
            {draft.guardText.trim() !== '' && draft.protectPct === 0 ? <Text style={[text.body, shared.gap8, shared.ink]}>Pick how much gain protection moves first.</Text> : null}
          </Card>
        </Section>

        <Section n="05" title="Rebalancing">
          <Card padded>
            {band}
          </Card>
        </Section>

        <Section n="06" title="Test it first" hint={<Hint id="stockTestFirst" />}>
          <TestCard test={test.data} state={state} subject="mix" loadError={test.error?.message} onRetry={() => void testIt()} retryProblem={problem} busy={busy} />
        </Section>
        {draft.holdings.map((h) => (
          <SettingSheet key={h.symbol} id={h.symbol} title={`${h.symbol} share`}>
            <ShareStepper h={h} onChange={(t) => setHolding(h.symbol, t)} />
          </SettingSheet>
        ))}
        <SettingSheet id="protectPct" title="Gain protection">
          {protection}
        </SettingSheet>
        <SettingSheet id="bandPct" title="Rebalancing">
          {band}
        </SettingSheet>
      </TapToEdit>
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
  const lock = profile && guide ? unlocksAt(h.kind, profile, guide) : null;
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
      <ShareStepper h={h} onChange={onChange} />
    </View>
  );
}

/** A holding's share: a whole percent, typed or stepped by one. */
function ShareStepper({ h, onChange }: { h: DraftHolding; onChange: (pctText: string) => void }) {
  const id = useId();
  const n = wholeOf(h.pctText);
  return (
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
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  bottom8: { marginBottom: 8 },
  holding: { paddingHorizontal: 16, paddingVertical: 12 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  holdingHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  iconTap: { width: 44, height: 44, marginTop: -12, marginRight: -12, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm },
  stepper: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginTop: 8 },
  stepTap: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm, backgroundColor: color.sunk },
  pctField: { width: 72 },
  pctUnit: { lineHeight: 48 },
  cashLeft: { paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderTopColor: color.line },
});
