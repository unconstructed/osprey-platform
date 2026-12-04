import type { Rule, RuleTemplate, TradeCoin } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Appear, Button, Card, ConfirmSheet, Empty, ErrorBox, Led, Loaded, ModeBadge, PlaceholderBadge, Row, Section } from '../../components/ui';
import { formatPrice, formatQty, formatWhen } from '../../lib/format';
import { haptics } from '../../lib/haptics';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { changedParams, deleteRuleFacts, fillsOf, formatDay, ruleSummary, stopPrice } from './logic';
import { FillRows, shared } from './parts';
import { RuleForm, valuesOf, type RuleValues } from './RuleForm';
import { RowsSkeleton } from '../home/skeletons';
import { AFTER_RULE_CHANGE } from './RulesScreen';
import { FormSkeleton } from './skeletons';

/** One rule: what it does, its open lots, change it, its trades, pause and delete. */
export function RuleScreen({ id }: { id: string }) {
  const { me } = useSession();
  const nav = useNav();
  const rules = useApi('rules', api.getRules);
  const templates = useApi('ruleTemplates', api.getRuleTemplates);
  const levels = useApi('riskLevels', api.getRiskLevels);
  const rule = rules.data?.find((r) => r.id === id);
  const template = templates.data?.find((t) => t.template === rule?.template);
  const coins = levels.data?.find((l) => l.id === me.riskLevel)?.coins.filter((c): c is TradeCoin => c !== 'USDC');
  const failed = templates.error ?? levels.error;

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
              onRetry={() => {
                void templates.refresh();
                void levels.refresh();
              }}
              retrying={templates.refreshing || levels.refreshing}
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
  const on = rule.status === 'active';
  const stopLoss = Number(rule.params.stopLossPct);
  const takeProfit = rule.params.takeProfitPct !== undefined ? Number(rule.params.takeProfitPct) : null;

  const patchOf = (v: RuleValues) => {
    const params = changedParams(rule.params, v.params);
    return {
      ...(Object.keys(params).length ? { params: params as Rule['params'] } : {}),
      ...(v.mode !== rule.mode ? { mode: v.mode } : {}),
      ...(v.name.trim() && v.name.trim() !== rule.name ? { name: v.name.trim() } : {}),
    };
  };
  const save = async (v: RuleValues) => {
    const saved = await run(() => api.updateRule(rule.id, patchOf(v)), { invalidates: AFTER_RULE_CHANGE, success: 'Changes saved' });
    if (saved) haptics.success();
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
      n={3}
      initial={valuesOf(rule)}
      disabledReason={(v) => (Object.keys(patchOf(v)).length ? null : 'Nothing changed yet.')}
      onSubmit={(v) => void save(v)}
    >
      {({ fields, values, problem, submit, reset }) => {
        // Undo and Save come up in the thumb zone once something differs from the saved rule.
        const pinned = Object.keys(patchOf(values)).length ? (
          <Appear>
            <View style={shared.buttons}>
              <Button label="Undo changes" variant="secondary" onPress={reset} style={styles.undo} />
              <Button
                label="Save changes"
                variant="primary"
                onPress={submit}
                loading={busy && !deleting}
                disabled={problem !== null}
                accessibilityLabel={problem ? `Save changes. ${problem}` : undefined}
                style={styles.save}
              />
            </View>
            {problem ? <Text style={[text.fine, shared.gap8]}>{problem}</Text> : null}
          </Appear>
        ) : undefined;
        return (
          <ScreenFrame title={rule.name} pinned={pinned}>
            <Section n="01" title={template.name} meta={<PlaceholderBadge />}>
              <Card padded>
                <View style={shared.between}>
                  <View style={shared.head}>
                    <Led on={on} tint={on ? color.accent : color.mustard} />
                    <Text style={text.label}>{on ? 'On' : 'Paused'}</Text>
                  </View>
                  <ModeBadge mode={rule.mode} />
                </View>
                <Text style={[text.heading, shared.gap8]}>{rule.name}</Text>
                <Text style={[text.body, shared.gap4]}>{ruleSummary(rule.template, rule.params)}</Text>
                <Text style={[text.fine, shared.gap8]}>
                  {`Made ${formatDay(rule.createdAt)} · ${rule.lastRunAt ? `last traded ${formatWhen(rule.lastRunAt)}` : 'no trades yet'}`}
                </Text>
              </Card>
            </Section>

            <Section n="02" title="Open lots">
              {rule.lots.length === 0 ? (
                <Card padded>
                  <Text style={text.body}>No open lots. Each buy opens one; it is sold at the stop-loss{takeProfit !== null ? ' or the take-profit' : ''}.</Text>
                </Card>
              ) : (
                <Card>
                  {rule.lots.map((lot, i) => (
                    <Row
                      key={`${lot.at}-${i}`}
                      first={i === 0}
                      label={`${formatQty(lot.qty)} ${lot.coin} at ${formatPrice(lot.buyPrice)}`}
                      detail={`Bought ${formatWhen(lot.at)} · sells below ${formatPrice(stopPrice(lot.buyPrice, stopLoss))}${takeProfit !== null ? ` or above ${formatPrice(lot.buyPrice * (1 + takeProfit / 100))}` : ''}`}
                    />
                  ))}
                </Card>
              )}
            </Section>


            {fields}

            <Section n="08" title="Its trades">
              <Loaded q={activity} label="Loading its trades" skeleton={<RowsSkeleton label="Loading its trades" rows={2} />}>
                {(list) => <FillRows entries={fillsOf(list, { ruleId: rule.id }).slice(0, 20)} empty="No trades yet by this rule." />}
              </Loaded>
            </Section>

            <Section n="09" title="Pause or delete">
              <Card padded>
                <Text style={text.body}>{on ? 'Pausing stops its buys and its stop-loss sells until you resume.' : 'Resume to let it trade again.'}</Text>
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

const styles = StyleSheet.create({
  undo: { flex: 1 },
  save: { flex: 1.618 },
});
