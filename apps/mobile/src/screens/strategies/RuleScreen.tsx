import type { Rule, RuleTemplate, TradeCoin } from '@osprey/shared';
import { useState } from 'react';
import { Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { SavedBar, UndoSaveBar, useSavedFlash } from '../../components/SavedBar';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, Empty, ErrorBox, Led, Loaded, ModeBadge, Row, Section } from '../../components/ui';
import { formatPrice, formatQty, formatWhen } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { useTradeCoins } from '../../state/session';
import { color, text } from '../../theme';
import { changedParams, coinExits, deleteRuleFacts, fillsOf, formatDay, stopPrice } from './logic';
import { FillRows, shared } from './parts';
import { RuleForm, valuesOf, type RuleValues } from './RuleForm';
import { RowsSkeleton } from '../home/skeletons';
import { AFTER_RULE_CHANGE } from './RulesScreen';
import { FormSkeleton } from './skeletons';

/** One rule: what it does, what it holds, change it, its trades, pause and delete. */
export function RuleScreen({ id }: { id: string }) {
  const nav = useNav();
  const rules = useApi('rules', api.getRules);
  const templates = useApi('ruleTemplates', api.getRuleTemplates);
  const rule = rules.data?.find((r) => r.id === id);
  const template = templates.data?.find((t) => t.template === rule?.template);
  const coins = [...useTradeCoins()]; // any coin we trade (customers have no risk level since 2026-12-05)
  const failed = templates.error;

  // Loaded: its own frame, so Save can be pinned.
  if (rule && template && coins) return <Manage rule={rule} template={template} coins={coins} />;
  return (
    <ScreenFrame title={rule?.name ?? 'Rule'}>
      <Loaded q={rules} label="Loading the rule" skeleton={<FormSkeleton label="Loading the rule" sections={2} />}>
        {() =>
          !rule ? (
            <Section n="01" title="Rule">
              <Empty title="This rule is gone" body="It was deleted. Coins it bought stay in your free pool." action={{ label: 'Back', onPress: nav.back }} />
            </Section>
          ) : failed ? (
            <ErrorBox
              error={failed}
              onRetry={() => void templates.refresh()}
              retrying={templates.refreshing}
            />
          ) : (
            <FormSkeleton label="Loading the rule" sections={2} />
          )
        }
      </Loaded>
    </ScreenFrame>
  );
}

function Manage({ rule, template, coins }: { rule: Rule; template: RuleTemplate; coins: TradeCoin[] }) {
  const nav = useNav();
  const { run, busy } = useRun();
  const activity = useApi('activity:recent100', () => api.getActivity({ limit: 100 }));
  const [deleting, setDeleting] = useState(false);
  const [saved, flash] = useSavedFlash();
  const on = rule.status === 'active';
  const stopLoss = Number(rule.params.stopLossPct);
  const together = rule.template === 'buy_the_dip';
  const takeProfit = rule.params.takeProfitPct !== undefined ? Number(rule.params.takeProfitPct) : null;

  const patchOf = (v: RuleValues) => {
    const params = changedParams(rule.params, v.params);
    return {
      ...(v.coins.join() !== rule.coins.join() ? { coins: v.coins } : {}),
      ...(Object.keys(params).length ? { params } : {}),
      ...(v.mode !== rule.mode ? { mode: v.mode } : {}),
      // Empty is our name (valuesOf), which follows the coins and settings: clearing your own name hands it back to us.
      ...(v.name.trim() !== valuesOf(rule).name && v.name.trim() !== rule.name ? { name: v.name.trim() } : {}),
    };
  };
  const save = async (v: RuleValues) => {
    const done = await run(() => api.updateRule(rule.id, patchOf(v)), { invalidates: AFTER_RULE_CHANGE });
    // The check draws itself in the pinned bar (with a light haptic).
    if (done) flash();
  };
  const toggle = () =>
    run(() => api.updateRule(rule.id, { status: on ? 'paused' : 'active' }), { invalidates: AFTER_RULE_CHANGE, success: on ? 'Rule paused' : 'Rule on again' });
  const remove = async () => {
    const ok = await run(() => api.deleteRule(rule.id), { invalidates: AFTER_RULE_CHANGE, success: 'Rule deleted' });
    setDeleting(false);
    if (ok) nav.back();
  };

  return (
    <RuleForm
      key={rule.id}
      template={template}
      coins={coins}
      n={template.buys ? 3 : 2}
      initial={valuesOf(rule)}
      disabledReason={(v) => (Object.keys(patchOf(v)).length ? null : 'Nothing changed yet.')}
      onSubmit={(v) => void save(v)}
    >
      {({ does, fields, values, problem, submit, reset, next }) => {
        // Undo and Save come up in the thumb zone once something differs from the saved rule.
        const pinned = saved ? (
          <SavedBar label="Changes saved" />
        ) : Object.keys(patchOf(values)).length ? (
          <UndoSaveBar onUndo={reset} onSave={submit} busy={busy && !deleting} problem={problem} />
        ) : undefined;
        return (
          <ScreenFrame title={rule.name} pinned={pinned}>
            {does}
            <Section n="01" title="Status">
              <Card padded>
                <View style={shared.between}>
                  <View style={shared.head}>
                    <Led on={on} tint={on ? color.accent : color.mustard} />
                    <Text style={text.label}>{on ? 'On' : 'Paused'}</Text>
                  </View>
                  <ModeBadge mode={rule.mode} />
                </View>
                <Text style={[text.fine, shared.gap8]}>
                  {`Made ${formatDay(rule.createdAt)} · ${rule.lastRunAt ? `last traded ${formatWhen(rule.lastRunAt)}` : 'no trades yet'}`}
                </Text>
              </Card>
            </Section>

            {template.buys ? (
            <Section n="02" title="Open buys" hint={<Hint id="openLots" />}>
              {rule.lots.length === 0 ? (
                <Card padded>
                  <Text style={text.body}>None yet. What it buys shows here until its stop-loss{takeProfit !== null ? ' or take-profit' : ''} sells it.</Text>
                </Card>
              ) : (
                <Card>
                  {rule.lots.map((lot, i) => (
                    <Row
                      key={`${lot.at}-${i}`}
                      first={i === 0}
                      label={`${formatQty(lot.qty)} ${lot.coin} at ${formatPrice(lot.buyPrice)}`}
                      detail={`Bought ${formatWhen(lot.at)}${together ? '' : ` · sells below ${formatPrice(stopPrice(lot.buyPrice, stopLoss))}${takeProfit !== null ? ` or above ${formatPrice(lot.buyPrice * (1 + takeProfit / 100))}` : ''}`}`}
                    />
                  ))}
                  {together
                    ? coinExits(rule).map((e) => (
                        <Row
                          key={e.coin}
                          label={`Sells all ${e.coin} below ${formatPrice(e.stop)}${e.take !== null ? ` or above ${formatPrice(e.take)}` : ''}`}
                          detail={`From the ${formatPrice(e.average)} average paid`}
                        />
                      ))
                    : null}
                </Card>
              )}
            </Section>
            ) : null}

            {fields}

            <Section n={String(next).padStart(2, '0')} title="Its trades">
              <Loaded q={activity} label="Loading its trades" skeleton={<RowsSkeleton label="Loading its trades" rows={2} />}>
                {(list) => <FillRows entries={fillsOf(list, { ruleId: rule.id }).slice(0, 20)} empty="No trades yet by this rule." />}
              </Loaded>
            </Section>

            <Section n={String(next + 1).padStart(2, '0')} title="Pause or delete">
              <Card padded>
                <Text style={text.body}>
                  {!on ? 'Resume to let it trade again.' : template.buys ? 'Pausing stops its buys and its stop-loss sells until you resume.' : 'Pausing stops its sells until you resume.'}
                </Text>
                <Button label={on ? 'Pause' : 'Resume'} icon={on ? 'pause' : 'play'} variant="secondary" onPress={() => void toggle()} loading={busy && !deleting} style={shared.gap16} />
                <Button label="Delete this rule" variant="danger" onPress={() => setDeleting(true)} style={shared.gap16} />
              </Card>
            </Section>

            <ConfirmSheet
              visible={deleting}
              title={`Delete “${rule.name}”?`}
              body={deleteRuleFacts(rule)}
              confirmLabel="Delete rule"
              cancelLabel="Keep rule"
              danger
              busy={busy}
              onCancel={() => setDeleting(false)}
              onConfirm={() => void remove()}
            />
          </ScreenFrame>
        );
      }}
    </RuleForm>
  );
}
