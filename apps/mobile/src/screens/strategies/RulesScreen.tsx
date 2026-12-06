import type { Rule } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun, type ApiKey } from '../../api/hooks';
import { Icon } from '../../components/Icon';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Appear, Button, Card, ConfirmSheet, Led, Loaded, Meta, ModeBadge, Section, Tap } from '../../components/ui';
import { useLayout } from '../../hooks/layout';
import { usePullToRefresh } from '../../hooks/refresh';
import { formatWhen } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { color, text } from '../../theme';
import { deleteRuleFacts, ruleBuys, ruleSummary } from './logic';
import { shared } from './parts';
import { RuleCardsSkeleton, TemplatesSkeleton } from './skeletons';

export const AFTER_RULE_CHANGE: ApiKey[] = ['rules', 'activity', 'approvals'];

/** Your rules (mode, status, lots, last run) with pause, resume and delete; and the templates for a new one. */
export function RulesScreen() {
  const nav = useNav();
  const rules = useApi('rules', api.getRules);
  const templates = useApi('ruleTemplates', api.getRuleTemplates);
  const { run, busy } = useRun();
  const [deleting, setDeleting] = useState<Rule | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const refresh = usePullToRefresh(
    () => {
      void rules.refresh();
      void templates.refresh();
    },
    rules.refreshing || templates.refreshing,
  );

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
    <ScreenFrame title="Rules" refresh={refresh}>
      <Section
        n="01"
        title="Your rules"
        meta={rules.data?.length ? <Meta>{`${rules.data.filter((r) => r.status === 'active').length} of ${rules.data.length} on`}</Meta> : undefined}
      >
        <Loaded q={rules} label="Loading your rules" skeleton={<RuleCardsSkeleton />}>
          {(list) =>
            list.length === 0 ? (
              <Card padded>
                <Text style={text.name}>No rules yet</Text>
                <Text style={[text.body, shared.gap4]}>A rule trades a coin for you when its price moves: it buys when a coin falls or reaches your price, or sells when it rises or falls from its high. Pick a kind below.</Text>
              </Card>
            ) : (
              <View style={shared.stack}>
                {list.map((rule, i) => (
                  <Appear key={rule.id} index={i}>
                    <RuleCard
                      rule={rule}
                      busy={working === rule.id}
                      onOpen={() => nav.push({ name: 'rule', id: rule.id })}
                      onToggle={() => void setStatus(rule, rule.status === 'active' ? 'paused' : 'active')}
                      onDelete={() => setDeleting(rule)}
                    />
                  </Appear>
                ))}
              </View>
            )
          }
        </Loaded>
      </Section>

      <Section n="02" title="New rule">
        <Loaded q={templates} label="Loading the rule types" skeleton={<TemplatesSkeleton />}>
          {(list) => (
            <View style={shared.stack}>
              {list.map((t) => (
                <Card key={t.template} padded>
                  <Text style={text.heading}>{t.name}</Text>
                  <Text style={[text.body, shared.gap4]}>{t.summary}</Text>
                  <Text style={[text.fine, shared.gap8]}>{`${t.note}${t.buys ? ' A stop-loss is required.' : ''}`}</Text>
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
        body={deleting ? deleteRuleFacts(deleting) : undefined}
        confirmLabel="Delete rule"
        cancelLabel="Keep rule"
        danger
        busy={busy}
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && void remove(deleting)}
      />
    </ScreenFrame>
  );
}

/** One rule: its light and mode, name, what it does, its lots and last trade; then Pause and Delete. */
function RuleCard({ rule, busy, onOpen, onToggle, onDelete }: { rule: Rule; busy: boolean; onOpen: () => void; onToggle: () => void; onDelete: () => void }) {
  const { cardPad } = useLayout();
  const on = rule.status === 'active';
  const lots = rule.lots.length;
  return (
    <Card style={styles.clip}>
      <Tap
        onPress={onOpen}
        feedback="highlight"
        insetRing
        accessibilityRole="button"
        accessibilityLabel={`${rule.name}, ${on ? 'on' : 'paused'}. ${ruleSummary(rule.template, rule.params, rule.coins)} Open`}
        style={{ padding: cardPad, paddingBottom: 12 }}
      >
        <View style={shared.between}>
          <View style={shared.head}>
            <Led on={on} tint={on ? color.accent : color.mustard} />
            <Text style={[text.label, shared.ink]}>{on ? 'On' : 'Paused'}</Text>
            <ModeBadge mode={rule.mode} />
          </View>
          <Icon name="chevron" color={color.ink2} />
        </View>
        <Text style={[text.heading, shared.gap12]}>{rule.name}</Text>
        <Text style={[text.body, styles.summary]} numberOfLines={2}>
          {ruleSummary(rule.template, rule.params, rule.coins)}
        </Text>
        <Text style={[text.small, shared.gap12]}>
          {`${ruleBuys(rule.template) ? `${lots ? `${lots} open ${lots === 1 ? 'lot' : 'lots'}` : 'No open lots'} · ` : 'Sells only · '}${rule.lastRunAt ? `last traded ${formatWhen(rule.lastRunAt)}` : 'no trades yet'}`}
        </Text>
      </Tap>
      <View style={[shared.buttons, { paddingHorizontal: cardPad, paddingBottom: cardPad, paddingTop: 4 }]}>
        <Button label={on ? 'Pause' : 'Resume'} icon={on ? 'pause' : 'play'} variant="secondary" onPress={onToggle} loading={busy} style={shared.grow} />
        <Button label="Delete" variant="ghost" onPress={onDelete} style={shared.grow} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  summary: { marginTop: 4, fontSize: 14, lineHeight: 20 },
});
