import type { Strategy, Subscription } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useAccount, useApi, useRun, type ApiKey } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { subscriptionStatus } from '../../components/StrategiesCard';
import { AmountField, Appear, Button, Card, Choice, ConfirmSheet, Empty, ErrorBox, Led, Loaded, ModeBadge, MoneyText, PlaceholderBadge, Section } from '../../components/ui';
import { checkAmount, formatSignedUsd, formatUsd, readsAsLoss } from '../../lib/format';
import { haptics } from '../../lib/haptics';
import { runState } from '../../lib/runState';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { RowsSkeleton } from '../home/skeletons';
import { aboveLevelText, changedSettings, fillsOf, formatDay, isAboveLevel, isCustom, LEVEL_NAMES, levelFit, mixText, ownMixTargets, permissionNeed, stopFacts } from './logic';
import { AboveLevelNote, FillRows, ModeChoice, PoolRows, permissionText, shared, type Mode } from './parts';
import { ValueSkeleton } from './skeletons';

const MIN_ALLOCATION = 10;
const AFTER_CHANGE: ApiKey[] = ['subscriptions', 'account', 'activity', 'approvals', 'inbox'];

/** Manage a subscription: value, holdings, recent fills, change settings, mode, allocation and loss limit, pause, stop. */
export function SubscriptionScreen({ id }: { id: string }) {
  const nav = useNav();
  const subs = useApi('subscriptions', api.getSubscriptions);
  const sub = subs.data?.find((s) => s.id === id);
  const strategy = useApi(sub ? `strategy:${sub.strategy}` : null, () => api.getStrategy(sub?.strategy ?? ''));

  // Loaded: its own frame, so Save can be pinned.
  if (sub && strategy.data) return <Manage sub={sub} strategy={strategy.data} />;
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

function Manage({ sub, strategy: s }: { sub: Subscription; strategy: Strategy }) {
  const nav = useNav();
  const { me } = useSession();
  const { run, busy } = useRun();
  const activity = useApi('activity:recent100', () => api.getActivity({ limit: 100 }));
  const permission = useApi('permission', api.getPermission);
  const form = useChangeForm(sub, s);
  const [stopping, setStopping] = useState(false);
  const value = sub.sleeve.valueUsd;
  const paused = sub.status === 'paused';
  const state = runState({ status: sub.status, mode: sub.mode, coins: s.coins }, me.pause.paused, permission.data);
  const status = subscriptionStatus(sub, me.pause.paused, [s], permission.data);

  const setStatus = (status: Subscription['status']) =>
    run(() => api.updateSubscription(sub.id, { status }), { invalidates: AFTER_CHANGE, success: status === 'paused' ? 'Paused' : 'Running again' });

  async function stop() {
    const ok = await run(() => api.stopSubscription(sub.id), { invalidates: [...AFTER_CHANGE, 'permission'], success: `${s.name} stopped` });
    setStopping(false);
    if (ok) nav.back();
  }

  // Save and Undo come up in the thumb zone once something differs from what's saved.
  const pinned = form.touched ? (
    <Appear>
      <View style={shared.buttons}>
        <Button label="Undo changes" variant="secondary" onPress={form.reset} style={styles.undo} />
        <Button
          label="Save changes"
          variant="primary"
          onPress={form.submit}
          loading={form.busy}
          disabled={form.blocked !== null}
          accessibilityLabel={form.blocked ? `Save changes. ${form.blocked}` : undefined}
          style={styles.save}
        />
      </View>
      {form.blocked ? <Text style={[text.fine, shared.gap8]}>{form.blocked}</Text> : null}
    </Appear>
  ) : undefined;

  return (
    <ScreenFrame title={s.name} pinned={pinned}>
      <Section n="01" title="Value" meta={s.own ? undefined : <PlaceholderBadge />}>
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
          {sub.pausedReason ? <Text style={[text.body, shared.gap8, shared.ink]}>{sub.pausedReason}</Text> : null}
          <Text style={[text.fine, shared.gap12]}>
            {`Since ${formatDay(sub.createdAt)} · ${s.own ? `${mixText(ownMixTargets(sub.settings))}, checked by the app every 5 minutes` : sub.customSettings ? 'custom settings, decided by the app every 5 minutes' : 'default settings, follows the model account'}`}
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

      <Section n="05" title="Pause or stop">
        <Card padded>
          <Text style={text.body}>
            {paused
              ? 'Resume to let it trade again: it catches up to the strategy’s latest targets at today’s prices.'
              : 'Pausing keeps its money where it is and stops its trades until you resume. Then it catches up to the strategy’s latest targets.'}
          </Text>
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
      <ConfirmSheet
        visible={form.sheet}
        title="Change your mix?"
        body={form.fit.level ? aboveLevelText(s, form.fit.level, me.riskLevel) : undefined}
        confirmLabel="Save changes"
        cancelLabel="Keep editing"
        busy={form.busy}
        onCancel={() => form.setSheet(false)}
        onConfirm={() => void form.save()}
      />
    </ScreenFrame>
  );
}

type ChangeForm = ReturnType<typeof useChangeForm>;

/**
 * Change settings, mode, allocation and loss limit; sends only what changed. Your own mix moved above your level asks
 * you to confirm, and moved to a lower one its loss limit comes down to that level's budget.
 */
function useChangeForm(sub: Subscription, s: Strategy) {
  const { me } = useSession();
  const { run, busy } = useRun();
  const account = useAccount();
  const permission = useApi('permission', api.getPermission);
  const levels = useApi('riskLevels', api.getRiskLevels);
  const [settings, setSettings] = useState(sub.settings);
  const [mode, setMode] = useState<Mode>(sub.mode);
  const [amount, setAmount] = useState(String(sub.allocationUsd));
  const [picked, setLossLimit] = useState(sub.lossLimitPct);
  const [sheet, setSheet] = useState(false);

  const fit = levelFit(s, settings, levels.data);
  const was = levelFit(s, sub.settings, levels.data).level;
  const lossOptions = fit.level ? fit.lossOptions : s.lossLimitOptions;
  const lossLimit = lossOptions.includes(picked) ? picked : (lossOptions[lossOptions.length - 1] ?? picked);
  const raise = fit.level !== null && fit.level !== was && isAboveLevel(fit.level, me.riskLevel);
  const free = account.data?.free.cash;
  const max = free !== undefined ? Math.round((sub.allocationUsd + free) * 100) / 100 : undefined;
  const { usd } = checkAmount(amount, { min: MIN_ALLOCATION, max });
  const changed = changedSettings(sub.settings, settings);
  const patch = {
    ...(Object.keys(changed).length ? { settings: changed } : {}),
    ...(mode !== sub.mode ? { mode } : {}),
    ...(usd !== null && usd !== sub.allocationUsd ? { allocationUsd: usd } : {}),
    ...(lossLimit !== sub.lossLimitPct ? { lossLimitPct: lossLimit } : {}),
    ...(raise ? { confirmAboveLevel: true } : {}),
  };
  const dirty = Object.keys(patch).length > 0;
  // Also an amount that isn't valid yet: the bar stays to say why Save is off.
  const touched = dirty || (usd === null && amount.trim() !== String(sub.allocationUsd));
  const need = mode === 'auto' && permission.data ? permissionNeed(s.coins, permission.data) : null;
  const blocked = !dirty ? 'Nothing changed yet.' : usd === null ? `Enter at least ${formatUsd(MIN_ALLOCATION)}.` : fit.level === null ? fit.problem : null;

  const save = async () => {
    const saved = await run(() => api.updateSubscription(sub.id, patch), { invalidates: AFTER_CHANGE, success: 'Changes saved' });
    setSheet(false);
    if (saved) haptics.success();
  };
  const reset = () => {
    setSettings(sub.settings);
    setMode(sub.mode);
    setAmount(String(sub.allocationUsd));
    setLossLimit(sub.lossLimitPct);
  };
  const submit = () => (raise ? setSheet(true) : void save());

  return {
    sub,
    settings,
    setSettings,
    mode,
    setMode,
    amount,
    setAmount,
    lossLimit,
    lossOptions,
    setLossLimit,
    fit,
    raise,
    free,
    max,
    need,
    touched,
    blocked,
    busy,
    sheet,
    setSheet,
    save,
    submit,
    reset,
  };
}

/** Section 04: the change form's fields. Save and Undo are pinned by the screen. */
function ChangeFields({ form, strategy: s }: { form: ChangeForm; strategy: Strategy }) {
  const nav = useNav();
  const { me } = useSession();
  const { sub, settings, setSettings, fit } = form;
  return (
    <Section n="04" title="Change it" meta={s.own ? undefined : <PlaceholderBadge label="Placeholder ranges" />}>
      <Card padded>
        <View style={shared.stack}>
          {s.settings.map((setting) => (
            <View key={setting.key}>
              <Choice<number>
                label={setting.label}
                options={setting.options}
                value={settings[setting.key]}
                unit={setting.unit}
                onChange={(v) => setSettings((old) => ({ ...old, [setting.key]: v }))}
              />
              <Text style={[text.fine, shared.gap4]}>{setting.help}</Text>
            </View>
          ))}
          <Text style={text.fine}>
            {s.own
              ? fit.level === null
                ? fit.problem
                : `${mixText(ownMixTargets(settings))} · ${LEVEL_NAMES[fit.level]} level`
              : isCustom(s, settings)
                ? 'Custom settings: the app decides every 5 minutes.'
                : 'Default settings: follows the model account.'}
          </Text>
          {form.raise && fit.level ? <AboveLevelNote level={fit.level} mine={me.riskLevel} own={s.own} /> : null}
        </View>

        <View style={shared.gap24}>
          <ModeChoice value={form.mode} onChange={form.setMode} />
          {form.need ? (
            <View style={shared.gap8}>
              <Text style={[text.body, shared.ink]}>{`${permissionText(form.need)} Its trades will be blocked until it does.`}</Text>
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
          <Choice<number> label="Loss limit" options={form.lossOptions} value={form.lossLimit} unit="%" onChange={form.setLossLimit} />
          <Text style={[text.fine, shared.gap4]}>Pauses it when it falls this far below its own peak. Nothing is sold.</Text>
        </View>
        <Text style={[text.fine, shared.gap24]}>{form.touched ? 'Save or undo below.' : 'Change anything here and Save comes up below.'}</Text>
      </Card>
    </Section>
  );
}

const styles = StyleSheet.create({
  undo: { flex: 1 },
  save: { flex: 1.618 },
});
