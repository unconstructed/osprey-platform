import type { Rule, TradeCoin } from '@osprey/shared';
import { Text } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Card, Empty, ErrorBox, Loading, PlaceholderBadge, Section } from '../../components/ui';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { text } from '../../theme';
import { initialParams } from './logic';
import { shared } from './parts';
import { RuleForm, type RuleValues } from './RuleForm';
import { AFTER_RULE_CHANGE } from './RulesScreen';

/** The rule builder for one template: its settings in steps, a required stop-loss, mode and name. */
export function RuleNewScreen({ template: id }: { template: Rule['template'] }) {
  const { me } = useSession();
  const nav = useNav();
  const templates = useApi('ruleTemplates', api.getRuleTemplates);
  const levels = useApi('riskLevels', api.getRiskLevels);
  const { run, busy } = useRun();
  const template = templates.data?.find((t) => t.template === id);
  const coins = levels.data?.find((l) => l.id === me.riskLevel)?.coins.filter((c): c is TradeCoin => c !== 'USDC');

  const create = async ({ params, mode, name }: RuleValues) => {
    const rule = await run(() => api.createRule({ template: id, params, mode, name: name.trim() || undefined }), {
      invalidates: AFTER_RULE_CHANGE,
      success: 'Rule saved',
    });
    if (rule) nav.back();
  };

  const failed = templates.error ?? levels.error;
  return (
    <ScreenFrame title={template ? `New rule: ${template.name}` : 'New rule'}>
      {template && coins ? (
        <>
          <Section n="01" title={template.name} meta={<PlaceholderBadge />}>
            <Card padded>
              <Text style={text.body}>{template.summary}</Text>
              <Text style={[text.fine, shared.gap8]}>Rules buy with your free cash and sell only what they bought. Pretend money.</Text>
            </Card>
          </Section>
          <RuleForm
            template={template}
            coins={coins}
            n={2}
            initial={{ params: initialParams(template, coins[0]), mode: 'approve', name: '' }}
            submitLabel="Save rule"
            busy={busy}
            onSubmit={(v) => void create(v)}
          />
        </>
      ) : failed ? (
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
        <Loading label="Loading the rule builder" />
      )}
    </ScreenFrame>
  );
}
