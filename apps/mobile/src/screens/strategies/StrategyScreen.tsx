import type { ActivityEntry, Strategy, Subscription } from '@osprey/shared';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useAccount, useApi, useCryptoAt, useRun, type ApiKey } from '../../api/hooks';
import { SuccessMark } from '../../components/Celebrate';
import { Hint } from '../../components/Hint';
import { RunIn, useRunIn } from '../../components/RunIn';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, Details, Led, Loaded, Row, Section, StaleNote } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { announce } from '../../lib/announce';
import { confirmWithBiometrics } from '../../lib/biometric';
import { checkAmount, formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { coinName } from '../../state/coins';
import { useKeptDraft } from '../../state/draft';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { capsText } from '../account/logic';
import { CryptoMoney, MIN_STRATEGY_USD } from './HowMuch';
import { DEFAULT_LIMITS, defaultSettings, isCustom, LEVEL_NAMES, levelFit, mixName, mixPreview, mixText, OWN_MIX, ownMixTargets, permissionNeed, readLimits, readSettings, settingTexts, startingEntries, startingText, subscriptionCoins, type LimitTexts } from './logic';
import { SubscriptionMoney } from './MoneyCard';
import { GoodToKnow, LevelTag, LimitTiles, MODE_NAMES, ModelRecordView, ModeRow, PoolRows, permissionText, SettingFields, shared, type Mode } from './parts';
import { NameTile, TapToEdit } from './tiles';
import { StrategyDoes } from './WhatItDoes';
import { FormSkeleton } from './skeletons';

const ENGINE_POLL_MS = 4000; // how often the started screen looks for the engine's first trades
const ENGINE_WAIT_MS = 90_000; // and for how long
const OWN_TITLE = 'Build your own mix';
const AFTER_SUBSCRIBE: ApiKey[] = ['subscriptions', 'account', 'activity', 'approvals', 'permission', 'inbox', 'strategy'];

/**
 * A strategy, Osprey's or Your own mix, on one page: what it does, how much, its settings and how it trades, what to
 * know, then a summary to confirm before it starts; then the starting position. While you run one of Osprey's, the page
 * shows yours instead, with a button to start another.
 */
export function StrategyScreen({ slug }: { slug: string }) {
  const q = useApi(`strategy:${slug}`, () => api.getStrategy(slug));
  const [done, setDone] = useState<Done | null>(null);
  // Each state draws its own frame, so the form can pin its button and "Started" opens at the top.
  if (q.data && done) return <Started strategy={q.data} {...done} />;
  if (q.data) return <StrategyPage strategy={q.data} onDone={setDone} stale={q.error} />;
  return (
    <ScreenFrame title={slug === OWN_MIX ? OWN_TITLE : 'Strategy'}>
      <Loaded q={q} label="Loading the strategy" skeleton={<FormSkeleton label="Loading the strategy" />}>
        {() => null}
      </Loaded>
    </ScreenFrame>
  );
}

/** What the form holds, kept when "Run it in" moves it to another account. */
type Draft = { texts: Record<string, string>; amount: string; named: string; mode: Mode; limits: LimitTexts };

type Done = { sub: Subscription; entries: ActivityEntry[] | null };

function StrategyPage({ strategy: s, onDone, stale }: { strategy: Strategy; onDone: (r: Done) => void; stale?: { message: string } }) {
  const { me, paper } = useSession();
  const at = useCryptoAt();
  const nav = useNav();
  const account = useAccount();
  const permission = useApi('permission', api.getPermission);
  const levels = useApi('riskLevels', api.getRiskLevels);
  const subs = useApi('subscriptions', api.getSubscriptions);
  const { run } = useRun();
  const toast = useToast();

  const runIn = useRunIn();
  const draftKey = `strategy:${s.slug}`;
  const kept = useKeptDraft<Draft>(draftKey);
  const [texts, setTexts] = useState<Record<string, string>>(() => kept?.texts ?? settingTexts(defaultSettings(s)));
  const { values: settings, problem } = readSettings(s, texts);
  const [amount, setAmount] = useState(kept?.amount ?? '');
  const [named, setNamed] = useState(kept?.named ?? ''); // your own mix's name
  const name = mixName(named, s.name);
  const [mode, setMode] = useState<Mode>(kept?.mode ?? 'approve');
  const [typedLimits, setTypedLimits] = useState<LimitTexts>(kept?.limits ?? DEFAULT_LIMITS);
  const [sheet, setSheet] = useState(false);
  const [working, setWorking] = useState(false);
  const [another, setAnother] = useState(kept !== undefined);
  // Yours, when you already run this one. Each mix of your own is a new one, so those stay on the Strategies tab.
  const mine = s.own ? [] : (subs.data?.filter((x) => x.strategy === s.slug) ?? []);
  // Starting one: the form stays up while it works, though the new one is already in the list by then.
  const starting = !mine.length || another || working;
  let section = 0;
  const n = () => String(++section).padStart(2, '0');

  // Your own mix's level, and so its loss limits, move with its settings.
  const fit = levelFit(s, settings, levels.data);
  const level = fit.level;
  const limits = readLimits(fit, typedLimits);
  const { lossLimit, feeBudget } = limits;
  const free = account.data?.free.cash;
  const { usd } = checkAmount(amount, { min: MIN_STRATEGY_USD, max: free });
  const coins = subscriptionCoins(s, settings);
  const cantRun = runIn?.problem(coins) ?? null;
  const need = mode === 'auto' && permission.data ? permissionNeed(coins, permission.data) : null;
  const custom = isCustom(s, settings);
  // What it does follows the form; with one running, that one's settings and money.
  const one = !starting && mine.length === 1 ? mine[0] : null;
  const shown = one ? one.settings : settings;
  const preview = mixPreview(s, shown, levels.data?.find((l) => l.id === level));

  const blocked =
    s.halted ? 'On hold right now, so it can’t be started.'
    : problem ? problem
    : cantRun ? cantRun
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
  const verb = runIn ? `Start in ${runIn.name}` : s.own ? 'Start your mix' : 'Subscribe';

  // The screen's one action, pinned in the thumb zone (and above the keyboard while typing the amount): what will
  // happen is said once more before anything moves. With one running, its page.
  const pinned = starting ? (
    <Button label={verb} variant="primary" onPress={() => setSheet(true)} loading={working} disabledReason={blocked} />
  ) : one ? (
    <Button label={`Open your ${s.name}`} variant="primary" onPress={() => nav.push({ name: 'subscription', id: one.id })} />
  ) : undefined;

  return (
    // Its own key for starting another: that form opens at the top.
    <ScreenFrame key={another ? 'another' : 'page'} title={s.own ? OWN_TITLE : s.name} pinned={pinned}>
      {stale ? <StaleNote error={stale} /> : null}
      <TapToEdit>
        <StrategyDoes strategy={s} values={shown} preview={preview} usd={one ? one.allocationUsd : usd} fixed={starting ? undefined : 'all'} style={shared.gap16} />

        {starting ? (
          <>
            {runIn ? <RunIn n={n()} coins={coins} draftKey={draftKey} draft={{ texts, amount, named, mode, limits: typedLimits } satisfies Draft} /> : null}
            <CryptoMoney n={n()} value={amount} onChange={setAmount} />
            <Section n={n()} title={s.own ? 'Your mix' : 'Settings'} hint={s.own ? undefined : <Hint id="strategySettings" />}>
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
          </>
        ) : (
          <Section n={n()} title="Your money in it">
            {one ? (
              <SubscriptionMoney sub={one} />
            ) : (
              <Card style={styles.clip}>
                {mine.map((x, i) => (
                  <Row
                    key={x.id}
                    first={i === 0}
                    label={`Your subscription ${i + 1}`}
                    detail={`${formatUsd(x.allocationUsd)} put in · ${x.status === 'paused' ? 'paused' : MODE_NAMES[x.mode]}`}
                    value={x.sleeve.valueUsd !== null ? formatUsd(x.sleeve.valueUsd) : undefined}
                    onPress={() => nav.push({ name: 'subscription', id: x.id })}
                  />
                ))}
              </Card>
            )}
            {s.halted ? null : <Button label="Start another one" variant="ghost" onPress={() => setAnother(true)} style={shared.gap8} />}
          </Section>
        )}
      </TapToEdit>

      {starting ? (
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

      <Section n={n()} title="Good to know">
        <GoodToKnow risks={s.risks} howItWorks={s.howItWorks}>
          {s.own ? null : (
            <View style={styles.about}>
              <View style={shared.head}>
                <LevelTag level={s.level} />
                {s.halted ? (
                  <View style={shared.head}>
                    <Led on tint={color.loss} />
                    <Text style={text.label}>On hold</Text>
                  </View>
                ) : null}
              </View>
              <Text style={[text.body, shared.gap8]}>{s.summary}</Text>
              {s.halted ? <Text style={[text.body, shared.gap8, shared.ink]}>{"It's on hold for everyone while we check it, so it can't be started right now."}</Text> : null}
            </View>
          )}
        </GoodToKnow>
      </Section>

      {s.own ? null : (
        <>
          <Section n={n()} title="Coins">
            <Card>
              {s.coins.map((c, i) => (
                <Row key={c} first={i === 0} label={coinName(c)} value={c} />
              ))}
              <Row label="Cash" detail="What isn't in coins stays as cash (USDC)" value="USDC" />
            </Card>
          </Section>

          <Section n={n()} title="Model account">
            <Card padded>
              <ModelRecordView ma={s.modelAccount} />
              {s.modelAccount ? <Text style={[text.body, shared.gap16]}>{`Holds now: ${mixText(s.modelAccount.targets)}.`}</Text> : null}
            </Card>
          </Section>
        </>
      )}

      <ConfirmSheet
        visible={sheet}
        title={grant ? 'Turn on auto-trading and start?' : `Start ${s.own && name === s.name ? 'your mix' : name}?`}
        confirmLabel={grant ? 'Grant and start' : verb}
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
                {`Lets Osprey swap coins for you, only between the coins we trade, ${capsText(permission.data.maxPerTradeUsd, permission.data.maxPerDayUsd)}. ${at.safe} Ends in 90 days; turn it off any time in Account.`}
              </Text>
            </View>
          ) : null}
          {usd !== null ? (
            <Card style={styles.clip}>
              {runIn ? <Row first label="Runs in" value={runIn.name} /> : null}
              <Row first={!runIn} label="Put in" value={`${formatUsd(usd)} ${paper ? 'paper' : 'real'} money`} />
              {s.own ? <Row label="Mix" detail={mixText(ownMixTargets(settings))} /> : <Row label="Settings" value={custom ? 'Your own' : 'Recommended'} />}
              <Row label="Each trade" value={MODE_NAMES[mode]} />
              <Row label="Loss limit" value={`${lossLimit ?? '?'}%`} />
              <Row label="Fee budget" value={`${feeBudget ?? '?'}%`} />
            </Card>
          ) : null}
          <Text style={text.fine}>{startingText(s, custom, me.pause.paused)}</Text>
        </View>
      </ConfirmSheet>
    </ScreenFrame>
  );
}

/** After subscribing: what the starting position became, and where the money is. */
function Started({ strategy: s, sub, entries: first }: Done & { strategy: Strategy }) {
  const nav = useNav();
  const { me, paper } = useSession();
  const at = useCryptoAt();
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
        <Text style={[text.fine, shared.gap8]}>{paper ? 'Paper trades at live prices.' : at.trades}</Text>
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
  about: { marginBottom: 16 },
});
