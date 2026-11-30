import type { Rule, RuleTemplate, TradeCoin } from '@osprey/shared';
import { useState } from 'react';
import { Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi } from '../../api/hooks';
import { AmountField, Button, Card, Choice, Led, PlaceholderBadge, Section, TextField } from '../../components/ui';
import { levelCutNote, overTradeLimit } from '../../lib/buyLimits';
import { formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { defaultRuleName, paramSteps, paramText, permissionNeed, ruleProblem, ruleSummary, type RuleParams } from './logic';
import { ModeChoice, permissionText, shared, type Mode } from './parts';

export type RuleValues = { params: RuleParams; mode: Mode; name: string };

const STOP_LOSS_WHY =
  'Required on every rule. Each buy is sold if the price falls this far below what it paid, so one fall can’t take more than this from that buy.';

/**
 * The rule builder: the coin, each setting in steps (or an amount), the stop-loss (required, and it says why), mode
 * and name. Used to make a rule and to change one.
 */
export function RuleForm({
  template,
  coins,
  initial,
  n,
  submitLabel,
  busy,
  disabledReason,
  onSubmit,
}: {
  template: RuleTemplate;
  /** The coins of your level. */
  coins: TradeCoin[];
  initial: RuleValues;
  /** The first section's number. */
  n: number;
  submitLabel: string;
  busy: boolean;
  /** Why the button is off (beyond the form's own checks), such as "Nothing changed yet." */
  disabledReason?: (values: RuleValues) => string | null;
  onSubmit: (values: RuleValues) => void;
}) {
  const nav = useNav();
  const { me } = useSession();
  const permission = useApi('permission', api.getPermission);
  const levels = useApi('riskLevels', api.getRiskLevels);
  const cutNote = levelCutNote(levels.data?.find((l) => l.id === me.riskLevel));
  const [params, setParams] = useState<RuleParams>(initial.params);
  const [mode, setMode] = useState<Mode>(initial.mode);
  const [name, setName] = useState(initial.name);
  const usdParam = template.params.find((p) => p.unit === 'usd');
  const [usdText, setUsdText] = useState(usdParam && typeof initial.params[usdParam.key] === 'number' ? String(initial.params[usdParam.key]) : '');

  const coin = typeof params.coin === 'string' ? (params.coin as TradeCoin) : undefined;
  const coinOptions = coin && !coins.includes(coin) ? [...coins, coin] : coins;
  const set = (key: string, value: number | string | null) =>
    setParams((old) => {
      const next = { ...old };
      if (value === null) delete next[key];
      else next[key] = value;
      return next;
    });
  const need = mode === 'auto' && coin && permission.data ? permissionNeed([coin], permission.data) : null;
  const values = { params, mode, name };
  const problem = ruleProblem(template, params) ?? disabledReason?.(values) ?? null;
  const num = (n: number) => String(n).padStart(2, '0');

  return (
    <>
      <Section n={num(n)} title="Coin">
        <Card padded>
          <Choice<TradeCoin> options={coinOptions} value={coin} onChange={(c) => set('coin', c)} />
          <Text style={[text.fine, shared.gap8]}>Coins of your risk level. It buys with your free cash.</Text>
          {coin && !coins.includes(coin) ? <Text style={[text.body, shared.gap8, shared.ink]}>{`${coin} isn't part of your level any more: pick another coin to save.`}</Text> : null}
        </Card>
      </Section>

      <Section n={num(n + 1)} title="Settings" meta={<PlaceholderBadge label="Placeholder ranges" />}>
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
                const current = typeof v === 'number' ? v : null;
                const steps: (number | null)[] = paramSteps(p, current);
                return (
                  <Choice<number | null>
                    key={p.key}
                    label={p.label}
                    options={p.optional ? [null, ...steps] : steps}
                    value={current === null && !p.optional ? undefined : current}
                    format={(o) => (o === null ? 'Off' : paramText(o, p.unit))}
                    onChange={(o) => set(p.key, o)}
                  />
                );
              })}
          </View>
          <Text style={[text.fine, shared.gap16]}>{template.note}</Text>
          {cutNote ? <Text style={[text.fine, shared.gap8]}>{cutNote}</Text> : null}
        </Card>
      </Section>

      {template.params
        .filter((p) => p.key === 'stopLossPct')
        .map((p) => (
          <Section key={p.key} n={num(n + 2)} title="Stop-loss" meta={<Text style={text.label}>Required</Text>}>
            <Card padded>
              <Choice<number>
                label={p.label}
                options={paramSteps(p, typeof params[p.key] === 'number' ? (params[p.key] as number) : null)}
                value={typeof params[p.key] === 'number' ? (params[p.key] as number) : undefined}
                format={(o) => paramText(o, p.unit)}
                onChange={(o) => set(p.key, o)}
              />
              <Text style={[text.body, shared.gap8]}>{STOP_LOSS_WHY}</Text>
            </Card>
          </Section>
        ))}

      <Section n={num(n + 3)} title="How it trades">
        <Card padded>
          <ModeChoice value={mode} onChange={setMode} />
          {need ? (
            <View style={shared.gap16}>
              <View style={shared.head}>
                <Led on tint={color.mustard} />
                <Text style={[text.body, shared.ink, shared.grow]}>{`${permissionText(need)} Its trades are blocked until it does.`}</Text>
              </View>
              <Button label="Open the auto-trading permission" variant="ghost" onPress={() => nav.push({ name: 'permission' })} style={shared.gap8} />
            </View>
          ) : null}
        </Card>
      </Section>

      <Section n={num(n + 4)} title="Name">
        <Card padded>
          <TextField label="Name (optional)" value={name} onChange={setName} placeholder={coin ? defaultRuleName(template.template, params) : 'A name for this rule'} maxLength={60} />
          {!problem ? <Text style={[text.body, shared.gap16]}>{ruleSummary(template.template, params)}</Text> : null}
          <Button label={submitLabel} variant="primary" onPress={() => onSubmit(values)} loading={busy} disabledReason={problem} style={shared.gap16} />
        </Card>
      </Section>
    </>
  );
}

/** A rule's values for the form. */
export const valuesOf = (rule: Rule): RuleValues => ({ params: rule.params, mode: rule.mode, name: rule.name });
