import type { RuleTemplate, StockLevels, StockProfile, StockQuote } from '@osprey/shared';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun, useStockAccount, useStockLevels, useStockProfile, useStockRuleTemplates, type ApiKey } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { Icon } from '../../components/Icon';
import { ScreenFrame } from '../../components/ScreenFrame';
import { AmountField, Button, Card, Details, Led, Loaded, RealMoneyNote, Section, Tap, TextField } from '../../components/ui';
import { checkAmount, formatOption, formatUsd } from '../../lib/format';
import { isReal } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, radius, shadow, text } from '../../theme';
import { unlocksAt } from '../trade/access';
import { stocksBlocked } from '../trade/stocks';
import { StocksOff } from '../trade/StocksPanel';
import { canSay, paramHelp, paramSteps, parseNumber, PICKED, ruleTiles, tappable, type TemplateParam } from './logic';
import { StockMoney } from './HowMuch';
import { MODE_NAMES, OptionRow, PriceSetting, shared, type Mode } from './parts';
import { EXAMPLE_USD, rulePicture } from './picture';
import { signOf } from './RuleForm';
import { FormSkeleton } from './skeletons';
import { permissionOn } from './stockMixes';
import { StockSearch, TestCard, TEST_POLL_MS, TESTING } from './stockParts';
import {
  draftFor,
  MAX_RULE_SYMBOLS,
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
import { NumberTile, SheetRow, SheetTile, TapToEdit, Tiles } from './tiles';
import { RulePicture, WhatItDoes } from './WhatItDoes';

/** What a new, changed or deleted stock rule changes on other screens. */
export const AFTER_RULE_CHANGE: ApiKey[] = ['stockRules', 'stockRebalances', 'stocks', 'activity', 'inbox', 'realMoney'];

const STOP_LOSS_WHY = 'Every rule that buys needs a stop-loss. It keeps its own money, and what it buys stays apart from your other shares and your stock mixes.';
const SELLS_YOURS =
  'It sells only your own shares of these: ones you bought by hand, or a stopped mix or rule left you. Never a stock mix’s or another rule’s.';

/**
 * Make a stock rule (docs/stocks-plan.md section 7): what it does on top, then its kind, the stocks it buys or watches
 * and its settings as small boxes (with the once-a-day warning), its money, how it trades and its name. Then Test it
 * first on real past prices; Start is offered once a finished test of exactly these settings exists. There is no edit
 * mode: a rule's settings never change. With real money on (the owner only) the form says REAL MONEY and the rule
 * runs with real money (realMoney: true; 409 from the server if that changed meanwhile).
 */
export function StockRuleNewScreen() {
  const templates = useStockRuleTemplates();
  const account = useStockAccount();
  if (stocksBlocked(account.error) || stocksBlocked(templates.error)) {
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
  const { main, exits } = ruleTiles(template);
  const live = quote.data?.[0]?.price ?? undefined;
  const picture = rulePicture(template.template, settings.params, settings.allocationUsd || EXAMPLE_USD, live);
  const autoName = problem ? null : stockRuleName(template.template, settings.symbols, settings.params);

  const tile = (p: TemplateParam) => {
    const value = draft.texts[p.key] ?? '';
    const help = paramHelp(p.key, 'stock', template.template);
    if (p.unit === 'usd') {
      const { usd } = checkAmount(value, { min: p.min, max: p.max });
      return (
        <SheetTile key={p.key} id={p.key} label={p.label} help={help} value={usd !== null ? formatOption(usd, 'usd') : value || 'Not set'} bad={usd === null}>
          <AmountField label={p.label} hideLabel value={value} min={p.min} max={p.max} onChange={(t) => setText(p.key, t)} hint={`From ${formatUsd(p.min, 0)}, up to the money for this rule.`} />
        </SheetTile>
      );
    }
    if (p.unit === 'price') {
      const price = parseNumber(value, stockParamRange(p));
      return (
        <SheetTile key={p.key} id={p.key} label={p.label} help={help} value={price !== null ? formatOption(price, 'price') : value || 'Not set'} bad={price === null}>
          <PriceSetting
            label={p.label}
            symbol={priced}
            now={live}
            whenAbove="the next look (the next trading day)"
            pickFirst="Pick a stock or fund first."
            range={stockParamRange(p)}
            value={value}
            onChange={(t) => setText(p.key, t)}
          />
        </SheetTile>
      );
    }
    return (
      <NumberTile
        key={p.key}
        id={p.key}
        label={p.label}
        help={help}
        unit={unitOf(p)}
        sign={signOf(p.key)}
        options={paramSteps(p)}
        recommended={p.default ?? undefined}
        range={stockParamRange(p)}
        value={value}
        onChange={(t) => setText(p.key, t)}
        offLabel={p.optional ? 'Off' : undefined}
      />
    );
  };

  return (
    <ScreenFrame title="New stock rule" pinned={pinned}>
      <TapToEdit>
        {real ? <RealMoneyNote body="Real money is on: this rule will trade with real dollars in your Alpaca account." style={styles.top16} /> : null}
        <WhatItDoes
          summary={canSay(template, settings.params) ? stockRuleSummary(template.template, settings.symbols, settings.params, tappable) : template.summary}
          picture={picture ? <RulePicture picture={picture} /> : undefined}
          style={styles.top16}
        />

        {buys ? <StockMoney n={n()} value={draft.moneyText} onChange={(t) => change((d) => ({ ...d, moneyText: t }))} /> : null}

        <Section n={n()} title="Kind of rule" hint={<Hint id="stockRules" />}>
          <Card style={styles.clip}>
            <SheetRow first label={template.name} tall title="Kind of rule">
              <Card style={styles.clip}>
                <View accessibilityRole="radiogroup" accessibilityLabel="Kind of rule">
                  {templates.map((t, i) => (
                    <OptionRow key={t.template} first={i === 0} label={t.name} detail={t.summary} checked={t.template === template.template} onPress={() => pickKind(t.template)} />
                  ))}
                </View>
              </Card>
            </SheetRow>
          </Card>
        </Section>

        <Section n={n()} title={buys ? 'Buy' : 'Sell'}>
          <Tiles>
            <SheetTile
              id={PICKED}
              label={template.oneCoin ? 'Stock' : buys ? 'Stocks' : 'Your shares'}
              title={buys ? 'What it buys' : 'Shares it watches'}
              help={buys ? undefined : SELLS_YOURS}
              value={!draft.symbols.length ? 'Pick' : draft.symbols.length <= 3 ? draft.symbols.map((s) => s.symbol).join(', ') : `${draft.symbols.length} stocks`}
              bad={!draft.symbols.length}
              wide={main.length % 3 === 1}
              tall
            >
              {draft.symbols.length ? (
                <Card style={styles.clip}>
                  {draft.symbols.map((s, i) => (
                    <SymbolRow key={s.symbol} s={s} first={i === 0} locks={buys} profile={profile} guide={guide} onRemove={() => remove(s.symbol)} />
                  ))}
                </Card>
              ) : null}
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
            </SheetTile>
            {main.map(tile)}
          </Tiles>
          {exits.length ? null : <OnceADay w={warning} />}
        </Section>

        {exits.length ? (
          <Section n={n()} title={exits.length > 2 ? 'Limit and sell' : 'Sell'} hint={<Hint id="stockRuleCheck" />}>
            <Tiles>{exits.map(tile)}</Tiles>
            <OnceADay w={warning} />
          </Section>
        ) : null}

        <Section n={n()} title="Each trade" hint={<Hint id="howItTrades" />}>
          <Card style={styles.clip}>
            <SheetRow first label="How it trades" value={MODE_NAMES[mode]}>
              <Card style={styles.clip}>
                <View accessibilityRole="radiogroup" accessibilityLabel="How it trades">
                  <OptionRow first label={MODE_NAMES.approve} detail="Each trade waits for your OK." checked={mode === 'approve'} onPress={() => setMode('approve')} />
                  <OptionRow label={MODE_NAMES.auto} detail="Trades on its own. Needs the auto-trading permission." checked={mode === 'auto'} onPress={() => setMode('auto')} />
                </View>
              </Card>
            </SheetRow>
            <SheetRow label="Name" value={name.trim() || autoName || 'Not named yet'}>
              <TextField label="Name (optional)" value={name} onChange={setName} placeholder={autoName ?? 'A name for this rule'} maxLength={60} />
            </SheetRow>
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
          <Details label="Good to know" style={shared.gap8}>
            <Text style={text.fine}>{[buys ? STOP_LOSS_WHY : SELLS_YOURS, template.note].join('\n\n')}</Text>
          </Details>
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
      </TapToEdit>
    </ScreenFrame>
  );
}

/** The once-a-day warning: a mustard light and its title; what it means folds away. With Approve each trade, that each
 * trade waits for your OK. */
function OnceADay({ w }: { w: ReturnType<typeof onceADayText> }) {
  return (
    <View style={[styles.readout, shared.gap8]}>
      <View style={shared.head}>
        <Led on still tint={color.mustard} />
        <Text style={[text.name, shared.grow]}>{w.title}</Text>
      </View>
      <Text style={[text.body, shared.gap4]}>{w.short}</Text>
      <Details label="More">
        <Text style={text.fine}>{[w.body, w.ask].filter(Boolean).join('\n\n')}</Text>
      </Details>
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
