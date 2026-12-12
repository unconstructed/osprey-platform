import type { Strategy, Subscription } from '@osprey/shared';
import { useState } from 'react';
import { Text, View } from 'react-native';

import * as api from '../../api/client';
import { useAccount, useApi, useRun, type ApiKey } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { SavedBar, UndoSaveBar, useSavedFlash } from '../../components/SavedBar';
import { ScreenFrame } from '../../components/ScreenFrame';
import { subscriptionStatus } from '../../components/StrategiesCard';
import { AmountField, Button, Card, ConfirmSheet, Details, Empty, ErrorBox, Led, Loaded, ModeBadge, MoneyText, Section, StaleNote } from '../../components/ui';
import { checkAmount, formatSignedUsd, formatUsd, readsAsLoss } from '../../lib/format';
import { runState } from '../../lib/runState';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { changedSettings, DEFAULT_FEE_BUDGET, FEE_BUDGET_HELP, FEE_BUDGET_PICKS, FEE_BUDGET_RANGE, feeBudgetText, feesText, fillsOf, formatDay, isCustom, LEVEL_NAMES, levelFit, LOSS_LIMIT_RANGE, listText, mixPreview, mixText, numberProblem, ownMixTargets, parseNumber, permissionNeed, readSettings, settingTexts, stopFacts, subscriptionCoins } from './logic';
import { FillRows, MixBar, ModeChoice, NumberSetting, PoolRows, permissionText, SettingFields, shared, type Mode } from './parts';
import { ValueSkeleton } from './skeletons';

const MIN_ALLOCATION = 10;
const AFTER_CHANGE: ApiKey[] = ['subscriptions', 'account', 'activity', 'approvals', 'inbox'];

/** Manage a subscription: value, fees, holdings, recent fills, change settings, mode, allocation, loss limit and fee budget, pause, stop. */
export function SubscriptionScreen({ id }: { id: string }) {
  const nav = useNav();
  const subs = useApi('subscriptions', api.getSubscriptions);
  const sub = subs.data?.find((s) => s.id === id);
  const strategy = useApi(sub ? `strategy:${sub.strategy}` : null, () => api.getStrategy(sub?.strategy ?? ''));

  // Loaded: its own frame, so Save can be pinned.
  if (sub && strategy.data) return <Manage sub={sub} strategy={strategy.data} stale={subs.error ?? strategy.error} />;
  return (
    <ScreenFrame title={strategy.data?.name ?? 'Your subscription'}>
      <Loaded q={subs} label="Loading your subscription" skeleton={<ValueSkeleton />}>
        {() =>
          !sub ? (
            <Section n="01" title="Your subscription">
              <Empty title="Not running any more" body="This strategy was stopped. Its money is back in your free pool." action={{ label: 'Back', onPress: nav.back }} />
            </Section>
          ) : strategy.error ? (
            <ErrorBox error={strategy.error} onRetry={() => void strategy.refresh()} retrying={strategy.refreshing} />
          ) : (
            <ValueSkeleton />
          )
        }
      </Loaded>
    </ScreenFrame>
  );
}

/** `stale`: a refresh failed, so what's shown may be old (Loaded's note, drawn here as this screen has its own frame). */
function Manage({ sub, strategy: s, stale }: { sub: Subscription; strategy: Strategy; stale?: { message: string } }) {
  const nav = useNav();
  const { me } = useSession();
  const { run, busy } = useRun();
  const activity = useApi('activity:recent100', () => api.getActivity({ limit: 100 }));
  const permission = useApi('permission', api.getPermission);
  const form = useChangeForm(sub, s);
  const [stopping, setStopping] = useState(false);
  const value = sub.sleeve.valueUsd;
  const paused = sub.status === 'paused';
  const state = runState({ status: sub.status, mode: sub.mode, coins: subscriptionCoins(s, sub.settings) }, me.pause.paused, permission.data);
  const status = subscriptionStatus(sub, me.pause.paused, [s], permission.data);
  const feeBudget = feeBudgetText(sub);

  const setStatus = (status: Subscription['status']) =>
    run(() => api.updateSubscription(sub.id, { status }), { invalidates: AFTER_CHANGE, success: status === 'paused' ? 'Paused' : 'Running again' });

  async function stop() {
    const ok = await run(() => api.stopSubscription(sub.id), { invalidates: [...AFTER_CHANGE, 'permission'], success: `${s.name} stopped` });
    setStopping(false);
    if (ok) nav.back();
  }

  // Save and Undo come up in the thumb zone once something differs from what's saved.
  const pinned = form.saved ? (
    <SavedBar label="Changes saved" />
  ) : form.touched ? (
    <UndoSaveBar onUndo={form.reset} onSave={form.submit} busy={form.busy} problem={form.blocked} />
  ) : undefined;

  return (
    <ScreenFrame title={s.name} pinned={pinned}>
      {stale ? <StaleNote error={stale} /> : null}
      <Section n="01" title="Value">
        <Card padded>
          <View style={shared.between}>
            <View style={[shared.head, shared.grow]}>
              <Led on={state === 'running' || state === 'needsPermission'} tint={state === 'running' ? color.accent : color.mustard} />
              <Text style={[text.label, shared.grow]}>{paused ? 'Paused' : status}</Text>
            </View>
            <ModeBadge mode={sub.mode} />
          </View>
          {value !== null ? (
            <MoneyText value={value} format={formatUsd} style={[text.cash, shared.gap12]} />
          ) : (
            <Text style={[text.heading, shared.gap12]}>No price right now</Text>
          )}
          <Text style={[text.readout, shared.gap4]}>
            {value !== null ? (
              <>
                <Text style={readsAsLoss(formatSignedUsd(value - sub.allocationUsd)) ? shared.loss : shared.ink}>{formatSignedUsd(value - sub.allocationUsd)}</Text>
                {` on the ${formatUsd(sub.allocationUsd)} you put in`}
              </>
            ) : (
              `${formatUsd(sub.allocationUsd)} put in`
            )}
          </Text>
          <Text style={[text.small, shared.gap4]}>{feesText(sub.fees30dUsd, value)}</Text>
          <Text style={[text.small, shared.gap4, feeBudget.slowed && shared.ink]}>{feeBudget.text}</Text>
          {sub.pausedReason ? <Text style={[text.body, shared.gap8, shared.ink]}>{sub.pausedReason}</Text> : null}
          <Text style={[text.fine, shared.gap12]}>
            {`Since ${formatDay(sub.createdAt)} · ${s.own ? `${mixText(ownMixTargets(sub.settings))}, checked by the strategy engine every 5 minutes` : sub.customSettings ? 'your own settings, decided by the strategy engine every 5 minutes' : 'default settings, follows the model account'}`}
          </Text>
        </Card>
      </Section>

      <Section n="02" title="Holdings">
        <PoolRows pool={sub.sleeve} />
      </Section>

      <Section n="03" title="Recent trades">
        <Loaded q={activity} label="Loading its trades" skeleton={<RowsSkeleton label="Loading its trades" rows={2} />}>
          {(list) => <FillRows entries={fillsOf(list, { subscriptionId: sub.id }).slice(0, 10)} empty="No trades yet in this strategy." />}
        </Loaded>
      </Section>

      <ChangeFields form={form} strategy={s} />

      <Section n="05" title="Pause or stop" hint={<Hint id="pauseOrStop" />}>
        <Card padded>
          <Text style={text.body}>{paused ? 'Resume to let it trade again.' : 'Pause stops its trades; its money stays put.'}</Text>
          <Details label="What happens">
            <Text style={text.fine}>
              {paused
                ? 'It catches up to the strategy’s latest targets at today’s prices.'
                : 'Its coins and cash stay where they are until you resume. Then it catches up to the strategy’s latest targets.'}
            </Text>
          </Details>
          {me.pause.paused ? (
            <Text style={[text.body, shared.gap8, shared.ink]}>
              Everything is paused right now, so it doesn&apos;t trade either way until you resume trading in Account.
            </Text>
          ) : null}
          <Button
            label={paused ? 'Resume' : 'Pause'}
            icon={paused ? 'play' : 'pause'}
            variant="secondary"
            onPress={() => void setStatus(paused ? 'active' : 'paused')}
            loading={busy && !stopping}
            style={shared.gap16}
          />
          <Button label="Stop this strategy" variant="danger" onPress={() => setStopping(true)} style={shared.gap16} />
        </Card>
      </Section>

      <ConfirmSheet
        visible={stopping}
        title={`Stop ${s.name}?`}
        body={stopFacts(sub.sleeve)}
        confirmLabel="Stop strategy"
        cancelLabel="Keep it running"
        danger
        busy={busy}
        onCancel={() => setStopping(false)}
        onConfirm={() => void stop()}
      />
    </ScreenFrame>
  );
}

type ChangeForm = ReturnType<typeof useChangeForm>;

/**
 * Change settings, mode, allocation, loss limit and fee budget (each one of our picks or a typed value); sends only
 * what changed.
 */
function useChangeForm(sub: Subscription, s: Strategy) {
  const [saved, flash] = useSavedFlash();
  const { run, busy } = useRun();
  const account = useAccount();
  const permission = useApi('permission', api.getPermission);
  const levels = useApi('riskLevels', api.getRiskLevels);
  const [texts, setTexts] = useState(() => settingTexts(sub.settings));
  const { values: settings, problem } = readSettings(s, texts, sub.settings);
  const [mode, setMode] = useState<Mode>(sub.mode);
  const [amount, setAmount] = useState(String(sub.allocationUsd));
  const [lossText, setLossText] = useState(String(sub.lossLimitPct));
  const [feeText, setFeeText] = useState(String(sub.feeBudgetPct));

  const fit = levelFit(s, settings, levels.data);
  const lossOptions = fit.level ? fit.lossOptions : s.lossLimitOptions;
  const lossLimit = parseNumber(lossText, LOSS_LIMIT_RANGE);
  const feeBudget = parseNumber(feeText, FEE_BUDGET_RANGE);
  const free = account.data?.free.cash;
  const max = free !== undefined ? Math.round((sub.allocationUsd + free) * 100) / 100 : undefined;
  const { usd } = checkAmount(amount, { min: MIN_ALLOCATION, max });
  const changed = changedSettings(sub.settings, settings);
  const patch = {
    ...(Object.keys(changed).length ? { settings: changed } : {}),
    ...(mode !== sub.mode ? { mode } : {}),
    ...(usd !== null && usd !== sub.allocationUsd ? { allocationUsd: usd } : {}),
    ...(lossLimit !== null && lossLimit !== sub.lossLimitPct ? { lossLimitPct: lossLimit } : {}),
    ...(feeBudget !== null && feeBudget !== sub.feeBudgetPct ? { feeBudgetPct: feeBudget } : {}),
  };
  const dirty = Object.keys(patch).length > 0;
  // Also an amount that isn't valid yet: the bar stays to say why Save is off.
  const typing = problem !== null || lossLimit === null || feeBudget === null;
  const touched = dirty || typing || (usd === null && amount.trim() !== String(sub.allocationUsd));
  const need = mode === 'auto' && permission.data ? permissionNeed(subscriptionCoins(s, settings), permission.data) : null;
  const blocked = problem ? problem : lossLimit === null ? `Loss limit: ${(numberProblem(lossText, LOSS_LIMIT_RANGE, '%') ?? '').toLowerCase()}` : feeBudget === null ? `Fee budget: ${(numberProblem(feeText, FEE_BUDGET_RANGE, '%') ?? '').toLowerCase()}` : !dirty ? 'Nothing changed yet.' : usd === null ? `Enter at least ${formatUsd(MIN_ALLOCATION)}.` : fit.level === null ? fit.problem : null;

  const save = async () => {
    const done = await run(() => api.updateSubscription(sub.id, patch), { invalidates: AFTER_CHANGE });
    // The check draws itself in the pinned bar (with a light haptic).
    if (done) flash();
  };
  const reset = () => {
    setTexts(settingTexts(sub.settings));
    setMode(sub.mode);
    setAmount(String(sub.allocationUsd));
    setLossText(String(sub.lossLimitPct));
    setFeeText(String(sub.feeBudgetPct));
  };
  const submit = () => void save();

  return {
    saved,
    sub,
    settings,
    texts,
    setTexts,
    mode,
    setMode,
    amount,
    setAmount,
    lossText,
    lossOptions,
    setLossText,
    feeText,
    setFeeText,
    fit,
    free,
    max,
    need,
    touched,
    blocked,
    busy,
    save,
    submit,
    reset,
  };
}

/** Section 04: the change form's fields. Save and Undo are pinned by the screen. */
function ChangeFields({ form, strategy: s }: { form: ChangeForm; strategy: Strategy }) {
  const nav = useNav();
  const { sub, settings, texts, setTexts, fit } = form;
  const levels = useApi('riskLevels', api.getRiskLevels);
  const budget = form.lossOptions[form.lossOptions.length - 1];
  return (
    <Section n="04" title="Change it">
      <Card padded>
        <MixBar preview={mixPreview(s, settings, levels.data?.find((l) => l.id === fit.level))} />
        <View style={[shared.stack, shared.gap24]}>
          <SettingFields strategy={s} texts={texts} onChange={(key, v) => setTexts((old) => ({ ...old, [key]: v }))} />
          <Text style={text.fine}>
            {s.own
              ? fit.level === null
                ? fit.problem
                : `${mixText(ownMixTargets(settings))} · ${LEVEL_NAMES[fit.level]} level`
              : isCustom(s, settings)
                ? 'Your own settings: the strategy engine decides with them every 5 minutes.'
                : 'Our recommended settings: follows the model account.'}
          </Text>
        </View>

        <View style={shared.gap24}>
          <ModeChoice value={form.mode} onChange={form.setMode} />
          {form.need ? (
            <View style={shared.gap8}>
              <Text style={[text.body, shared.ink]}>
                {`${permissionText(form.need)} ${form.need.kind === 'coins' && form.need.coins.length < subscriptionCoins(s, settings).length ? `Its ${listText(form.need.coins)} trades will be` : 'Its trades will be'} blocked until it does.`}
              </Text>
              <Button label="Open the auto-trading permission" variant="ghost" onPress={() => nav.push({ name: 'permission' })} style={shared.gap8} />
            </View>
          ) : null}
        </View>

        <View style={shared.gap24}>
          <AmountField
            label="Put in"
            value={form.amount}
            min={MIN_ALLOCATION}
            max={form.max}
            onChange={(t) => form.setAmount(t)}
            hint={`More comes from free cash${form.free !== undefined ? ` (${formatUsd(form.free)})` : ''}. Less moves only its cash back (${formatUsd(sub.sleeve.cash)} now); nothing is sold.`}
          />
        </View>

        <View style={shared.gap24}>
          <NumberSetting label="Loss limit" unit="%" options={form.lossOptions} recommended={budget} range={LOSS_LIMIT_RANGE} value={form.lossText} onChange={form.setLossText} />
          <Details label="What this means" style={shared.gap4}>
            <Text style={text.fine}>Pauses it when it falls this far below its own peak. It stops trading but sells nothing: you still hold its coins, and they keep rising and falling with prices.</Text>
          </Details>
        </View>

        <View style={shared.gap24}>
          <NumberSetting label="Fee budget" unit="%" options={FEE_BUDGET_PICKS} recommended={DEFAULT_FEE_BUDGET} range={FEE_BUDGET_RANGE} value={form.feeText} onChange={form.setFeeText} />
          <Details label="What this means" style={shared.gap4}>
            <Text style={text.fine}>{FEE_BUDGET_HELP}</Text>
          </Details>
        </View>
        <Text style={[text.fine, shared.gap24]}>{form.touched ? 'Save or undo below.' : 'Change anything here and Save comes up below.'}</Text>
      </Card>
    </Section>
  );
}
