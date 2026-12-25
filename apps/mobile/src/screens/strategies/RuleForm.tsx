import type { Rule, RuleTemplate, TradeCoin } from '@osprey/shared';
import { useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useAccount, useApi } from '../../api/hooks';
import { CoinChoice, CoinChoices } from '../../components/CoinPicker';
import { Hint } from '../../components/Hint';
import { AmountField, Button, Card, Details, Led, Section, TextField } from '../../components/ui';
import { overTradeLimit } from '../../lib/buyLimits';
import { checkAmount, formatOption, formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { usePrices } from '../../state/prices';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import {
  canSay,
  defaultRuleName,
  listText,
  paramHelp,
  paramRange,
  paramSteps,
  paramTexts,
  parseNumber,
  permissionNeed,
  PICKED,
  readRule,
  ruleSummary,
  ruleTiles,
  tappable,
  type RuleParams,
  type TemplateParam,
} from './logic';
import { MODE_NAMES, ModeChoice, permissionText, PriceSetting, shared, type Mode } from './parts';
import { EXAMPLE_USD, rulePicture } from './picture';
import { NumberTile, SheetRow, SheetTile, TapToEdit, Tiles } from './tiles';
import { RulePicture, WhatItDoes } from './WhatItDoes';

export type RuleValues = { coins: TradeCoin[]; params: RuleParams; mode: Mode; name: string };

/** Free cash below this draws the picture with an example amount instead. */
const EXAMPLE_LEAST = 10;
const STOP_LOSS_WHY = 'Every rule that buys needs a stop-loss. It sells a buy once the price falls that far below what it paid, so one fall can’t take much more than that from it.';

/** What the rule builder hands its screen: the sections to show, and what the pinned button needs. */
export type RuleFormParts = {
  /** "What it does": the rule in a sentence and a picture, as it's set now. */
  does: ReactNode;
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

/** How a rule of this kind uses its coins and your money. */
function coinsNote(template: RuleTemplate): string {
  if (!template.buys) {
    return 'Each coin is watched on its own. It sells only what your free pool holds of it (coins you bought by hand or with a rule, not a strategy’s), and needs no coin in the auto-trading permission.';
  }
  if (template.oneCoin) return 'It watches this coin’s price and buys once, with your free cash, when it gets there.';
  return 'Each coin is watched on its own, as if it had its own rule: its own buys and its own limits. It buys with your free cash.';
}

/** The sign a setting is shown with: a take-profit is a rise, a stop-loss a fall. */
export const signOf = (key: string): '+' | '−' | undefined => (key === 'takeProfitPct' ? '+' : key === 'stopLossPct' ? '−' : undefined);

/**
 * The rule builder: what the rule does on top, then each setting as a small box that opens a sheet to change it, how
 * it trades and its name. Used to make a rule and to change one. It hands `children` its pieces and what the screen's
 * pinned button needs, so the screen can keep that button in the thumb zone.
 */
export function RuleForm({
  template,
  coins,
  initial,
  n,
  detail,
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
  /** A line under what it does, after the free cash it uses. */
  detail?: string;
  /** Why the button is off (beyond the form's own checks), such as "Nothing changed yet." */
  disabledReason?: (values: RuleValues) => string | null;
  onSubmit: (values: RuleValues) => void;
  children: (parts: RuleFormParts) => ReactNode;
}) {
  const nav = useNav();
  const { me } = useSession();
  const permission = useApi('permission', api.getPermission);
  const { quotes } = usePrices();
  const free = useAccount().data?.free.cash;
  const [picked, setPicked] = useState<TradeCoin[]>(initial.coins);
  // `base` holds the amount; every other setting is the text in its field, read by readRule.
  const [base, setBase] = useState<RuleParams>(initial.params);
  const [texts, setTexts] = useState(() => paramTexts(template, initial.params));
  const [mode, setMode] = useState<Mode>(initial.mode);
  const [name, setName] = useState(initial.name);
  const usdParam = template.params.find((p) => p.unit === 'usd');
  const initialUsd = usdParam && typeof initial.params[usdParam.key] === 'number' ? String(initial.params[usdParam.key]) : '';
  const [usdText, setUsdText] = useState(initialUsd);

  // A coin we no longer trade still shows, so it can be taken off.
  const gone = picked.filter((c) => !coins.includes(c));
  const setText = (key: string, t: string) => setTexts((old) => ({ ...old, [key]: t }));
  const setAmount = (key: string, usd: number | null) =>
    setBase((old) => {
      const next = { ...old };
      if (usd === null) delete next[key];
      else next[key] = usd;
      return next;
    });
  // A rule that only sells needs the permission but none of its coins in it.
  const need = mode === 'auto' && picked.length && permission.data ? permissionNeed(template.buys ? picked : [], permission.data) : null;
  const read = readRule(template, picked, base, texts);
  const params = read.params;
  const values = { coins: picked, params, mode, name };
  const goneProblem = gone.length ? `Take off ${listText(gone)} to save: we no longer trade ${gone.length === 1 ? 'it' : 'them'}.` : null;
  const problem = read.problem ?? goneProblem ?? disabledReason?.(values) ?? null;
  const over = usdParam ? overTradeLimit(params[usdParam.key] ?? null, me.limits) : null;
  const live = picked[0] ? quotes[picked[0]]?.price : undefined;
  const autoName = read.problem ? null : defaultRuleName(template.template, params, picked);
  const reset = () => {
    setPicked(initial.coins);
    setBase(initial.params);
    setTexts(paramTexts(template, initial.params));
    setMode(initial.mode);
    setName(initial.name);
    setUsdText(initialUsd);
  };

  const tile = (p: TemplateParam) => {
    const value = texts[p.key] ?? '';
    const help = paramHelp(p.key, 'coin', template.template);
    if (p.unit === 'usd') {
      const { usd } = checkAmount(usdText, { min: p.min, max: p.max });
      return (
        <SheetTile key={p.key} id={p.key} label={p.label} help={help} value={usd !== null ? formatOption(usd, 'usd') : usdText || 'Not set'} bad={usd === null}>
          <AmountField
            label={p.label}
            hideLabel
            value={usdText}
            min={p.min}
            max={p.max}
            onChange={(t, v) => {
              setUsdText(t);
              setAmount(p.key, v);
            }}
            hint={`From ${formatUsd(p.min, 0)} to ${formatUsd(p.max, 0)}.`}
          />
          {over ? <Text style={[text.fine, shared.gap8, shared.loss]}>{over}</Text> : null}
        </SheetTile>
      );
    }
    if (p.unit === 'price') {
      const price = parseNumber(value, paramRange(p));
      return (
        <SheetTile key={p.key} id={p.key} label={p.label} help={help} value={price !== null ? formatOption(price, 'price') : value || 'Not set'} bad={price === null}>
          <PriceSetting
            label={p.label}
            symbol={picked[0]}
            now={live}
            whenAbove="the next check (about a minute)"
            pickFirst="Pick a coin first."
            range={paramRange(p)}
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
        unit={p.unit}
        sign={signOf(p.key)}
        options={paramSteps(p)}
        recommended={p.default ?? undefined}
        range={paramRange(p)}
        value={value}
        onChange={(t) => setText(p.key, t)}
        offLabel={p.optional ? 'Off' : undefined}
      />
    );
  };

  const { main, exits } = ruleTiles(template);
  // Drawn with your own free cash, once there's enough for a buy to be worth drawing.
  const picture = rulePicture(template.template, params, free !== undefined && free >= EXAMPLE_LEAST ? free : EXAMPLE_USD, live);
  const num = (at: number) => String(at).padStart(2, '0');
  const modeAt = n + (exits.length ? 2 : 1);
  const does = (
    <WhatItDoes
      summary={canSay(template, params) ? ruleSummary(template.template, params, picked, tappable) : template.summary}
      detail={[template.buys && free !== undefined ? `Uses your free cash, ${formatUsd(free)} now.` : null, detail].filter(Boolean).join(' ')}
      picture={picture ? <RulePicture picture={picture} /> : undefined}
      style={styles.does}
    />
  );
  const fields = (
    <>
      <Section n={num(n)} title={template.buys ? 'Buy' : 'Sell'}>
        <Tiles>
          <SheetTile
            id={PICKED}
            label={template.oneCoin ? 'Coin' : 'Coins'}
            value={!picked.length ? 'None yet' : picked.length <= 3 ? picked.join(', ') : `${picked.length} coins`}
            bad={!picked.length || gone.length > 0}
            wide={main.length % 3 === 1}
            tall
          >
            {template.oneCoin ? (
              <CoinChoice label="Pick one" coins={[...coins, ...gone]} value={picked[0]} onChange={(c) => setPicked([c])} />
            ) : (
              <CoinChoices label="Pick one or more" coins={[...coins, ...gone]} values={picked} onChange={setPicked} />
            )}
            {goneProblem ? <Text style={[text.body, shared.gap16, shared.ink]}>{goneProblem}</Text> : null}
          </SheetTile>
          {main.map(tile)}
        </Tiles>
        {over ? <Text style={[text.fine, shared.gap8, shared.loss]}>{over}</Text> : null}
      </Section>

      {exits.length ? (
        <Section n={num(n + 1)} title={exits.length > 2 ? 'Limit and sell' : 'Sell'} hint={<Hint id="stopLoss" />}>
          <Tiles>{exits.map(tile)}</Tiles>
        </Section>
      ) : null}

      <Section n={num(modeAt)} title="Each trade" hint={<Hint id="howItTrades" />}>
        <Card style={styles.clip}>
          <SheetRow first label="How it trades" value={MODE_NAMES[mode]}>
            <ModeChoice value={mode} onChange={setMode} />
          </SheetRow>
          <SheetRow label="Name" value={name.trim() || autoName || 'Not named yet'}>
            <TextField label="Name (optional)" value={name} onChange={setName} placeholder={autoName ?? 'A name for this rule'} maxLength={60} />
          </SheetRow>
        </Card>
        {need ? (
          <Card padded style={shared.gap8}>
            <View style={shared.head}>
              <Led on tint={color.mustard} />
              <Text style={[text.body, shared.ink, shared.grow]}>{`${permissionText(need)} ${need.kind === 'coins' && need.coins.length < picked.length ? `Its ${listText(need.coins)} trades are` : 'Its trades are'} blocked until it does.`}</Text>
            </View>
            <Button label="Open the auto-trading permission" variant="ghost" onPress={() => nav.push({ name: 'permission' })} style={shared.gap8} />
          </Card>
        ) : null}
        <Details label="Good to know" style={shared.gap8}>
          <Text style={text.fine}>{[coinsNote(template), template.buys ? STOP_LOSS_WHY : null, template.note].filter(Boolean).join('\n\n')}</Text>
        </Details>
      </Section>
    </>
  );

  return <TapToEdit>{children({ does, fields, values, problem, submit: () => onSubmit(values), reset, next: modeAt + 1 })}</TapToEdit>;
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  does: { marginTop: 16 },
});

/** A rule's values for the form. A name we made shows as the field's placeholder, so it follows the coins and settings. */
export const valuesOf = (rule: Rule): RuleValues => ({
  coins: rule.coins,
  params: rule.params,
  mode: rule.mode,
  name: rule.name === defaultRuleName(rule.template, rule.params, rule.coins) ? '' : rule.name,
});
