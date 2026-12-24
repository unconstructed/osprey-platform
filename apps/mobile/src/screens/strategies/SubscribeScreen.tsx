import type { ActivityEntry, Strategy, Subscription } from '@osprey/shared';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useAccount, useApi, useRun, type ApiKey } from '../../api/hooks';
import { SuccessMark } from '../../components/Celebrate';
import { Hint } from '../../components/Hint';
import { ScreenFrame } from '../../components/ScreenFrame';
import { AmountField, Button, Card, ConfirmSheet, Details, Led, Loaded, Row, Section, StaleNote } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { announce } from '../../lib/announce';
import { confirmWithBiometrics } from '../../lib/biometric';
import { formatUsd } from '../../lib/format';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { capsText } from '../account/logic';
import { DEFAULT_FEE_BUDGET, defaultSettings, dipExample, FEE_BUDGET_HELP, FEE_BUDGET_PICKS, FEE_BUDGET_RANGE, isCustom, LEVEL_NAMES, levelFit, LOSS_LIMIT_HELP, LOSS_LIMIT_RANGE, mixPreview, mixText, numberProblem, ownMixTargets, parseNumber, permissionNeed, readSettings, settingTexts, simpleText, startingEntries, startingText, subscriptionCoins } from './logic';
import { MixBar, MODE_NAMES, ModeChoice, NumberSetting, PoolRows, permissionText, SettingFields, shared, type Mode } from './parts';
import { FormSkeleton } from './skeletons';

const MIN_ALLOCATION = 10;
const ENGINE_POLL_MS = 4000; // how often the started screen looks for the engine's first trades
const ENGINE_WAIT_MS = 90_000; // and for how long
const AFTER_SUBSCRIBE: ApiKey[] = ['subscriptions', 'account', 'activity', 'approvals', 'permission', 'inbox', 'strategy'];

/** Subscribe to a strategy: its settings (`settings`: what was set on its page), allocation, mode, loss limit; then the starting position. */
export function SubscribeScreen({ slug, settings }: { slug: string; settings?: Record<string, number> }) {
  const q = useApi(`strategy:${slug}`, () => api.getStrategy(slug));
  const [done, setDone] = useState<Done | null>(null);
  // Each state draws its own frame, so the form can pin its button and "Started" opens at the top.
  if (q.data && done) return <Started strategy={q.data} {...done} />;
  if (q.data) return <SubscribeForm strategy={q.data} initial={settings} onDone={setDone} stale={q.error} />;
  return (
    <ScreenFrame title="Subscribe">
      <Loaded q={q} label="Loading the strategy" skeleton={<FormSkeleton label="Loading the strategy" />}>
        {() => null}
      </Loaded>
    </ScreenFrame>
  );
}

type Done = { sub: Subscription; entries: ActivityEntry[] | null };

function SubscribeForm({ strategy: s, initial, onDone, stale }: { strategy: Strategy; initial?: Record<string, number>; onDone: (r: Done) => void; stale?: { message: string } }) {
  const { me, paper } = useSession();
  const nav = useNav();
  const account = useAccount();
  const permission = useApi('permission', api.getPermission);
  const levels = useApi('riskLevels', api.getRiskLevels);
  const { run } = useRun();
  const toast = useToast();

  const [texts, setTexts] = useState<Record<string, string>>(() => settingTexts({ ...defaultSettings(s), ...initial }));
  const { values: settings, problem } = readSettings(s, texts);
  const [amount, setAmount] = useState('');
  const [usd, setUsd] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>('approve');
  const [lossTyped, setLossText] = useState<string | null>(null); // null: our recommendation, the level's budget
  const [feeText, setFeeText] = useState(String(DEFAULT_FEE_BUDGET));
  const [sheet, setSheet] = useState(false);
  const [working, setWorking] = useState(false);
  // The simple form: how much, then start, on our recommendations. "Change settings" shows the rest. Your own mix,
  // or settings already changed on the strategy's page, open with everything shown.
  const [more, setMore] = useState(() => s.own || isCustom(s, { ...defaultSettings(s), ...initial }));
  let section = 0;
  const n = () => String(++section).padStart(2, '0');

  // Your own mix's level, and so its loss limits, move with its settings.
  const fit = levelFit(s, settings, levels.data);
  const level = fit.level;
  const lossOptions = fit.level ? fit.lossOptions : [];
  const budget = lossOptions[lossOptions.length - 1];
  const lossText = lossTyped ?? (budget !== undefined ? String(budget) : '');
  const lossLimit = parseNumber(lossText, LOSS_LIMIT_RANGE);
  const feeBudget = parseNumber(feeText, FEE_BUDGET_RANGE);
  const free = account.data?.free.cash;
  const need = mode === 'auto' && permission.data ? permissionNeed(subscriptionCoins(s, settings), permission.data) : null;
  const custom = isCustom(s, settings);
  const preview = mixPreview(s, settings, levels.data?.find((l) => l.id === level));
  const example = dipExample(settings, preview, usd);

  const blocked =
    s.halted ? 'On hold right now, so it can’t be started.'
    : problem ? problem
    : fit.level === null ? fit.problem
    : lossLimit === null ? `Loss limit: ${(numberProblem(lossText, LOSS_LIMIT_RANGE, '%') ?? '').toLowerCase()}`
    : feeBudget === null ? `Fee budget: ${(numberProblem(feeText, FEE_BUDGET_RANGE, '%') ?? '').toLowerCase()}`
    : free === undefined ? (account.error ? `Can't check your free cash: ${account.error.message}` : 'Checking your free cash…')
    : free < MIN_ALLOCATION ? `You need at least ${formatUsd(MIN_ALLOCATION)} of free cash. You have ${formatUsd(free)}.`
    : usd === null ? `Enter how much to put in: at least ${formatUsd(MIN_ALLOCATION)}.`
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
        () => api.subscribe({ strategy: s.slug, allocationUsd: usd, mode, settings, lossLimitPct: lossLimit, feeBudgetPct: feeBudget }),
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
  const press = () => (grant ? setSheet(true) : void go(false));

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
      {more ? (
        <Section n={n()} title={s.own ? 'Your mix' : 'Settings'}>
          <Card padded>
            <MixBar preview={preview} />
            {example ? <Text style={[text.body, shared.gap12, shared.ink]}>{example}</Text> : null}
            <View style={shared.gap24}>
              <SettingFields strategy={s} texts={texts} onChange={(key, v) => setTexts((old) => ({ ...old, [key]: v }))} />
            </View>
            {s.own ? (
              <>
                <Text style={[text.body, shared.gap16, shared.ink]}>
                  {`${mixText(ownMixTargets(settings))}${level ? ` · ${LEVEL_NAMES[level]} level` : ''}`}
                </Text>
                {fit.level === null ? (
                  <Text style={[text.fine, shared.gap8]}>{fit.problem}</Text>
                ) : (
                  <Details label="How its level is set" style={shared.gap8}>
                    <Text style={text.fine}>The strategy engine checks it every 5 minutes. More crypto, more in one coin, or smaller coins is a higher risk level.</Text>
                  </Details>
                )}
              </>
            ) : (
              <>
                <Text style={[text.body, shared.gap16]}>{custom ? 'Your own settings.' : 'Our recommended settings.'}</Text>
                <Details label="More">
                  <Text style={text.fine}>
                    {custom
                      ? 'The strategy engine decides with them every 5 minutes, so you may trade differently from the model account.'
                      : 'You follow the model account’s trades.'}
                  </Text>
                </Details>
                {custom ? <Button label="Back to our recommendations" variant="ghost" onPress={() => setTexts(settingTexts(defaultSettings(s)))} style={shared.gap8} /> : null}
              </>
            )}
          </Card>
        </Section>
      ) : null}

      <Section n={n()} title="How much" hint={<Hint id="howMuch" />}>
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
          <Text style={[text.fine, shared.gap8]}>{`The most this strategy can use. The rest of your cash isn’t touched. ${paper ? 'Paper money.' : 'Real money, in your wallet on Base.'}`}</Text>
        </Card>
      </Section>

      {more ? (
        <>
          <Section n={n()} title="How it trades" hint={<Hint id="howItTrades" />}>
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

          <Section n={n()} title="Loss limit" hint={<Hint id="strategyLossLimit" />}>
            <Card padded>
              <NumberSetting label="Pause it after a fall of" unit="%" options={lossOptions} recommended={budget} range={LOSS_LIMIT_RANGE} value={lossText} onChange={setLossText} />
              {budget !== undefined && level && lossLimit !== null && lossLimit > budget ? (
                <Text style={[text.body, shared.gap8, shared.ink]}>{`Above the ${LEVEL_NAMES[level]} level’s budget for falls, ${budget}%.`}</Text>
              ) : null}
              <Details label="What this means" style={shared.gap8}>
                <Text style={text.fine}>
                  {`${LOSS_LIMIT_HELP}${budget !== undefined && level ? ` ${budget}% is what we suggest for ${LEVEL_NAMES[level]}.` : ''}`}
                </Text>
              </Details>
            </Card>
          </Section>

          <Section n={n()} title="Fee budget">
            <Card padded>
              <NumberSetting label="Fees in any 30 days, at most" unit="%" options={FEE_BUDGET_PICKS} recommended={DEFAULT_FEE_BUDGET} range={FEE_BUDGET_RANGE} value={feeText} onChange={setFeeText} />
              <Details label="What this means" style={shared.gap8}>
                <Text style={text.fine}>{FEE_BUDGET_HELP}</Text>
              </Details>
            </Card>
          </Section>
        </>
      ) : null}

      <Section n={n()} title="Start">
        <Card padded>
          <Text style={text.body}>
            {usd !== null ? `${formatUsd(usd)} into ${s.name}, ${MODE_NAMES[mode]}, loss limit ${lossLimit ?? '?'}%, fee budget ${feeBudget ?? '?'}%.` : `Starts ${s.name} with ${paper ? 'paper' : 'real'} money.`}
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
              {example ? <Text style={[text.body, shared.ink]}>{example}</Text> : null}
              <Text style={[text.body, example !== null && shared.gap8]}>{simpleText(lossLimit)}</Text>
              <Button label="Change settings" variant="ghost" onPress={() => setMore(true)} style={shared.gap8} />
            </View>
          ) : null}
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
          {grant && permission.data ? (
            <View>
              <Text style={text.label}>Auto-trading permission</Text>
              <Text style={[text.body, shared.gap4]}>
                {`Lets Osprey swap coins for you, only between the coins we trade, ${capsText(permission.data.maxPerTradeUsd, permission.data.maxPerDayUsd)}. Money can never leave your wallet. Ends in 90 days; turn it off any time in Account.`}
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
});
