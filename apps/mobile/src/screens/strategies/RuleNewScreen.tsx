import type { Rule, TradeCoin } from '@osprey/shared';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun } from '../../api/hooks';
import { SuccessMark } from '../../components/Celebrate';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Empty, ErrorBox, PlaceholderBadge, Section } from '../../components/ui';
import { useReducedMotion } from '../../hooks/motion';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { text } from '../../theme';
import { initialParams } from './logic';
import { shared } from './parts';
import { RuleForm, type RuleValues } from './RuleForm';
import { AFTER_RULE_CHANGE } from './RulesScreen';
import { FormSkeleton } from './skeletons';

/** How long the drawn check shows before going back to your rules. */
const SAVED_MS = 900;

/** The rule builder for one template: its settings in steps, a required stop-loss, mode and name. */
export function RuleNewScreen({ template: id }: { template: Rule['template'] }) {
  const { me } = useSession();
  const nav = useNav();
  const reduced = useReducedMotion();
  const templates = useApi('ruleTemplates', api.getRuleTemplates);
  const levels = useApi('riskLevels', api.getRiskLevels);
  const { run, busy } = useRun();
  const [saved, setSaved] = useState(false);
  const template = templates.data?.find((t) => t.template === id);
  const coins = levels.data?.find((l) => l.id === me.riskLevel)?.coins.filter((c): c is TradeCoin => c !== 'USDC');

  const create = async ({ params, mode, name }: RuleValues) => {
    const rule = await run(() => api.createRule({ template: id, params, mode, name: name.trim() || undefined }), {
      invalidates: AFTER_RULE_CHANGE,
      success: 'Rule saved',
    });
    if (rule) setSaved(true);
  };

  // Saved: the check draws itself in the pinned bar (with a light haptic), then back to your rules.
  const { back } = nav;
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(back, reduced ? SAVED_MS / 2 : SAVED_MS);
    return () => clearTimeout(t);
  }, [saved, back, reduced]);

  const title = template ? `New rule: ${template.name}` : 'New rule';
  if (template && coins) {
    return (
      <RuleForm
        template={template}
        coins={coins}
        n={2}
        initial={{ params: initialParams(template, coins[0]), mode: 'approve', name: '' }}
        onSubmit={(v) => void create(v)}
      >
        {({ fields, problem, submit }) => (
          <ScreenFrame
            title={title}
            pinned={
              saved ? (
                <View style={styles.saved} accessibilityLiveRegion="polite" aria-live="polite">
                  <SuccessMark size={32} />
                  <Text style={text.name}>Rule saved</Text>
                </View>
              ) : (
                <Button label="Save rule" variant="primary" onPress={submit} loading={busy} disabledReason={problem} />
              )
            }
          >
            <Section n="01" title={template.name} meta={<PlaceholderBadge />}>
              <Card padded>
                <Text style={text.body}>{template.summary}</Text>
                <Text style={[text.fine, shared.gap8]}>Rules buy with your free cash and sell only what they bought. Pretend money.</Text>
              </Card>
            </Section>
            {fields}
          </ScreenFrame>
        )}
      </RuleForm>
    );
  }

  const failed = templates.error ?? levels.error;
  return (
    <ScreenFrame title={title}>
      {failed ? (
        <ErrorBox
          error={failed}
          onRetry={() => {
            void templates.refresh();
            void levels.refresh();
          }}
          retrying={templates.refreshing || levels.refreshing}
        />
      ) : templates.data && !template ? (
        <Empty title="No such rule" body="This kind of rule isn't offered." action={{ label: 'Back', onPress: nav.back }} />
      ) : (
        <FormSkeleton label="Loading the rule builder" sections={4} />
      )}
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  saved: { height: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12 },
});
