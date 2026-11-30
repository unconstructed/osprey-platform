import type { Rule } from '@osprey/shared';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun, type ApiKey } from '../../api/hooks';
import { Icon } from '../../components/Icon';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, Led, Loaded, ModeBadge, PlaceholderBadge, Section } from '../../components/ui';
import { formatWhen } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { ruleSummary } from './logic';
import { shared } from './parts';

export const AFTER_RULE_CHANGE: ApiKey[] = ['rules', 'activity', 'approvals'];

/** Your rules (mode, status, lots, last run) with pause, resume and delete; and the two templates for a new one. */
export function RulesScreen() {
  const nav = useNav();
  const rules = useApi('rules', api.getRules);
  const templates = useApi('ruleTemplates', api.getRuleTemplates);
  const { run, busy } = useRun();
  const [deleting, setDeleting] = useState<Rule | null>(null);
  const [working, setWorking] = useState<string | null>(null);

  const setStatus = async (rule: Rule, status: Rule['status']) => {
    setWorking(rule.id);
    await run(() => api.updateRule(rule.id, { status }), { invalidates: AFTER_RULE_CHANGE, success: status === 'paused' ? 'Rule paused' : 'Rule on again' });
    setWorking(null);
  };
  const remove = async (rule: Rule) => {
    await run(() => api.deleteRule(rule.id), { invalidates: AFTER_RULE_CHANGE, success: 'Rule deleted' });
    setDeleting(null);
  };

  return (
    <ScreenFrame title="Rules">
      <Section n="01" title="Your rules">
        <Loaded q={rules} label="Loading your rules">
          {(list) =>
            list.length === 0 ? (
              <Card padded>
                <Text style={text.body}>No rules yet. Pick one below: it buys with your free cash when a coin falls, and sells with a stop-loss.</Text>
              </Card>
            ) : (
              <View style={shared.stack}>
                {list.map((rule) => (
                  <RuleCard
                    key={rule.id}
                    rule={rule}
                    busy={working === rule.id}
                    onOpen={() => nav.push({ name: 'rule', id: rule.id })}
                    onToggle={() => void setStatus(rule, rule.status === 'active' ? 'paused' : 'active')}
                    onDelete={() => setDeleting(rule)}
                  />
                ))}
              </View>
            )
          }
        </Loaded>
      </Section>

      <Section n="02" title="New rule" meta={<PlaceholderBadge label="Placeholder ranges" />}>
        <Loaded q={templates} label="Loading the rule types">
          {(list) => (
            <View style={shared.stack}>
              {list.map((t) => (
                <Card key={t.template} padded>
                  <Text style={text.heading}>{t.name}</Text>
                  <Text style={[text.body, shared.gap4]}>{t.summary}</Text>
                  <Text style={[text.fine, shared.gap8]}>{`${t.note} A stop-loss is required.`}</Text>
                  <Button label={`Build “${t.name}”`} variant="secondary" onPress={() => nav.push({ name: 'ruleNew', template: t.template })} style={shared.gap16} />
                </Card>
              ))}
            </View>
          )}
        </Loaded>
      </Section>

      <ConfirmSheet
        visible={deleting !== null}
        title={deleting ? `Delete “${deleting.name}”?` : ''}
        body="It stops for good and its approvals are cancelled. Coins it bought stay in your free pool and nothing is sold, so its stop-loss no longer watches them."
        confirmLabel="Delete"
        danger
        busy={busy}
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && void remove(deleting)}
      />
    </ScreenFrame>
  );
}

function RuleCard({ rule, busy, onOpen, onToggle, onDelete }: { rule: Rule; busy: boolean; onOpen: () => void; onToggle: () => void; onDelete: () => void }) {
  const on = rule.status === 'active';
  const lots = rule.lots.length;
  return (
    <Card padded>
      <Pressable onPress={onOpen} accessibilityRole="button" accessibilityLabel={`${rule.name}, open`}>
        <View style={shared.between}>
          <View style={shared.head}>
            <Led on={on} tint={on ? color.accent : color.mustard} />
            <Text style={text.label}>{on ? 'On' : 'Paused'}</Text>
            <ModeBadge mode={rule.mode} />
          </View>
          <Icon name="chevron" color={color.ink2} />
        </View>
        <Text style={[text.heading, shared.gap8]}>{rule.name}</Text>
        <Text style={[text.body, shared.gap4]}>{ruleSummary(rule.template, rule.params)}</Text>
        <Text style={[text.fine, shared.gap8]}>
          {`${lots ? `${lots} open ${lots === 1 ? 'lot' : 'lots'}` : 'No open lots'} · ${rule.lastRunAt ? `last traded ${formatWhen(rule.lastRunAt)}` : 'no trades yet'}`}
        </Text>
      </Pressable>
      <View style={[shared.buttons, shared.gap16]}>
        <Button label={on ? 'Pause' : 'Resume'} icon={on ? 'pause' : 'play'} variant="secondary" onPress={onToggle} loading={busy} style={shared.grow} />
        <Button label="Delete" variant="ghost" onPress={onDelete} style={shared.grow} />
      </View>
    </Card>
  );
}
