import type { StockMixSettings } from '@osprey/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun, useStockAccount, useStockMixes, useStockSubscriptions, type ApiKey } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { useToast } from '../../components/Toast';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Details, Empty, Led, Loaded, RealMoneyBadge, RealMoneyNote, Section } from '../../components/ui';
import { checkAmount, formatUsd } from '../../lib/format';
import { formWords, isReal } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { stocksBlocked } from '../trade/stocks';
import { StocksOff } from '../trade/StocksPanel';
import { mixName, parseNumber } from './logic';
import { StockMoney } from './HowMuch';
import { MeasureTable, MixBar, MODE_NAMES, OptionRow, shared, type Mode } from './parts';
import { FormSkeleton } from './skeletons';
import {
  holdingsPreview,
  lossLimitText,
  OWN_LOSS_LIMIT,
  OWN_STOCKS,
  OWN_STOCKS_NAME,
  permissionOn,
  sameSettings,
  splitPreview,
  startedText,
  startProblem,
  STOCK_LOSS_PICKS,
  STOCK_LOSS_RANGE,
  testText,
  stockMixDoes,
} from './stockMixes';
import { NumberTile, SheetTile, Tiles } from './tiles';
import { WhatItDoes } from './WhatItDoes';

const AFTER_START: ApiKey[] = ['stockSubscriptions', 'stocks', 'activity', 'stockRebalances', 'realMoney'];

/**
 * Start a stock mix: how much stock cash to keep for it, where it runs (fixed for its life), how it trades and its
 * loss limit. `mix` is an Osprey mix's slug, or "own-stocks" with the `settings` built, the `testId` of their
 * Test it first and the name it was given (`named`). With real money on (the owner only) it runs with real money: the form says REAL MONEY, and the start
 * says realMoney: true (409 from the server if that changed meanwhile).
 */
export function StockStartScreen({ mix: slug, settings, testId, amount: typed, named = '' }: { mix: string; settings?: StockMixSettings; testId?: string; amount?: string; named?: string }) {
  const nav = useNav();
  const { me } = useSession();
  const { run, busy } = useRun();
  const toast = useToast();
  const account = useStockAccount();
  const mixes = useStockMixes();
  const runs = useStockSubscriptions();
  const permission = useApi('permission', api.getPermission);
  const test = useApi(testId ? `stockTest:${testId}` : null, () => api.getStockTest(testId ?? ''));
  const own = slug === OWN_STOCKS;
  const mix = own ? undefined : mixes.data?.find((m) => m.slug === slug);
  const name = own ? mixName(named, OWN_STOCKS_NAME) : (mix?.name ?? 'Stock mix');
  const owner = account.data?.owner;
  const real = isReal(owner);
  const words = formWords({ owner, ownerName: account.data?.ownerName, failed: !!account.error });

  const [amount, setAmount] = useState(typed ?? '');
  const [mode, setMode] = useState<Mode>('approve');
  const [lossText, setLossText] = useState<string | null>(null); // null: the mix's own loss limit
  const budget = mix?.lossLimitPct ?? OWN_LOSS_LIMIT;
  const lossShown = lossText ?? String(budget);
  const lossLimit = parseNumber(lossShown, STOCK_LOSS_RANGE);
  const { usd } = checkAmount(amount);
  const allowed = permissionOn(permission.data);
  const running = !own && runs.data?.some((r) => r.mix === slug && r.status !== 'stopped') ? name : null;
  // Your own stock mix starts after a finished test of exactly these settings (a failed one counts too).
  const tested = !!(settings && test.data && (test.data.status === 'done' || test.data.status === 'failed') && sameSettings(test.data.settings, settings));
  const problem = startProblem({
    usd,
    free: account.data?.freeCash,
    freeError: account.error?.message,
    mode,
    permission: allowed,
    lossLimit,
    own,
    tested,
    running,
  });
  const split = splitPreview(mix?.holdings ?? []);
  // The test shown is the one for exactly these settings; any other doesn't count.
  const shownTest = test.data && settings && sameSettings(test.data.settings, settings) ? test.data : null;
  const result = shownTest?.status === 'done' && shownTest.result ? testText(shownTest.result) : null;

  async function start() {
    if (usd === null || lossLimit === null) return;
    const started = await run(
      () => api.startStockMix({ mix: slug, allocationUsd: usd, mode, lossLimitPct: lossLimit, realMoney: real, ...(own ? { settings, testId, name: named } : {}) }),
      { invalidates: AFTER_START },
    );
    if (!started) return;
    const soon = started.nextCheckAt !== null && Date.parse(started.nextCheckAt) <= Date.now() + 60_000;
    toast.show(startedText(started.name, soon), 'success');
    nav.reset({ name: 'stockRun', id: started.id });
  }

  if (stocksBlocked(account.error)) {
    return (
      <ScreenFrame title={`Start ${name}`}>
        <StocksOff />
      </ScreenFrame>
    );
  }

  const pinned = <Button label="Start" accessibilityLabel={`Start ${name}`} variant="primary" onPress={() => void start()} loading={busy} disabledReason={problem} />;
  const ownSplit = holdingsPreview(settings?.holdings ?? []);
  const shownSettings = mix?.settings ?? settings;

  return (
    <ScreenFrame title={`Start ${name}`} pinned={pinned}>
      <Loaded q={mixes} label="Loading the mix" skeleton={<FormSkeleton label="Loading the mix" />}>
        {() =>
          (!own && !mix) || (own && !settings) ? (
            <Empty title="We don’t have that stock mix" body="Pick a mix under Strategies." action={{ label: 'Back', onPress: nav.back }} />
          ) : (
            <>
              {real ? (
                <RealMoneyNote body="Real money is on: this mix will run with real dollars in your Alpaca account for its whole life." style={styles.top16} />
              ) : null}
              {shownSettings ? (
                <WhatItDoes
                  summary={stockMixDoes(mix?.holdings ?? shownSettings.holdings, shownSettings)}
                  picture={mix ? <MixBar dark preview={split} tints={split.tints} /> : <MixBar dark preview={ownSplit} tints={ownSplit.tints} />}
                  style={shared.gap16}
                />
              ) : null}
              <StockMoney n="01" value={amount} onChange={setAmount} note={words.money} />

              <Section n="02" title="Where it runs" meta={real ? <RealMoneyBadge /> : undefined}>
                <Card padded>
                  <Text style={text.name}>{words.name}</Text>
                  <Text style={[text.fine, shared.gap4]}>
                    {owner === 'own'
                      ? 'It stays in this account for its whole life. Disconnecting the account stops the mix; nothing is sold.'
                      : real
                        ? 'It stays in this account for its whole life. Turning off real money stops the mix; nothing is sold.'
                        : 'It stays in this account for its whole life. Each mix keeps its own cash and shares here, apart from your hand trades.'}
                  </Text>
                </Card>
              </Section>

              <Section n="03" title="Settings" hint={<Hint id="howItTrades" />}>
                <Tiles>
                  <NumberTile
                    label="Loss limit"
                    help={`${lossLimitText(lossLimit ?? budget)} Its shares stay in ${words.account} and keep rising and falling with prices.`}
                    unit="%"
                    sign="−"
                    options={STOCK_LOSS_PICKS}
                    recommended={budget}
                    range={STOCK_LOSS_RANGE}
                    value={lossShown}
                    onChange={setLossText}
                  />
                  <SheetTile label="How it trades" value={MODE_NAMES[mode]} wide>
                    <Card style={styles.clip}>
                      <View accessibilityRole="radiogroup" accessibilityLabel="How it trades">
                        <OptionRow
                          first
                          label={MODE_NAMES.approve}
                          detail="Each rebalance waits for your OK on Home and in Approvals."
                          checked={mode === 'approve'}
                          onPress={() => setMode('approve')}
                        />
                        <OptionRow
                          label={MODE_NAMES.auto}
                          detail="Trades on its own in the trading window. Needs the auto-trading permission."
                          checked={mode === 'auto'}
                          onPress={() => setMode('auto')}
                        />
                      </View>
                    </Card>
                  </SheetTile>
                </Tiles>
                {mode === 'auto' && allowed === false ? (
                  <Card padded style={shared.gap8}>
                    <View style={shared.head}>
                      <Led on tint={color.mustard} />
                      <Text style={[text.body, shared.ink, shared.grow]}>Auto-trade needs the auto-trading permission, and it is not on.</Text>
                    </View>
                    <Button label="See the auto-trading permission" variant="ghost" onPress={() => nav.push({ name: 'permission' })} style={shared.gap8} />
                    <Button label="Use Approve each trade instead" variant="ghost" onPress={() => setMode('approve')} />
                  </Card>
                ) : null}
                {me.pause.paused ? <Text style={[text.body, shared.gap8, shared.ink]}>Everything is paused right now, so it won’t trade until you resume in Account.</Text> : null}
              </Section>

              {own ? (
                <Section n="04" title="Test it first">
                  <Card padded>
                    {!testId || (test.data && !shownTest) ? (
                      <Text style={text.body}>Test it first: run the test for these exact holdings before you start.</Text>
                    ) : !shownTest ? (
                      <Text style={text.body}>{test.error ? `Can't load the test: ${test.error.message}` : 'Loading the test…'}</Text>
                    ) : result ? (
                      <>
                        <Text style={text.fine}>{result.caption}</Text>
                        <MeasureTable rows={result.rows} style={shared.gap8} />
                        {result.short ? <Text style={[text.fine, shared.gap8]}>{result.short}</Text> : null}
                      </>
                    ) : shownTest.status === 'failed' ? (
                      <Text style={text.body}>{shownTest.error ?? 'The test didn’t finish.'}</Text>
                    ) : (
                      <Text style={text.body}>Testing on real past prices… about a minute.</Text>
                    )}
                    {!tested ? <Button label="Back to your mix" variant="ghost" onPress={nav.back} style={shared.gap8} /> : null}
                  </Card>
                </Section>
              ) : null}

              <Section n={own ? '05' : '04'} title="Start">
                <Card padded>
                  <Text style={text.body}>
                    {usd !== null
                      ? `${formatUsd(usd)}${real ? ' of real money' : ''} kept for ${name}, ${MODE_NAMES[mode]}, loss limit ${lossLimit ?? '?'}%.`
                      : `Starts ${name} with stock cash you keep for it.`}
                  </Text>
                  <Details label="What happens next" style={shared.gap8}>
                    <Text style={text.fine}>
                      {mode === 'auto'
                        ? 'Its first trades come in the next trading window, about 30 minutes after the market opens. They show in Activity.'
                        : 'In the next trading window, about 30 minutes after the market opens, it asks to take its position. Approve it on Home; sells go first and buys follow when they fill.'}
                    </Text>
                  </Details>
                </Card>
              </Section>
            </>
          )
        }
      </Loaded>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  top16: { marginTop: 16 },
});
