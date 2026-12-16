import type { RuleTemplate, StockLevels, StockProfile, StockQuote } from '@osprey/shared';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun, useStockAccount, useStockLevels, useStockProfile, useStockRuleTemplates, type ApiKey } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { Icon } from '../../components/Icon';
import { ScreenFrame } from '../../components/ScreenFrame';
import { AmountField, Button, Card, Choice, Led, Loaded, RealMoneyNote, Section, Tap, TextField } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { isReal } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, radius, shadow, text } from '../../theme';
import { unlocksAt } from '../trade/access';
import { stocksAreOff } from '../trade/stocks';
import { StocksOff } from '../trade/StocksPanel';
import { paramSteps } from './logic';
import { MODE_NAMES, NumberSetting, OptionRow, PriceSetting, shared, type Mode } from './parts';
import { FormSkeleton } from './skeletons';
import { freeCashText, permissionOn } from './stockMixes';
import { StockSearch, TestCard, TEST_POLL_MS, TESTING } from './stockParts';
import {
  draftFor,
  MAX_RULE_SYMBOLS,
  MIN_RULE_USD,
  onceADayText,
  readStockRule,
  ruleAddProblem,
  ruleStartProblem,
  ruleTestState,
  stockParamRange,
  stockRuleName,
  stockRuleSummary,
  unitOf,
  type RuleSymbol,
  type StockRuleDraft,
} from './stockRules';

/** What a new, changed or deleted stock rule changes on other screens. */
export const AFTER_RULE_CHANGE: ApiKey[] = ['stockRules', 'stockRebalances', 'stocks', 'activity', 'inbox', 'realMoney'];

/** Each buy is sold after a close this far down: once a day, so a fall can go past it (the warning says so). */
const STOP_LOSS_WHY = 'Required on every rule that buys. Each buy is sold after a close this far below what it paid.';
const SELLS_YOURS =
  'It sells only your own shares of these: ones you bought by hand, or a stopped mix or rule left you. Never a stock mix’s or another rule’s.';
const SELLS_YOURS_SHARED = ' In Osprey’s shared Demo account, that’s the shares your own orders bought.';

/**
 * Make a stock rule (docs/stocks-plan.md section 7): its kind, the stocks it buys or watches, its settings, the
 * stop-loss of a rule that buys (with the once-a-day warning), its money, how it trades and its name. Then Test it
 * first on real past prices; Start is offered once a finished test of exactly these settings exists. There is no edit
 * mode: a rule's settings never change. With real money on (the owner only) the form says REAL MONEY and the rule
 * runs with real money (realMoney: true; 409 from the server if that changed meanwhile).
 */
export function StockRuleNewScreen() {
  const templates = useStockRuleTemplates();
  const account = useStockAccount();
  if (stocksAreOff(account.error) || stocksAreOff(templates.error)) {
    return (
      <ScreenFrame title="New stock rule">
        <StocksOff />
      </ScreenFrame>
    );
  }
  return (
    <Loaded q={templates} label="Loading the rule builder" skeleton={<FormSkeleton label="Loading the rule builder" sections={4} />}>
      {(list) => <Builder templates={list} />}
    </Loaded>
  );
}

function Builder({ templates }: { templates: RuleTemplate[] }) {
  const nav = useNav();
  const { me } = useSession();
  const { run, busy } = useRun();
  const account = useStockAccount();
  const profile = useStockProfile().data;
  const guide = useStockLevels().data;
  const permission = useApi('permission', api.getPermission);
  const real = isReal(account.data?.owner);
  const [draft, setDraft] = useState<StockRuleDraft>(() => draftFor(templates[0]));
  const [mode, setMode] = useState<Mode>('approve');
  const [name, setName] = useState('');
  const [testId, setTestId] = useState<string | null>(null);
  const test = useApi(testId ? `stockRuleTest:${testId}` : null, () => api.getStockRuleTest(testId ?? ''));
  const template = templates.find((t) => t.template === draft.template) ?? templates[0];
  const buys = template.buys;
  // Buy at a price shows its stock's price now, for the quick picks below it.
  const priced = template.params.some((p) => p.unit === 'price') ? draft.symbols[0]?.symbol : undefined;
  const quote = useApi(priced ? `stockQuotes:${priced}` : null, () => api.getStockQuotes([priced ?? '']));

  const read = readStockRule(template, draft, { profile, guide });
  const { settings, problem } = read;
  const state = ruleTestState(test.data, settings);
  // A test still waiting or running is asked about every few seconds; one of other settings isn't.
  const { refresh } = test;
  useEffect(() => {
    if (state !== 'testing') return;
    const id = setInterval(() => void refresh(), TEST_POLL_MS);
    return () => clearInterval(id);
  }, [state, refresh]);

  const allowed = permissionOn(permission.data);
  const startProblem = ruleStartProblem({
    buys,
    money: settings.allocationUsd,
    free: account.data?.freeCash,
    freeError: account.error?.message,
    mode,
    permission: allowed,
  });
  const warning = onceADayText({ buys, mode });

  const change = (f: (d: StockRuleDraft) => StockRuleDraft) => setDraft((d) => f(d));
  const setText = (key: string, t: string) => change((d) => ({ ...d, texts: { ...d.texts, [key]: t } }));
  const pickKind = (key: RuleTemplate['template']) => {
    const t = templates.find((x) => x.template === key);
    if (t) change((d) => draftFor(t, d));
  };
  const remove = (symbol: string) => change((d) => ({ ...d, symbols: d.symbols.filter((s) => s.symbol !== symbol) }));
  // A rule that watches one stock swaps it for the one tapped.
  const add = (q: StockQuote) =>
    change((d) =>
      ruleAddProblem(d.symbols, q.symbol, template.oneCoin)
        ? d
        : { ...d, symbols: [...(template.oneCoin ? [] : d.symbols), { symbol: q.symbol, name: q.name, kind: q.kind }] },
    );

  async function testIt() {
    if (problem) return;
    const t = await run(() => api.requestStockRuleTest(settings));
    if (t) setTestId(t.id);
  }
  const done = test.data && (state === 'done' || state === 'failed') ? test.data : null;
  async function start() {
    if (!done || problem) return;
    const made = await run(() => api.createStockRule({ ...settings, name: name.trim() || undefined, mode, testId: done.id, realMoney: real }), {
      invalidates: AFTER_RULE_CHANGE,
      success: 'Rule started',
    });
    // Back to Strategies at once; the toast says it started.
    if (made) nav.back();
  }

  const pinned = done ? (
    <Button label="Start this rule" variant="primary" onPress={() => void start()} loading={busy} disabledReason={problem ?? startProblem} />
  ) : (
    <Button
      label={state === 'stale' ? 'Test it again' : 'Test it first'}
      variant="primary"
      onPress={() => void testIt()}
      loading={busy}
      disabledReason={problem ?? (state === 'testing' ? TESTING : null)}
    />
  );
  let section = 0;
  const n = () => String(++section).padStart(2, '0');
  const stopLoss = template.params.find((p) => p.key === 'stopLossPct');

  return (
    <ScreenFrame title="New stock rule" pinned={pinned}>
      {real ? <RealMoneyNote body="Real money is on: this rule will trade with real dollars in your Alpaca account." style={styles.top16} /> : null}
      <Section n={n()} title="Kind of rule" hint={<Hint id="stockRules" />}>
        <Card padded>
          <Choice<RuleTemplate['template']>
            label="Pick one"
            options={templates.map((t) => t.template)}
            value={template.template}
            onChange={pickKind}
            format={(k) => templates.find((t) => t.template === k)?.name ?? k}
          />
          <Text style={[text.body, shared.gap8]}>{template.summary}</Text>
        </Card>
      </Section>

      <Section
        n={n()}
        title={buys ? 'What it buys' : 'Shares it watches'}
        meta={template.oneCoin ? undefined : <Text style={text.label}>{`${draft.symbols.length} of ${MAX_RULE_SYMBOLS}`}</Text>}
      >
        {draft.symbols.length ? (
          <Card style={styles.clip}>
            {draft.symbols.map((s, i) => (
              <SymbolRow key={s.symbol} s={s} first={i === 0} locks={buys} profile={profile} guide={guide} onRemove={() => remove(s.symbol)} />
            ))}
          </Card>
        ) : null}
        {!buys ? <Text style={[text.fine, shared.gap8]}>{`${SELLS_YOURS}${real ? '' : SELLS_YOURS_SHARED}`}</Text> : null}
        <View style={shared.gap8}>
          <StockSearch
            whyNot={(symbol) => ruleAddProblem(draft.symbols, symbol, template.oneCoin)}
            locks={buys}
            profile={profile}
            guide={guide}
            onAdd={add}
            footnote={template.oneCoin ? 'Funds and stocks Alpaca can trade in parts of a share. One for this rule: tap another to swap.' : `Funds and stocks Alpaca can trade in parts of a share. At most ${MAX_RULE_SYMBOLS}.`}
          />
        </View>
      </Section>

      <Section n={n()} title="Settings">
        <Card padded>
          <View style={shared.stack}>
            {template.params
              .filter((p) => p.key !== 'stopLossPct')
              .map((p) => {
                const value = draft.texts[p.key] ?? '';
                if (p.unit === 'usd') {
                  return (
                    <AmountField key={p.key} label={p.label} value={value} min={p.min} max={p.max} onChange={(t) => setText(p.key, t)} hint={`From ${formatUsd(p.min, 0)}, up to the money for this rule.`} />
                  );
                }
                if (p.unit === 'price') {
                  return (
                    <PriceSetting
                      key={p.key}
                      label={p.label}
                      symbol={priced}
                      now={quote.data?.[0]?.price ?? undefined}
                      whenAbove="the next look (the next trading day)"
                      pickFirst="Pick a stock or fund first."
                      range={stockParamRange(p)}
                      value={value}
                      onChange={(t) => setText(p.key, t)}
                    />
                  );
                }
                return (
                  <NumberSetting
                    key={p.key}
                    label={p.label}
                    unit={unitOf(p)}
                    options={paramSteps(p)}
                    recommended={p.default ?? undefined}
                    range={stockParamRange(p)}
                    value={value}
                    onChange={(t) => setText(p.key, t)}
                    offLabel={p.optional ? 'Off' : undefined}
                  />
                );
              })}
          </View>
          <Text style={[text.fine, shared.gap16]}>{template.note}</Text>
          {!buys ? <OnceADay w={warning} /> : null}
        </Card>
      </Section>

      {stopLoss ? (
        <Section n={n()} title="Stop-loss" hint={<Hint id="stockRuleCheck" />} meta={<Text style={text.label}>Required</Text>}>
          <Card padded>
            <NumberSetting
              label={stopLoss.label}
              unit="%"
              options={paramSteps(stopLoss)}
              recommended={stopLoss.default ?? undefined}
              range={stockParamRange(stopLoss)}
              value={draft.texts[stopLoss.key] ?? ''}
              onChange={(t) => setText(stopLoss.key, t)}
            />
            <Text style={[text.body, shared.gap8]}>{STOP_LOSS_WHY}</Text>
            <OnceADay w={warning} />
          </Card>
        </Section>
      ) : null}

      {buys ? (
        <Section n={n()} title="Money for this rule">
          <Card padded>
            <AmountField label="Keep for it" value={draft.moneyText} onChange={(t) => change((d) => ({ ...d, moneyText: t }))} hint={`At least ${formatUsd(MIN_RULE_USD, 0)}.`} />
            <Text style={[text.body, shared.gap8]}>
              {account.data ? freeCashText(account.data) : account.error ? `Can't check your stock cash: ${account.error.message}` : 'Checking your stock cash…'}
            </Text>
            <Text style={[text.fine, shared.gap4]}>
              Kept for this rule from your free stock cash. It buys only with this money, and what it buys stays in its own book, apart from your other shares and your stock mixes.
            </Text>
          </Card>
        </Section>
      ) : null}

      <Section n={n()} title="How it trades" hint={<Hint id="howItTrades" />}>
        <Card style={styles.clip}>
          <View accessibilityRole="radiogroup" accessibilityLabel="How it trades">
            <OptionRow
              first
              label={MODE_NAMES.approve}
              detail="Each trade waits for your OK on Home and in Approvals. Nothing trades without your yes."
              checked={mode === 'approve'}
              onPress={() => setMode('approve')}
            />
            <OptionRow
              label={MODE_NAMES.auto}
              detail="Trades on its own in the trading window. Needs the auto-trading permission."
              checked={mode === 'auto'}
              onPress={() => setMode('auto')}
            />
          </View>
        </Card>
        {mode === 'auto' && allowed === false ? (
          <Card padded style={shared.gap8}>
            <View style={shared.head}>
              <Led on tint={color.mustard} />
              <Text style={[text.body, shared.ink, shared.grow]}>Auto-trade needs the auto-trading permission, and it is not on.</Text>
            </View>
            <Button label="See the auto-trading permission" variant="ghost" onPress={() => nav.push({ name: 'permission' })} style={shared.gap8} />
            <Button label="Use Approve each trade instead" variant="ghost" onPress={() => setMode('approve')} />
          </Card>
        ) : null}
        {me.pause.paused ? <Text style={[text.body, shared.gap8, shared.ink]}>Everything is paused right now, so it won’t trade until you resume in Account.</Text> : null}
      </Section>

      <Section n={n()} title="Name">
        <Card padded>
          <TextField
            label="Name (optional)"
            value={name}
            onChange={setName}
            placeholder={!problem ? stockRuleName(template.template, settings.symbols, settings.params) : 'A name for this rule'}
            maxLength={60}
          />
          {!problem ? (
            <View style={[styles.readout, shared.gap16]}>
              <Text style={text.small}>What it does</Text>
              <Text style={[text.body, shared.ink, shared.gap4]}>{stockRuleSummary(template.template, settings.symbols, settings.params)}</Text>
            </View>
          ) : null}
        </Card>
      </Section>

      <Section n={n()} title="Test it first">
        <TestCard
          test={test.data}
          state={state}
          subject={buys ? 'rule' : 'sells'}
          loadError={test.error?.message}
          onRetry={() => void testIt()}
          retryProblem={problem}
          busy={busy}
        />
      </Section>
    </ScreenFrame>
  );
}

/** The once-a-day warning: a mustard light, its title and what it means; with Approve each trade, that each trade
 * waits for your OK. */
function OnceADay({ w }: { w: ReturnType<typeof onceADayText> }) {
  return (
    <View style={[styles.readout, shared.gap16]} accessible accessibilityLabel={[w.title, w.body, w.ask].filter(Boolean).join('. ')}>
      <View style={shared.head}>
        <Led on still tint={color.mustard} />
        <Text style={[text.name, shared.grow]}>{w.title}</Text>
      </View>
      <Text style={[text.body, shared.gap4]}>{w.body}</Text>
      {w.ask ? <Text style={[text.body, shared.gap8, shared.ink]}>{w.ask}</Text> : null}
    </View>
  );
}

/** One stock the rule buys or watches: its name and symbol, and Remove. One your access doesn't let a rule buy says
 * where it unlocks. */
function SymbolRow({
  s,
  first,
  locks,
  profile,
  guide,
  onRemove,
}: {
  s: RuleSymbol;
  first: boolean;
  locks: boolean;
  profile?: StockProfile;
  guide?: StockLevels;
  onRemove: () => void;
}) {
  const lock = locks && profile && guide ? unlocksAt(s.kind, profile, guide) : null;
  return (
    <View style={[styles.symbol, !first && styles.rule]}>
      <View style={shared.grow}>
        <Text style={text.name} numberOfLines={2}>
          {s.name}
        </Text>
        <Text style={[text.fine, shared.gap4]}>{lock ? `${s.symbol} · ${lock}` : s.symbol}</Text>
      </View>
      <Tap onPress={onRemove} feedback="highlight" accessibilityRole="button" accessibilityLabel={`Remove ${s.symbol}`} style={styles.iconTap}>
        <Icon name="close" color={color.ink2} size={20} />
      </Tap>
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  top16: { marginTop: 16 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  symbol: { paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  iconTap: { width: 44, height: 44, marginTop: -12, marginRight: -12, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm },
  readout: { padding: 12, borderRadius: radius.sm, backgroundColor: color.sunk, boxShadow: shadow.inset },
});
