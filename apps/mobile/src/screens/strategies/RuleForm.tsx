import type { Rule, RuleTemplate, TradeCoin } from '@osprey/shared';
import { useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { CoinChoice, CoinChoices } from '../../components/CoinPicker';
import { AmountField, Button, Card, Led, Section, TextField } from '../../components/ui';
import { overTradeLimit } from '../../lib/buyLimits';
import { formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { usePrices } from '../../state/prices';
import { useSession } from '../../state/session';
import { color, radius, shadow, text } from '../../theme';
import { defaultRuleName, listText, paramRange, paramSteps, paramTexts, permissionNeed, readRule, ruleSummary, type RuleParams, type TemplateParam } from './logic';
import { ModeChoice, NumberSetting, permissionText, PriceSetting, shared, type Mode } from './parts';

export type RuleValues = { coins: TradeCoin[]; params: RuleParams; mode: Mode; name: string };

const STOP_LOSS_WHY =
  'Required on every rule. Each buy is sold if the price falls this far below what it paid, so one fall can’t take more than this from that buy.';

/** What the rule builder hands its screen: the sections to show, and what the pinned button needs. */
export type RuleFormParts = {
  /** The form's sections. */
  fields: ReactNode;
  values: RuleValues;
  /** Why it can't be sent yet, or null. */
  problem: string | null;
  submit: () => void;
  /** Back to the values it started with. */
  reset: () => void;
  /** The number for the screen's next section after the form's own. */
  next: number;
};

/** What the Coins section says about how a rule of this kind uses its coins. */
function coinsNote(template: RuleTemplate): string {
  if (!template.buys) {
    return 'Each coin is watched on its own with the settings below. It sells only what your free pool holds of it (coins you bought by hand or with a rule, not a strategy’s), and needs no coin in the auto-trading permission.';
  }
  if (template.oneCoin) return 'It watches this coin’s price and buys once, with your free cash, when it gets there.';
  return 'Each coin is watched on its own with the settings below, as if it had its own rule: its own buys and its own limits. It buys with your free cash.';
}

/**
 * The rule builder: its coins (one, for a rule that buys at a price), each setting as quick picks and a field for your
 * own value (or an amount, or a price), the stop-loss (required on a rule that buys, and it says why), mode and name. Used to make a rule and to change one. It hands `children` its sections and what the screen's pinned
 * button needs, so the screen can keep that button in the thumb zone.
 */
export function RuleForm({
  template,
  coins,
  initial,
  n,
  disabledReason,
  onSubmit,
  children,
}: {
  template: RuleTemplate;
  /** The coins a rule may buy. */
  coins: TradeCoin[];
  initial: RuleValues;
  /** The first section's number. */
  n: number;
  /** Why the button is off (beyond the form's own checks), such as "Nothing changed yet." */
  disabledReason?: (values: RuleValues) => string | null;
  onSubmit: (values: RuleValues) => void;
  children: (parts: RuleFormParts) => ReactNode;
}) {
  const nav = useNav();
  const { me } = useSession();
  const permission = useApi('permission', api.getPermission);
  const { quotes } = usePrices();
  const [picked, setPicked] = useState<TradeCoin[]>(initial.coins);
  // `base` holds the amount; every other setting is the text in its field, read by readRule.
  const [base, setBase] = useState<RuleParams>(initial.params);
  const [texts, setTexts] = useState(() => paramTexts(template, initial.params));
  const [mode, setMode] = useState<Mode>(initial.mode);
  const [name, setName] = useState(initial.name);
  const usdParam = template.params.find((p) => p.unit === 'usd');
  const [usdText, setUsdText] = useState(usdParam && typeof initial.params[usdParam.key] === 'number' ? String(initial.params[usdParam.key]) : '');

  // A coin we no longer trade still shows, so it can be taken off.
  const gone = picked.filter((c) => !coins.includes(c));
  const set = (key: string, value: number | null) =>
    setBase((old) => {
      const next = { ...old };
      if (value === null) delete next[key];
      else next[key] = value;
      return next;
    });
  // A rule that only sells needs the permission but none of its coins in it.
  const need = mode === 'auto' && picked.length && permission.data ? permissionNeed(template.buys ? picked : [], permission.data) : null;
  const read = readRule(template, picked, base, texts);
  const params = read.params;
  const values = { coins: picked, params, mode, name };
  const goneProblem = gone.length ? `Take off ${listText(gone)} to save: we no longer trade ${gone.length === 1 ? 'it' : 'them'}.` : null;
  const problem = read.problem ?? goneProblem ?? disabledReason?.(values) ?? null;
  const setting = (p: TemplateParam) => (
    <NumberSetting
      key={p.key}
      label={p.label}
      unit={p.unit}
      options={paramSteps(p)}
      recommended={p.default ?? undefined}
      range={paramRange(p)}
      value={texts[p.key] ?? ''}
      onChange={(t) => setTexts((old) => ({ ...old, [p.key]: t }))}
      offLabel={p.optional ? 'Off' : undefined}
    />
  );
  const num = (n: number) => String(n).padStart(2, '0');
  // Sections in order, numbered from n; a rule that only sells has no stop-loss.
  const stopLoss = template.params.find((p) => p.key === 'stopLossPct');
  const at = { coins: n, settings: n + 1, stopLoss: n + 2, mode: stopLoss ? n + 3 : n + 2 };
  const nameAt = at.mode + 1;
  const initialUsd = usdParam && typeof initial.params[usdParam.key] === 'number' ? String(initial.params[usdParam.key]) : '';
  const reset = () => {
    setPicked(initial.coins);
    setBase(initial.params);
    setTexts(paramTexts(template, initial.params));
    setMode(initial.mode);
    setName(initial.name);
    setUsdText(initialUsd);
  };

  const fields = (
    <>
      <Section n={num(at.coins)} title={template.oneCoin ? 'Coin' : 'Coins'} meta={template.oneCoin ? undefined : <Text style={text.label}>{picked.length === 1 ? '1 coin' : `${picked.length} coins`}</Text>}>
        <Card padded>
          {template.oneCoin ? (
            <CoinChoice label="Pick one" coins={[...coins, ...gone]} value={picked[0]} onChange={(c) => setPicked([c])} />
          ) : (
            <CoinChoices label="Pick one or more" coins={[...coins, ...gone]} values={picked} onChange={setPicked} />
          )}
          <Text style={[text.fine, shared.gap8]}>{coinsNote(template)}</Text>
          {goneProblem ? <Text style={[text.body, shared.gap8, shared.ink]}>{goneProblem}</Text> : null}
        </Card>
      </Section>

      <Section n={num(at.settings)} title="Settings">
        <Card padded>
          <View style={shared.stack}>
            {template.params
              .filter((p) => p.key !== 'stopLossPct')
              .map((p) => {
                const v = params[p.key];
                if (p.unit === 'usd') {
                  const over = overTradeLimit(typeof v === 'number' ? v : null, me.limits);
                  return (
                    <View key={p.key}>
                      <AmountField
                        label={p.label}
                        value={usdText}
                        min={p.min}
                        max={p.max}
                        onChange={(t, usd) => {
                          setUsdText(t);
                          set(p.key, usd);
                        }}
                        hint={`From ${formatUsd(p.min, 0)} to ${formatUsd(p.max, 0)}.`}
                      />
                      {over ? <Text style={[text.fine, shared.gap8, { color: color.loss }]}>{over}</Text> : null}
                    </View>
                  );
                }
                if (p.unit === 'price') {
                  return (
                    <PriceSetting
                      key={p.key}
                      label={p.label}
                      symbol={picked[0]}
                      now={picked[0] ? quotes[picked[0]]?.price : undefined}
                      whenAbove="the next check (about a minute)"
                      pickFirst="Pick a coin first."
                      range={paramRange(p)}
                      value={texts[p.key] ?? ''}
                      onChange={(t) => setTexts((old) => ({ ...old, [p.key]: t }))}
                    />
                  );
                }
                return setting(p);
              })}
          </View>
          <Text style={[text.fine, shared.gap16]}>{template.note}</Text>
        </Card>
      </Section>

      {stopLoss ? (
        <Section n={num(at.stopLoss)} title="Stop-loss" hint={<Hint id="stopLoss" />} meta={<Text style={text.label}>Required</Text>}>
          <Card padded>
            {setting(stopLoss)}
            <Text style={[text.body, shared.gap8]}>{STOP_LOSS_WHY}</Text>
          </Card>
        </Section>
      ) : null}

      <Section n={num(at.mode)} title="How it trades" hint={<Hint id="howItTrades" />}>
        <Card padded>
          <ModeChoice value={mode} onChange={setMode} />
          {need ? (
            <View style={shared.gap16}>
              <View style={shared.head}>
                <Led on tint={color.mustard} />
                <Text style={[text.body, shared.ink, shared.grow]}>{`${permissionText(need)} ${need.kind === 'coins' && need.coins.length < picked.length ? `Its ${listText(need.coins)} trades are` : 'Its trades are'} blocked until it does.`}</Text>
              </View>
              <Button label="Open the auto-trading permission" variant="ghost" onPress={() => nav.push({ name: 'permission' })} style={shared.gap8} />
            </View>
          ) : null}
        </Card>
      </Section>

      <Section n={num(nameAt)} title="Name">
        <Card padded>
          <TextField label="Name (optional)" value={name} onChange={setName} placeholder={!read.problem ? defaultRuleName(template.template, params, picked) : 'A name for this rule'} maxLength={60} />
          {!problem ? (
            <View style={[styles.readout, shared.gap16]}>
              <Text style={text.small}>What it does</Text>
              <Text style={[text.body, shared.ink, shared.gap4]}>{ruleSummary(template.template, params, picked)}</Text>
            </View>
          ) : null}
        </Card>
      </Section>
    </>
  );

  return children({ fields, values, problem, submit: () => onSubmit(values), reset, next: nameAt + 1 });
}

const styles = StyleSheet.create({
  readout: { padding: 12, borderRadius: radius.sm, backgroundColor: color.sunk, boxShadow: shadow.inset },
});

/** A rule's values for the form. A name we made shows as the field's placeholder, so it follows the coins and settings. */
export const valuesOf = (rule: Rule): RuleValues => ({
  coins: rule.coins,
  params: rule.params,
  mode: rule.mode,
  name: rule.name === defaultRuleName(rule.template, rule.params, rule.coins) ? '' : rule.name,
});
