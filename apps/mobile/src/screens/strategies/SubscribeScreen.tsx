import type { ActivityEntry, Strategy, Subscription } from '@osprey/shared';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useAccount, useApi, useRun, type ApiKey } from '../../api/hooks';
import { SuccessMark } from '../../components/Celebrate';
import { Hint } from '../../components/Hint';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, Details, Led, Loaded, Row, Section, StaleNote } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { announce } from '../../lib/announce';
import { confirmWithBiometrics } from '../../lib/biometric';
import { checkAmount, formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { capsText } from '../account/logic';
import { CryptoMoney, MIN_STRATEGY_USD } from './HowMuch';
import { DEFAULT_LIMITS, defaultSettings, isCustom, LEVEL_NAMES, levelFit, mixName, mixPreview, mixText, MONEY, OWN_MIX, ownMixTargets, permissionNeed, readLimits, readSettings, settingTexts, simpleText, startingEntries, startingText, subscriptionCoins, type LimitTexts } from './logic';
import { LimitTiles, Lines, MODE_NAMES, ModeRow, PoolRows, permissionText, SettingFields, shared, type Mode } from './parts';
import { NameTile, TapToEdit } from './tiles';
import { StrategyDoes } from './WhatItDoes';
import { FormSkeleton } from './skeletons';

const ENGINE_POLL_MS = 4000; // how often the started screen looks for the engine's first trades
const ENGINE_WAIT_MS = 90_000; // and for how long
const OWN_TITLE = 'Build your own mix';
const AFTER_SUBSCRIBE: ApiKey[] = ['subscriptions', 'account', 'activity', 'approvals', 'permission', 'inbox', 'strategy'];

/**
 * Subscribe to a strategy: its settings (`settings`, `amount` and `limits`: what was set on its page), allocation, mode,
 * loss limit; then the starting position. For Your own mix this is its only page: everything to set, how it works, and a
 * summary to confirm before it starts.
 */
export function SubscribeScreen({ slug, settings, amount, limits }: { slug: string; settings?: Record<string, number>; amount?: string; limits?: LimitTexts }) {
  const q = useApi(`strategy:${slug}`, () => api.getStrategy(slug));
  const [done, setDone] = useState<Done | null>(null);
  // Each state draws its own frame, so the form can pin its button and "Started" opens at the top.
  if (q.data && done) return <Started strategy={q.data} {...done} />;
  if (q.data) return <SubscribeForm strategy={q.data} initial={settings} typed={amount} initialLimits={limits} onDone={setDone} stale={q.error} />;
  return (
    <ScreenFrame title={slug === OWN_MIX ? OWN_TITLE : 'Subscribe'}>
      <Loaded q={q} label="Loading the strategy" skeleton={<FormSkeleton label="Loading the strategy" />}>
        {() => null}
      </Loaded>
    </ScreenFrame>
  );
}

type Done = { sub: Subscription; entries: ActivityEntry[] | null };

function SubscribeForm({ strategy: s, initial, typed, initialLimits = DEFAULT_LIMITS, onDone, stale }: { strategy: Strategy; initial?: Record<string, number>; typed?: string; initialLimits?: LimitTexts; onDone: (r: Done) => void; stale?: { message: string } }) {
  const { me, paper } = useSession();
  const nav = useNav();
  const account = useAccount();
  const permission = useApi('permission', api.getPermission);
  const levels = useApi('riskLevels', api.getRiskLevels);
  const { run } = useRun();
  const toast = useToast();

  const [texts, setTexts] = useState<Record<string, string>>(() => settingTexts({ ...defaultSettings(s), ...initial }));
  const { values: settings, problem } = readSettings(s, texts);
  const [amount, setAmount] = useState(typed ?? '');
  const [named, setNamed] = useState(''); // your own mix's name
  const name = mixName(named, s.name);
  const [mode, setMode] = useState<Mode>('approve');
  const [typedLimits, setTypedLimits] = useState(initialLimits);
  const [sheet, setSheet] = useState(false);
  const [working, setWorking] = useState(false);
  // The simple form: how much, then start, on our recommendations. "Change settings" shows the rest. Your own mix,
  // or settings already changed on the strategy's page, open with everything shown.
  const [more, setMore] = useState(() => s.own || isCustom(s, { ...defaultSettings(s), ...initial }) || readLimits(levelFit(s, {}, undefined), initialLimits).changed);
  let section = 0;
  const n = () => String(++section).padStart(2, '0');

  // Your own mix's level, and so its loss limits, move with its settings.
  const fit = levelFit(s, settings, levels.data);
  const level = fit.level;
  const limits = readLimits(fit, typedLimits);
  const { lossLimit, feeBudget } = limits;
  const free = account.data?.free.cash;
  const { usd } = checkAmount(amount, { min: MIN_STRATEGY_USD, max: free });
  const need = mode === 'auto' && permission.data ? permissionNeed(subscriptionCoins(s, settings), permission.data) : null;
  const custom = isCustom(s, settings);
  const preview = mixPreview(s, settings, levels.data?.find((l) => l.id === level));

  const blocked =
    s.halted ? 'On hold right now, so it can’t be started.'
    : problem ? problem
    : fit.level === null ? fit.problem
    : limits.problem ? limits.problem
    : free === undefined ? (account.error ? `Can't check your free cash: ${account.error.message}` : 'Checking your free cash…')
    : free < MIN_STRATEGY_USD ? `You need at least ${formatUsd(MIN_STRATEGY_USD)} of free cash. You have ${formatUsd(free)}.`
    : usd === null ? `Enter how much to put in: at least ${formatUsd(MIN_STRATEGY_USD)}.`
    : mode === 'auto' && !permission.data ? (permission.error ? `Can't check the auto-trading permission: ${permission.error.message}` : 'Checking the auto-trading permission…')
    : null;

  async function go(grant: boolean) {
    if (usd === null || lossLimit === null || feeBudget === null || !permission.data) return;
    setWorking(true);
    try {
      if (grant) {
        if (!(await confirmWithBiometrics('Turn on the auto-trading permission'))) {
          toast.show('Not confirmed, so nothing changed.', 'error');
          return;
        }
        // One grant, first: it covers every coin we trade, so the starting position fills at once.
        const caps = { maxPerTradeUsd: permission.data.maxPerTradeUsd, maxPerDayUsd: permission.data.maxPerDayUsd };
        const granted = await run(() => api.grantPermission(caps), { invalidates: ['permission', 'activity'] });
        if (!granted) return;
      }
      const sub = await run(
        () => api.subscribe({ strategy: s.slug, allocationUsd: usd, mode, settings, lossLimitPct: lossLimit, feeBudgetPct: feeBudget, ...(s.own ? { name: named } : {}) }),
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
  // Your own mix has one page, so what it will do is said once more before it starts.
  const press = () => (grant || s.own ? setSheet(true) : void go(false));

  // The screen's one action, pinned in the thumb zone (and above the keyboard while typing the amount).
  const pinned = (
    <Button
      label={s.own ? 'Start your mix' : grant ? 'Grant permission for these coins' : 'Subscribe'}
      variant="primary"
      onPress={press}
      loading={working}
      disabledReason={blocked}
    />
  );

  return (
    <ScreenFrame title={s.own ? OWN_TITLE : `Subscribe: ${s.name}`} pinned={pinned}>
      {stale ? <StaleNote error={stale} /> : null}
      <TapToEdit onOpen={(key) => key !== MONEY && setMore(true)}>
        <StrategyDoes strategy={s} values={settings} preview={preview} usd={usd} style={shared.gap16} />
        <CryptoMoney n={n()} value={amount} onChange={setAmount} />

        {more ? (
          <Section n={n()} title={s.own ? 'Your mix' : 'Settings'}>
            {s.own ? <NameTile value={named} onChange={setNamed} unnamed={s.name} /> : null}
            <SettingFields strategy={s} texts={texts} onChange={(key, v) => setTexts((old) => ({ ...old, [key]: v }))}>
              <LimitTiles limits={limits} typed={typedLimits} onChange={setTypedLimits} />
            </SettingFields>
            {limits.over ? <Text style={[text.body, shared.gap8, shared.ink]}>{limits.over}</Text> : null}
            {s.own ? (
              fit.level === null ? (
                <Text style={[text.fine, shared.gap8]}>{fit.problem}</Text>
              ) : (
                <Details label={`${LEVEL_NAMES[fit.level]} level`} style={shared.gap8}>
                  <Text style={text.fine}>Your mix sets its level, checked every 5 minutes. More crypto, more in one coin, or smaller coins is a higher risk level.</Text>
                </Details>
              )
            ) : (
              <>
                <Details label={custom ? 'Your own settings' : 'Our recommended settings'} style={shared.gap8}>
                  <Text style={text.fine}>
                    {custom
                      ? 'The strategy engine decides with them every 5 minutes, so you may trade differently from the model account.'
                      : 'You follow the model account’s trades.'}
                  </Text>
                </Details>
                {custom ? <Button label="Back to our recommendations" variant="ghost" onPress={() => setTexts(settingTexts(defaultSettings(s)))} style={shared.gap8} /> : null}
              </>
            )}
          </Section>
        ) : null}
      </TapToEdit>

      {more ? (
        <Section n={n()} title="Each trade" hint={<Hint id="howItTrades" />}>
          <ModeRow value={mode} onChange={setMode} />
          {need ? (
            <Card padded style={shared.gap8}>
              <View style={shared.head}>
                <Led on tint={color.mustard} />
                <Text style={[text.body, shared.ink, shared.grow]}>{permissionText(need)}</Text>
              </View>
              <Button label="See the auto-trading permission" variant="ghost" onPress={() => nav.push({ name: 'permission' })} style={shared.gap8} />
            </Card>
          ) : null}
          {me.pause.paused ? <Text style={[text.body, shared.gap8, shared.ink]}>Everything is paused right now, so it won’t trade until you resume in Account.</Text> : null}
        </Section>
      ) : null}

      {s.own ? (
        <Section n={n()} title="Good to know">
          <Card padded>
            <Lines items={s.risks.slice(0, 1)} />
            <Details label={`${s.risks.length - 1} more risks`} style={shared.gap8}>
              <Lines items={s.risks.slice(1)} />
            </Details>
            <Details label="How it works">
              <View style={shared.gap8}>
                <Lines items={s.howItWorks} numbered />
              </View>
            </Details>
          </Card>
        </Section>
      ) : (
        <Section n={n()} title="Start">
          <Card padded>
            <Text style={text.body}>
              {usd !== null ? `${formatUsd(usd)} into ${name}, ${MODE_NAMES[mode]}, loss limit ${lossLimit ?? '?'}%, fee budget ${feeBudget ?? '?'}%.` : `Starts ${name} with ${paper ? 'paper' : 'real'} money.`}
            </Text>
            {me.pause.paused ? (
              <Text style={[text.body, shared.gap8, shared.ink]}>{startingText(s, custom, true)}</Text>
            ) : (
              <Details label="What happens next" style={shared.gap8}>
                <Text style={text.fine}>{startingText(s, custom, false)}</Text>
              </Details>
            )}
            {!more ? (
              <View style={shared.gap16}>
                <Text style={text.body}>{simpleText(lossLimit)}</Text>
                <Button label="Change settings" variant="ghost" onPress={() => setMore(true)} style={shared.gap8} />
              </View>
            ) : null}
            {grant && !blocked ? (
              <Button label="Use Approve each trade instead" variant="ghost" onPress={() => setMode('approve')} style={shared.gap8} />
            ) : null}
          </Card>
        </Section>
      )}

      <ConfirmSheet
        visible={sheet}
        title={grant ? 'Turn on auto-trading and start?' : `Start ${name === s.name ? 'your mix' : name}?`}
        confirmLabel={grant ? 'Grant and start' : s.own ? 'Start your mix' : 'Subscribe'}
        cancelLabel="Keep editing"
        busy={working}
        onCancel={() => setSheet(false)}
        onConfirm={() => void go(grant)}
      >
        <View style={shared.stack}>
          {grant && permission.data ? (
            <View>
              <Text style={text.label}>Auto-trading permission</Text>
              <Text style={[text.body, shared.gap4]}>
                {`Lets Osprey swap coins for you, only between the coins we trade, ${capsText(permission.data.maxPerTradeUsd, permission.data.maxPerDayUsd)}. Money can never leave your wallet. Ends in 90 days; turn it off any time in Account.`}
              </Text>
            </View>
          ) : null}
          {s.own && usd !== null ? (
            <Card style={styles.clip}>
              <Row first label="Put in" value={`${formatUsd(usd)} ${paper ? 'paper' : 'real'} money`} />
              <Row label="Mix" detail={mixText(ownMixTargets(settings))} />
              <Row label="Each trade" value={MODE_NAMES[mode]} />
              <Row label="Loss limit" value={`${lossLimit ?? '?'}%`} />
              <Row label="Fee budget" value={`${feeBudget ?? '?'}%`} />
            </Card>
          ) : usd !== null ? (
            <Text style={text.body}>{`Then ${formatUsd(usd)} moves into ${name}, ${MODE_NAMES[mode]}.`}</Text>
          ) : null}
          {s.own ? <Text style={text.fine}>{startingText(s, custom, me.pause.paused)}</Text> : null}
        </View>
      </ConfirmSheet>
    </ScreenFrame>
  );
}

/** After subscribing: what the starting position became, and where the money is. */
function Started({ strategy: s, sub, entries: first }: Done & { strategy: Strategy }) {
  const nav = useNav();
  const { me, paper } = useSession();
  const paused = me.pause.paused;
  // On your own settings the strategy engine decides the starting position within a minute: watch for it.
  const awaited = sub.customSettings && !paused;
  const [entries, setEntries] = useState(first);
  const subs = useApi('subscriptions', api.getSubscriptions, { pollMs: awaited ? ENGINE_POLL_MS : undefined });
  const sleeve = subs.data?.find((x) => x.id === sub.id)?.sleeve ?? sub.sleeve;
  useEffect(() => {
    if (!awaited) return;
    const look = () =>
      void api.getActivity({ limit: 30 }).then(
        (list) => setEntries((old) => (old === null || startingEntries(list, sub).length > old.length ? startingEntries(list, sub) : old)),
        () => undefined,
      );
    const id = setInterval(look, ENGINE_POLL_MS);
    const stop = setTimeout(() => clearInterval(id), ENGINE_WAIT_MS);
    return () => {
      clearInterval(id);
      clearTimeout(stop);
    };
  }, [awaited, sub]);
  const why = entries?.find((e) => e.why)?.why;
  const asked = entries?.filter((e) => e.kind === 'approval_created').length ?? 0;
  useEffect(() => {
    announce(`${sub.name} started with ${formatUsd(sub.allocationUsd)}`);
  }, [sub.name, sub.allocationUsd]);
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
              <Text style={[text.heading, shared.gap4]}>{`${sub.name} started with ${formatUsd(sub.allocationUsd)}`}</Text>
            </View>
          </View>
          <Text style={[text.body, shared.gap16]}>{`${MODE_NAMES[sub.mode]} · loss limit ${sub.lossLimitPct}% · fee budget ${sub.feeBudgetPct}%`}</Text>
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
              <Text style={text.body}>
                {awaited
                  ? 'The strategy engine takes it up within a minute. Its first trades show here and in Activity; if the strategy wants no coins right now, it holds cash.'
                  : 'No starting trades: it holds cash for now and trades when the strategy’s targets change.'}
              </Text>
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
        <PoolRows pool={sleeve} />
        <Text style={[text.fine, shared.gap8]}>{paper ? 'Paper trades at live prices.' : 'Swaps on Base, each recorded there.'}</Text>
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
  clip: { overflow: 'hidden' },
});
