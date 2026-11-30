import type { Strategy, Subscription } from '@osprey/shared';
import { useState } from 'react';
import { Text, View } from 'react-native';

import * as api from '../../api/client';
import { useAccount, useApi, useRun, type ApiKey } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { subscriptionStatus } from '../../components/StrategiesCard';
import { AmountField, Button, Card, Choice, ConfirmSheet, Empty, ErrorBox, Led, Loaded, Loading, ModeBadge, PlaceholderBadge, Section } from '../../components/ui';
import { checkAmount, formatSignedUsd, formatUsd } from '../../lib/format';
import { runState } from '../../lib/runState';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { changedSettings, fillsOf, formatDay, isCustom, permissionNeed } from './logic';
import { FillRows, ModeChoice, PoolRows, permissionText, shared, type Mode } from './parts';

const MIN_ALLOCATION = 10;
const AFTER_CHANGE: ApiKey[] = ['subscriptions', 'account', 'activity', 'approvals', 'inbox'];

/** Manage a subscription: value, holdings, recent fills, change settings, mode, allocation and loss limit, pause, stop. */
export function SubscriptionScreen({ id }: { id: string }) {
  const nav = useNav();
  const subs = useApi('subscriptions', api.getSubscriptions);
  const sub = subs.data?.find((s) => s.id === id);
  const strategy = useApi(sub ? `strategy:${sub.strategy}` : null, () => api.getStrategy(sub?.strategy ?? ''));

  return (
    <ScreenFrame title={strategy.data?.name ?? 'Your subscription'}>
      <Loaded q={subs} label="Loading your subscription">
        {() =>
          !sub ? (
            <Section n="01" title="Your subscription">
              <Empty title="Not running any more" body="This strategy was stopped. Its money is back in your free pool." action={{ label: 'Back', onPress: nav.back }} />
            </Section>
          ) : strategy.data ? (
            <Manage sub={sub} strategy={strategy.data} />
          ) : strategy.error ? (
            <ErrorBox error={strategy.error} onRetry={() => void strategy.refresh()} retrying={strategy.refreshing} />
          ) : (
            <Loading label="Loading the strategy" />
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

  return (
    <>
      <Section n="01" title="Value" meta={<PlaceholderBadge />}>
        <Card padded>
          <View style={shared.between}>
            <View style={[shared.head, shared.grow]}>
              <Led on={state === 'running' || state === 'needsPermission'} tint={state === 'running' ? color.accent : color.mustard} />
              <Text style={[text.label, shared.grow]}>{paused ? 'Paused' : status}</Text>
            </View>
            <ModeBadge mode={sub.mode} />
          </View>
          <Text style={[text.title, shared.gap8]}>{value !== null ? formatUsd(value) : 'No price right now'}</Text>
          <Text style={[text.body, shared.gap4]}>
            {value !== null ? `${formatSignedUsd(value - sub.allocationUsd)} on the ${formatUsd(sub.allocationUsd)} you put in` : `${formatUsd(sub.allocationUsd)} put in`}
          </Text>
          {sub.pausedReason ? <Text style={[text.body, shared.gap8, shared.ink]}>{sub.pausedReason}</Text> : null}
          <Text style={[text.fine, shared.gap8]}>
            {`Since ${formatDay(sub.createdAt)} · ${sub.customSettings ? 'custom settings, decided by the app every 5 minutes' : 'default settings, follows the model account'}`}
          </Text>
        </Card>
      </Section>

      <Section n="02" title="Holdings">
        <PoolRows pool={sub.sleeve} />
      </Section>

      <Section n="03" title="Recent trades">
        <Loaded q={activity} label="Loading its trades">
          {(list) => <FillRows entries={fillsOf(list, { subscriptionId: sub.id }).slice(0, 10)} empty="No trades yet in this strategy." />}
        </Loaded>
      </Section>

      <ChangeForm sub={sub} strategy={s} />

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
          <Button label="Stop this strategy" variant="danger" onPress={() => setStopping(true)} style={shared.gap8} />
        </Card>
      </Section>

      <ConfirmSheet
        visible={stopping}
        title={`Stop ${s.name}?`}
        body="Its cash and coins go back to your free pool. Nothing is sold. Approvals it was waiting on are cancelled."
        confirmLabel="Stop it"
        danger
        busy={busy}
        onCancel={() => setStopping(false)}
        onConfirm={() => void stop()}
      />
    </>
  );
}

/** Change settings, mode, allocation and loss limit; sends only what changed. */
function ChangeForm({ sub, strategy: s }: { sub: Subscription; strategy: Strategy }) {
  const nav = useNav();
  const { run, busy } = useRun();
  const account = useAccount();
  const permission = useApi('permission', api.getPermission);
  const [settings, setSettings] = useState(sub.settings);
  const [mode, setMode] = useState<Mode>(sub.mode);
  const [amount, setAmount] = useState(String(sub.allocationUsd));
  const [lossLimit, setLossLimit] = useState(sub.lossLimitPct);

  const free = account.data?.free.cash;
  const max = free !== undefined ? Math.round((sub.allocationUsd + free) * 100) / 100 : undefined;
  const { usd } = checkAmount(amount, { min: MIN_ALLOCATION, max });
  const changed = changedSettings(sub.settings, settings);
  const patch = {
    ...(Object.keys(changed).length ? { settings: changed } : {}),
    ...(mode !== sub.mode ? { mode } : {}),
    ...(usd !== null && usd !== sub.allocationUsd ? { allocationUsd: usd } : {}),
    ...(lossLimit !== sub.lossLimitPct ? { lossLimitPct: lossLimit } : {}),
  };
  const dirty = Object.keys(patch).length > 0;
  const need = mode === 'auto' && permission.data ? permissionNeed(s.coins, permission.data) : null;

  const save = () => run(() => api.updateSubscription(sub.id, patch), { invalidates: AFTER_CHANGE, success: 'Changes saved' });
  const reset = () => {
    setSettings(sub.settings);
    setMode(sub.mode);
    setAmount(String(sub.allocationUsd));
    setLossLimit(sub.lossLimitPct);
  };

  return (
    <Section n="04" title="Change it" meta={<PlaceholderBadge label="Placeholder ranges" />}>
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
            {isCustom(s, settings) ? 'Custom settings: the app decides every 5 minutes.' : 'Default settings: follows the model account.'}
          </Text>
        </View>

        <View style={shared.gap24}>
          <ModeChoice value={mode} onChange={setMode} />
          {need ? (
            <View style={shared.gap8}>
              <Text style={[text.body, shared.ink]}>{`${permissionText(need)} Its trades will be blocked until it does.`}</Text>
              <Button label="Open the auto-trading permission" variant="ghost" onPress={() => nav.push({ name: 'permission' })} style={shared.gap8} />
            </View>
          ) : null}
        </View>

        <View style={shared.gap24}>
          <AmountField
            label="Put in"
            value={amount}
            min={MIN_ALLOCATION}
            max={max}
            onChange={(t) => setAmount(t)}
            hint={`More comes from free cash${free !== undefined ? ` (${formatUsd(free)})` : ''}. Less moves only its cash back (${formatUsd(sub.sleeve.cash)} now); nothing is sold.`}
          />
        </View>

        <View style={shared.gap24}>
          <Choice<number> label="Loss limit" options={s.lossLimitOptions} value={lossLimit} unit="%" onChange={setLossLimit} />
          <Text style={[text.fine, shared.gap4]}>Pauses it when it falls this far below its own peak. Nothing is sold.</Text>
        </View>

        <Button
          label="Save changes"
          variant="primary"
          onPress={() => void save()}
          loading={busy}
          disabledReason={!dirty ? 'Nothing changed yet.' : usd === null ? `Enter at least ${formatUsd(MIN_ALLOCATION)}.` : null}
          style={shared.gap24}
        />
        {dirty ? <Button label="Undo changes" variant="ghost" onPress={reset} style={shared.gap8} /> : null}
      </Card>
    </Section>
  );
}
