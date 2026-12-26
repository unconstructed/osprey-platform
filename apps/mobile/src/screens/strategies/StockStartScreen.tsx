import type { StockMixSettings } from '@osprey/shared';
import { useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { useApi, useRun, useStockAccount, type ApiKey } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { useToast } from '../../components/Toast';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, Led, RealMoneyBadge, RealMoneyNote, Row, Section } from '../../components/ui';
import { checkAmount, formatUsd } from '../../lib/format';
import { formWords, isReal } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { stocksBlocked } from '../trade/stocks';
import { StocksOff } from '../trade/StocksPanel';
import { mixName, parseNumber } from './logic';
import { StockMoney } from './HowMuch';
import { MeasureTable, MixBar, MODE_NAMES, OptionRow, shared, StockLossTile, type Mode } from './parts';
import {
  holdingsPreview,
  OWN_LOSS_LIMIT,
  OWN_STOCKS,
  OWN_STOCKS_NAME,
  permissionOn,
  sameSettings,
  startedText,
  startProblem,
  STOCK_LOSS_RANGE,
  testText,
  stockMixDoes,
} from './stockMixes';
import { SheetTile, Tiles } from './tiles';
import { WhatItDoes } from './WhatItDoes';

const AFTER_START: ApiKey[] = ['stockSubscriptions', 'stocks', 'activity', 'stockRebalances', 'realMoney'];

type FormProps = {
  /** An Osprey mix's slug, or "own-stocks" with what was `built` and tested. */
  slug: string;
  name: string;
  title: string;
  /** Its own loss limit, our suggestion. */
  budget: number;
  /** Its "What it does" card. */
  does: ReactNode;
  amount?: string;
  built?: { settings: StockMixSettings; testId: string; name: string };
  /** Your own mix: its test of exactly these settings has finished. */
  tested?: boolean;
  /** Why it can't start, for a reason the form doesn't know. */
  blocked?: string | null;
  /** The page's other sections, under the form. `amount`: what's typed; `from`: the first one's number. */
  children: (amount: string, from: number) => ReactNode;
};

/**
 * Starting a stock mix, as its page: how much stock cash to keep for it, its loss limit and how it trades, and where it
 * runs (fixed for its life), then a summary to confirm. With real money on it runs with real money: the form says
 * REAL MONEY, and the start says realMoney: true (409 from the server if that changed meanwhile). With no stock
 * account yet, the way to one stands where the form would be.
 */
export function StockStartForm({ slug, name, title, budget, does, amount: typed = '', built, tested = false, blocked, children }: FormProps) {
  const nav = useNav();
  const { me } = useSession();
  const { run, busy } = useRun();
  const toast = useToast();
  const account = useStockAccount();
  const permission = useApi('permission', api.getPermission);
  const owner = account.data?.owner;
  const real = isReal(owner);
  const words = formWords({ owner, ownerName: account.data?.ownerName, failed: !!account.error });

  const [amount, setAmount] = useState(typed);
  const [mode, setMode] = useState<Mode>('approve');
  const [lossText, setLossText] = useState<string | null>(null); // null: the mix's own loss limit
  const [sheet, setSheet] = useState(false);
  const lossShown = lossText ?? String(budget);
  const lossLimit = parseNumber(lossShown, STOCK_LOSS_RANGE);
  const { usd } = checkAmount(amount);
  const allowed = permissionOn(permission.data);
  const problem = blocked ?? startProblem({ usd, free: account.data?.freeCash, freeError: account.error?.message, mode, permission: allowed, lossLimit, own: !!built, tested });

  async function start() {
    if (usd === null || lossLimit === null) return;
    const started = await run(() => api.startStockMix({ mix: slug, allocationUsd: usd, mode, lossLimitPct: lossLimit, realMoney: real, ...built }), { invalidates: AFTER_START });
    setSheet(false);
    if (!started) return;
    toast.show(startedText(started), 'success');
    nav.reset({ name: 'stockRun', id: started.id });
  }

  if (stocksBlocked(account.error)) {
    return (
      <ScreenFrame title={title}>
        {does}
        <View style={styles.top16}>
          <StocksOff />
        </View>
        {children(amount, 1)}
      </ScreenFrame>
    );
  }

  return (
    <ScreenFrame title={title} pinned={<Button label={`Start ${name}`} variant="primary" onPress={() => setSheet(true)} loading={busy} disabledReason={problem} />}>
      {real ? <RealMoneyNote body="Real money is on: this mix will run with real dollars in your Alpaca account for its whole life." style={styles.top16} /> : null}
      {does}
      <StockMoney n="01" value={amount} onChange={setAmount} note={words.money} />

      <Section n="02" title="Settings" hint={<Hint id="howItTrades" />}>
        <Tiles>
          <StockLossTile value={lossShown} onChange={setLossText} suggested={budget} />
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

      <Section n="03" title="Where it runs" meta={real ? <RealMoneyBadge /> : undefined}>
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

      {children(amount, 4)}

      <ConfirmSheet
        visible={sheet}
        title={`Start ${name}?`}
        confirmLabel={`Start ${name}`}
        cancelLabel="Keep editing"
        busy={busy}
        onCancel={() => setSheet(false)}
        onConfirm={() => void start()}
      >
        <View style={shared.stack}>
          {usd !== null ? (
            <Card style={styles.clip}>
              <Row first label="Put in" value={`${formatUsd(usd)} ${real ? 'real' : 'paper'} money`} />
              <Row label="Where it runs" detail={words.name} />
              <Row label="Each trade" value={MODE_NAMES[mode]} />
              <Row label="Loss limit" value={`${lossLimit ?? '?'}%`} />
            </Card>
          ) : null}
          <Text style={text.fine}>
            {mode === 'auto'
              ? 'Its first trades come in the next trading window, about 30 minutes after the market opens. They show in Activity.'
              : 'In the next trading window, about 30 minutes after the market opens, it asks to take its position. Approve it on Home; sells go first and buys follow when they fill.'}
          </Text>
        </View>
      </ConfirmSheet>
    </ScreenFrame>
  );
}

/** Start your own stock mix: the `settings` built, the `testId` of their Test it first, and the name it was given (`named`). */
export function StockStartScreen({ settings, testId, amount, named }: { settings: StockMixSettings; testId: string; amount: string; named: string }) {
  const nav = useNav();
  const test = useApi(`stockTest:${testId}`, () => api.getStockTest(testId));
  const name = mixName(named, OWN_STOCKS_NAME);
  const split = holdingsPreview(settings.holdings);
  // It starts after a finished test of exactly these settings (a failed one counts too); any other doesn't count.
  const shownTest = test.data && sameSettings(test.data.settings, settings) ? test.data : null;
  const tested = shownTest?.status === 'done' || shownTest?.status === 'failed';
  const result = shownTest?.status === 'done' && shownTest.result ? testText(shownTest.result) : null;
  return (
    <StockStartForm
      slug={OWN_STOCKS}
      name={name}
      title={`Start ${name}`}
      budget={OWN_LOSS_LIMIT}
      does={<WhatItDoes summary={stockMixDoes(settings.holdings, settings)} picture={<MixBar dark preview={split} tints={split.tints} />} style={shared.gap16} />}
      amount={amount}
      built={{ settings, testId, name: named }}
      tested={tested}
    >
      {(_, from) => (
        <Section n={String(from).padStart(2, '0')} title="Test it first">
          <Card padded>
            {test.data && !shownTest ? (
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
      )}
    </StockStartForm>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  top16: { marginTop: 16 },
});
