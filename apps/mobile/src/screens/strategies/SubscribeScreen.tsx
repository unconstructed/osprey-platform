import type { ActivityEntry, Strategy, Subscription } from '@osprey/shared';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useAccount, useApi, useRun, type ApiKey } from '../../api/hooks';
import { SuccessMark } from '../../components/Celebrate';
import { ScreenFrame } from '../../components/ScreenFrame';
import { AmountField, Button, Card, Choice, ConfirmSheet, Led, Loaded, PLACEHOLDER_NOTE, PlaceholderBadge, Row, Section, StaleNote, useToast } from '../../components/ui';
import { announce } from '../../lib/announce';
import { confirmWithBiometrics } from '../../lib/biometric';
import { formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { capsText } from '../account/logic';
import { aboveLevelText, coinsAfterGrant, defaultSettings, isAboveLevel, isCustom, LEVEL_NAMES, levelFit, listText, mixText, ownMixTargets, permissionNeed, startingEntries, startingText } from './logic';
import { AboveLevelNote, MODE_NAMES, ModeChoice, PoolRows, permissionText, shared, type Mode } from './parts';
import { FormSkeleton } from './skeletons';

const MIN_ALLOCATION = 10;
const AFTER_SUBSCRIBE: ApiKey[] = ['subscriptions', 'account', 'activity', 'approvals', 'permission', 'inbox', 'strategy'];

/** Subscribe to a strategy: settings in steps, allocation, mode, loss limit; then the starting position. */
export function SubscribeScreen({ slug }: { slug: string }) {
  const q = useApi(`strategy:${slug}`, () => api.getStrategy(slug));
  const [done, setDone] = useState<Done | null>(null);
  // Each state draws its own frame, so the form can pin its button and "Started" opens at the top.
  if (q.data && done) return <Started strategy={q.data} {...done} />;
  if (q.data) return <SubscribeForm strategy={q.data} onDone={setDone} stale={q.error} />;
  return (
    <ScreenFrame title="Subscribe">
      <Loaded q={q} label="Loading the strategy" skeleton={<FormSkeleton label="Loading the strategy" />}>
        {() => null}
      </Loaded>
    </ScreenFrame>
  );
}

type Done = { sub: Subscription; entries: ActivityEntry[] | null };

function SubscribeForm({ strategy: s, onDone, stale }: { strategy: Strategy; onDone: (r: Done) => void; stale?: { message: string } }) {
  const { me } = useSession();
  const nav = useNav();
  const account = useAccount();
  const permission = useApi('permission', api.getPermission);
  const levels = useApi('riskLevels', api.getRiskLevels);
  const { run } = useRun();
  const toast = useToast();

  const [settings, setSettings] = useState<Record<string, number>>(() => defaultSettings(s));
  const [amount, setAmount] = useState('');
  const [usd, setUsd] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>('approve');
  const [picked, setLossLimit] = useState<number | undefined>(undefined); // undefined: the level's budget
  const [sheet, setSheet] = useState(false);
  const [working, setWorking] = useState(false);

  // Your own mix's level, and so its loss limits, move with its settings.
  const fit = levelFit(s, settings, levels.data);
  const level = fit.level;
  const lossOptions = fit.level ? fit.lossOptions : [];
  const budget = lossOptions[lossOptions.length - 1];
  const lossLimit = picked !== undefined && lossOptions.includes(picked) ? picked : budget;
  const free = account.data?.free.cash;
  const above = level !== null && isAboveLevel(level, me.riskLevel);
  const need = mode === 'auto' && permission.data ? permissionNeed(s.coins, permission.data) : null;
  const custom = isCustom(s, settings);
  const grantCoins = permission.data ? coinsAfterGrant(permission.data.allowedCoins, s.coins) : [];

  const blocked =
    s.halted ? 'On hold right now, so it can’t be started.'
    : fit.level === null ? fit.problem
    : free === undefined ? (account.error ? `Can't check your free cash: ${account.error.message}` : 'Checking your free cash…')
    : free < MIN_ALLOCATION ? `You need at least ${formatUsd(MIN_ALLOCATION)} of free cash. You have ${formatUsd(free)}.`
    : usd === null ? `Enter how much to put in: at least ${formatUsd(MIN_ALLOCATION)}.`
    : mode === 'auto' && !permission.data ? (permission.error ? `Can't check the auto-trading permission: ${permission.error.message}` : 'Checking the auto-trading permission…')
    : null;

  async function go(grant: boolean) {
    if (usd === null || !permission.data) return;
    setWorking(true);
    try {
      if (grant) {
        if (!(await confirmWithBiometrics('Turn on the auto-trading permission'))) {
          toast.show('Not confirmed, so nothing changed.', 'error');
          return;
        }
        // One grant, first, naming this strategy: it covers its coins, so the starting position fills at once.
        const caps = { maxPerTradeUsd: permission.data.maxPerTradeUsd, maxPerDayUsd: permission.data.maxPerDayUsd };
        const granted = await run(() => api.grantPermission({ ...caps, strategy: s.slug }), { invalidates: ['permission', 'activity'] });
        if (!granted) return;
      }
      const sub = await run(
        () => api.subscribe({ strategy: s.slug, allocationUsd: usd, mode, settings, lossLimitPct: lossLimit, confirmAboveLevel: above }),
        { invalidates: AFTER_SUBSCRIBE },
      );
      if (!sub) return;
      const entries = await api.getActivity({ limit: 30 }).then(
        (list) => startingEntries(list, sub),
        () => null,
      );
      onDone({ sub, entries });
    } finally {
      setWorking(false);
      setSheet(false);
    }
  }

  const grant = need !== null;
  const press = () => (above || grant ? setSheet(true) : void go(false));

  // The screen's one action, pinned in the thumb zone (and above the keyboard while typing the amount).
  const pinned = (
    <Button
      label={grant ? 'Grant permission for these coins' : s.own ? 'Start your mix' : 'Subscribe'}
      variant="primary"
      onPress={press}
      loading={working}
      disabledReason={blocked}
    />
  );

  return (
    <ScreenFrame title={s.own ? 'Set up your mix' : `Subscribe: ${s.name}`} pinned={pinned}>
      {stale ? <StaleNote error={stale} /> : null}
      <Section n="01" title={s.own ? 'Your mix' : 'Settings'} meta={s.own ? undefined : <PlaceholderBadge label="Placeholder ranges" />}>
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
          </View>
          {s.own ? (
            <>
              <Text style={[text.body, shared.gap16, shared.ink]}>
                {`${mixText(ownMixTargets(settings))}${level ? ` · ${LEVEL_NAMES[level]} level` : ''}`}
              </Text>
              <Text style={[text.fine, shared.gap8]}>
                {fit.level === null ? fit.problem : 'The app checks it every 5 minutes. More crypto, or more in one coin, is a higher risk level.'}
              </Text>
            </>
          ) : (
            <>
              <Text style={[text.body, shared.gap16]}>
                {custom
                  ? 'Custom settings: the app decides for you every 5 minutes, so you may trade differently from the model account.'
                  : 'Default settings: you follow the model account’s trades.'}
              </Text>
              {custom ? <Button label="Back to the defaults" variant="ghost" onPress={() => setSettings(defaultSettings(s))} style={shared.gap8} /> : null}
              <Text style={[text.fine, shared.gap8]}>{`${PLACEHOLDER_NOTE}.`}</Text>
            </>
          )}
        </Card>
      </Section>

      <Section n="02" title="How much">
        <Card padded>
          <AmountField
            label="Put in"
            value={amount}
            min={MIN_ALLOCATION}
            max={free}
            onChange={(t, v) => {
              setAmount(t);
              setUsd(v);
            }}
            hint={free !== undefined ? `Free cash: ${formatUsd(free)}. At least ${formatUsd(MIN_ALLOCATION)}.` : `At least ${formatUsd(MIN_ALLOCATION)}.`}
          />
          <Text style={[text.fine, shared.gap8]}>It moves from your free cash into this strategy’s own pot. Pretend money.</Text>
        </Card>
      </Section>

      <Section n="03" title="How it trades">
        <Card padded>
          <ModeChoice value={mode} onChange={setMode} />
          {need ? (
            <View style={shared.gap16}>
              <View style={shared.head}>
                <Led on tint={color.mustard} />
                <Text style={[text.body, shared.ink, shared.grow]}>{permissionText(need)}</Text>
              </View>
              <Button label="See the auto-trading permission" variant="ghost" onPress={() => nav.push({ name: 'permission' })} style={shared.gap8} />
            </View>
          ) : null}
          {me.pause.paused ? (
            <Text style={[text.body, shared.gap16, shared.ink]}>Everything is paused right now, so it won’t trade until you resume in Account.</Text>
          ) : null}
        </Card>
      </Section>

      <Section n="04" title="Loss limit" meta={<PlaceholderBadge />}>
        <Card padded>
          <Choice<number> label="Pause it after a fall of" options={lossOptions} value={lossLimit} unit="%" onChange={setLossLimit} />
          <Text style={[text.body, shared.gap8]}>
            {`When its value falls this far below its own peak, it pauses. Nothing is sold. ${budget !== undefined && level ? `${budget}% is the ${LEVEL_NAMES[level]} level’s budget for falls.` : ''}`}
          </Text>
        </Card>
      </Section>

      <Section n="05" title="Start">
        <Card padded>
          {above ? (
            <View style={{ marginBottom: 16 }}>
              <AboveLevelNote level={level} mine={me.riskLevel} own={s.own} />
            </View>
          ) : null}
          <Text style={text.body}>
            {usd !== null ? `${formatUsd(usd)} into ${s.name}, ${MODE_NAMES[mode]}, loss limit ${lossLimit ?? budget}%.` : `Starts ${s.name} with pretend money.`}
          </Text>
          <Text style={[me.pause.paused ? text.body : text.fine, shared.gap8, me.pause.paused && shared.ink]}>{startingText(s, custom, me.pause.paused)}</Text>
          {grant && !blocked ? (
            <Button label="Use Approve each trade instead" variant="ghost" onPress={() => setMode('approve')} style={shared.gap8} />
          ) : null}
        </Card>
      </Section>

      <ConfirmSheet
        visible={sheet}
        title={grant ? 'Turn on auto-trading and start?' : `Start ${s.name}?`}
        confirmLabel={grant ? 'Grant and start' : s.own ? 'Start your mix' : 'Subscribe'}
        cancelLabel="Keep editing"
        busy={working}
        onCancel={() => setSheet(false)}
        onConfirm={() => void go(grant)}
      >
        <View style={shared.stack}>
          {above ? <Text style={[text.body, shared.ink]}>{aboveLevelText(s, level, me.riskLevel)}</Text> : null}
          {grant && permission.data ? (
            <View>
              <Text style={text.label}>Auto-trading permission (pretend)</Text>
              <Text style={[text.body, shared.gap4]}>
                {`Lets Osprey swap coins for you, only in ${listText(grantCoins)}, ${capsText(permission.data.maxPerTradeUsd, permission.data.maxPerDayUsd)}. Money can never leave your wallet. Ends in 90 days; turn it off any time in Account.`}
              </Text>
            </View>
          ) : null}
          {usd !== null ? <Text style={text.body}>{`Then ${formatUsd(usd)} moves into ${s.name}, ${MODE_NAMES[mode]}.`}</Text> : null}
        </View>
      </ConfirmSheet>
    </ScreenFrame>
  );
}

/** After subscribing: what the starting position became, and where the money is. */
function Started({ strategy: s, sub, entries }: Done & { strategy: Strategy }) {
  const nav = useNav();
  const { me } = useSession();
  const paused = me.pause.paused;
  const why = entries?.find((e) => e.why)?.why;
  const asked = entries?.filter((e) => e.kind === 'approval_created').length ?? 0;
  useEffect(() => {
    announce(`${s.name} started with ${formatUsd(sub.allocationUsd)}`);
  }, [s.name, sub.allocationUsd]);
  return (
    <ScreenFrame title="Started">
      <Section n="01" title="Starting position">
        <Card padded>
          <View style={styles.done}>
            <SuccessMark size={48} />
            <View style={shared.grow}>
              <View style={shared.head}>
                <Led on={!paused} />
                <Text style={text.label}>{paused ? 'Paused with everything' : 'Running'}</Text>
              </View>
              <Text style={[text.heading, shared.gap4]}>{`${s.name} started with ${formatUsd(sub.allocationUsd)}`}</Text>
            </View>
          </View>
          <Text style={[text.body, shared.gap16]}>{`${MODE_NAMES[sub.mode]} · loss limit ${sub.lossLimitPct}%`}</Text>
          {why ? <Text style={[text.body, shared.gap8]}>{why}</Text> : null}
          {paused ? (
            <Text style={[text.body, shared.gap8, shared.ink]}>
              {`Everything is paused, so no starting trades were made yet: it holds cash. When you resume in Account, it takes its starting position at today’s prices${sub.mode === 'auto' ? ' (Auto-trade also needs the auto-trading permission)' : ''}.`}
            </Text>
          ) : null}
        </Card>
        <View style={shared.gap8}>
          {entries === null ? (
            <Card padded>
              <Text style={text.body}>Started. We couldn’t load its first trades just now; they are in Activity.</Text>
            </Card>
          ) : entries.length === 0 ? (
            <Card padded>
              <Text style={text.body}>No starting trades: it holds cash for now and trades when the strategy’s targets change.</Text>
            </Card>
          ) : (
            <Card>
              {entries.map((e, i) => (
                <Row key={e.id} first={i === 0} label={e.title} detail={e.detail} value={e.fill ? formatUsd(e.fill.usd) : undefined} />
              ))}
            </Card>
          )}
        </View>
        {asked ? (
          <Button label={`Review ${asked === 1 ? 'the approval' : `${asked} approvals`}`} variant="primary" onPress={() => nav.push({ name: 'approvals' })} style={shared.gap16} />
        ) : null}
      </Section>

      <Section n="02" title="Its money now">
        <PoolRows pool={sub.sleeve} />
        <Text style={[text.fine, shared.gap8]}>Pretend trades, no blockchain record.</Text>
      </Section>

      <View style={[shared.stack, shared.gap24]}>
        <Button label="Open your subscription" variant="secondary" onPress={() => nav.reset({ name: 'subscription', id: sub.id })} />
        <Button label="Back to strategies" variant="ghost" onPress={() => nav.reset()} />
      </View>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  done: { flexDirection: 'row', alignItems: 'center', gap: 16 },
});
