import type { Rule } from '@osprey/shared';

import * as api from '../../api/client';
import { useApi, useCryptoAt, usePaper, useRun } from '../../api/hooks';
import { RunIn, useRunIn } from '../../components/RunIn';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Empty, ErrorBox } from '../../components/ui';
import { useNav } from '../../nav/nav';
import { useKeptDraft } from '../../state/draft';
import { useTradeCoins } from '../../state/session';
import { initialParams } from './logic';
import { RuleForm, type RuleValues } from './RuleForm';
import { AFTER_RULE_CHANGE } from './RulesScreen';
import { FormSkeleton } from './skeletons';

/** The rule builder for one template: what it does, its settings, mode and name. */
export function RuleNewScreen({ template: id }: { template: Rule['template'] }) {
  const nav = useNav();
  const templates = useApi('ruleTemplates', api.getRuleTemplates);
  const { run, busy } = useRun();
  const template = templates.data?.find((t) => t.template === id);
  const at = useCryptoAt();
  const money = usePaper() ? '' : at.rule;
  const coins = [...useTradeCoins()]; // any coin we trade (customers have no risk level since 2026-12-05); real coins on real money

  const runIn = useRunIn();
  const draftKey = `rule:${id}`;
  const kept = useKeptDraft<RuleValues>(draftKey);

  const create = async ({ coins: picked, params, mode, name }: RuleValues) => {
    const rule = await run(() => api.createRule({ template: id, coins: picked, params, mode, name: name.trim() || undefined }), {
      invalidates: AFTER_RULE_CHANGE,
      success: runIn ? `Rule saved in ${runIn.name}` : 'Rule saved',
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
        n={runIn ? 2 : 1}
        detail={`${template.buys ? '' : 'Sells coins you or a rule bought. '}${money}`}
        initial={kept ?? { coins: coins.slice(0, 1), params: initialParams(template), mode: 'approve', name: '' }}
        disabledReason={(v) => runIn?.problem(v.coins) ?? null}
        onSubmit={(v) => void create(v)}
      >
        {({ does, fields, values, problem, submit }) => (
          <ScreenFrame
            title={title}
            pinned={<Button label={runIn ? `Save in ${runIn.name}` : 'Save rule'} variant="primary" onPress={submit} loading={busy} disabledReason={problem} />}
          >
            {does}
            {runIn ? <RunIn n="01" coins={values.coins} draftKey={draftKey} draft={values} /> : null}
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
