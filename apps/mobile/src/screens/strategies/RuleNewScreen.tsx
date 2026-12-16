import type { Rule } from '@osprey/shared';
import { Text } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Empty, ErrorBox, Section } from '../../components/ui';
import { useNav } from '../../nav/nav';
import { text } from '../../theme';
import { useSession, useTradeCoins } from '../../state/session';
import { initialParams } from './logic';
import { shared } from './parts';
import { RuleForm, type RuleValues } from './RuleForm';
import { AFTER_RULE_CHANGE } from './RulesScreen';
import { FormSkeleton } from './skeletons';

/** The rule builder for one template: its settings as quick picks or typed, a required stop-loss, mode and name. */
export function RuleNewScreen({ template: id }: { template: Rule['template'] }) {
  const nav = useNav();
  const templates = useApi('ruleTemplates', api.getRuleTemplates);
  const { run, busy } = useRun();
  const template = templates.data?.find((t) => t.template === id);
  const coins = [...useTradeCoins()]; // any coin we trade (customers have no risk level since 2026-12-05); real coins on real money
  const real = useSession().mode === 'real';

  const create = async ({ coins: picked, params, mode, name }: RuleValues) => {
    const rule = await run(() => api.createRule({ template: id, coins: picked, params, mode, name: name.trim() || undefined }), {
      invalidates: AFTER_RULE_CHANGE,
      success: 'Rule saved',
    });
    // Back to your rules at once; the toast says it's saved.
    if (rule) nav.back();
  };

  const title = template ? `New rule: ${template.name}` : 'New rule';
  if (template && coins) {
    return (
      <RuleForm
        template={template}
        coins={coins}
        n={2}
        initial={{ coins: coins.slice(0, 1), params: initialParams(template), mode: 'approve', name: '' }}
        onSubmit={(v) => void create(v)}
      >
        {({ fields, problem, submit }) => (
          <ScreenFrame
            title={title}
            pinned={<Button label="Save rule" variant="primary" onPress={submit} loading={busy} disabledReason={problem} />}
          >
            <Section n="01" title={template.name}>
              <Card padded>
                <Text style={text.body}>{template.summary}</Text>
                <Text style={[text.fine, shared.gap8]}>
                  {template.buys
                    ? `Rules buy with your free cash and sell only what they bought. ${real ? 'Real money, swapped on Base.' : 'Pretend money.'}`
                    : `It sells coins your free pool holds, whoever bought them there: you or a rule. ${real ? 'Real money, swapped on Base.' : 'Pretend money.'}`}
                </Text>
              </Card>
            </Section>
            {fields}
          </ScreenFrame>
        )}
      </RuleForm>
    );
  }

  const failed = templates.error;
  return (
    <ScreenFrame title={title}>
      {failed ? (
        <ErrorBox
          error={failed}
          onRetry={() => void templates.refresh()}
          retrying={templates.refreshing}
        />
      ) : templates.data && !template ? (
        <Empty title="No such rule" body="This kind of rule isn't offered." action={{ label: 'Back', onPress: nav.back }} />
      ) : (
        <FormSkeleton label="Loading the rule builder" sections={4} />
      )}
    </ScreenFrame>
  );
}
