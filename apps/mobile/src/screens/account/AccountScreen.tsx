import { useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { invalidateAll, useAccount, useApi, useInbox, useRealBookWaiting, useRealMoney, useRun, useStockAccount, useStockLevels, useStockProfile } from '../../api/hooks';
import { Hint } from '../../components/Hint';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, Choice, ConfirmSheet, Led, Meta, PlaceholderBadge, Row, Section, Toggle } from '../../components/ui';
import { formatUsd } from '../../lib/format';
import { modeOptions, realMoneyFor, realWaitingText, resetStocksText } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { setHintsOn, useHintsOn } from '../../state/hints';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { useWallet } from '../../wallet/WalletProvider';
import { levelLine } from '../trade/access';
import { Readout } from '../trade/parts';
import { stocksAreOff } from '../trade/stocks';
import { formatDay, limitsSummary, lossLimitsSummary, pauseText, permissionStatus, resetFacts } from './logic';
import { RealCryptoSection } from './RealCryptoSection';
import { RealMoneySection } from './RealMoneySection';

// The Account tab: login and Demo/Live, Pause everything, your settings, money, real money for stocks (the owner
// only), the Demo reset, developer tools. In REAL MONEY mode (the owner only): the real book's settings, your wallet
// on Base, and real money for crypto and for stocks; no pretend bank, reset or developer tools.

export function AccountScreen() {
  const { me, mode, setMode, loggedIn, owner } = useSession();
  const real = mode === 'real';
  const modes = modeOptions(owner);
  const nav = useNav();
  const wallet = useWallet();
  const permission = useApi('permission', api.getPermission);
  const bank = useApi(real ? null : 'bank', api.getBank);
  const inbox = useInbox();
  const account = useAccount();
  const stocks = useStockAccount();
  const stockProfile = useStockProfile();
  const stockGuide = useStockLevels();
  // Real money for stocks: the owner only. For anyone else the server says { available: false } and nothing shows.
  const realMoney = realMoneyFor(useRealMoney().data);
  const { run, busy } = useRun();
  const [sheet, setSheet] = useState<'pause' | 'resume' | 'reset' | null>(null);
  const hintsOn = useHintsOn();
  // The owner in Demo: what waits on the real book (alerts and trades to approve land there).
  const realWaiting = realWaitingText(useRealBookWaiting(owner && !real));

  const unread = inbox.data?.filter((m) => !m.read).length;
  const pause = pauseText(me.pause);
  const perm = permission.data ? permissionStatus(permission.data) : null;
  const linked = bank.data?.linked;
  const facts = resetFacts(account.data);
  const brokerDetail = stocks.data
    ? `${stocks.data.broker}: ${stocks.data.ownerName}`
    : stocksAreOff(stocks.error)
      ? 'Stocks aren’t switched on yet'
      : stocks.error
        ? stocks.error.message
        : 'Loading';

  const stockLevelDetail =
    stockProfile.data && stockGuide.data
      ? levelLine(stockProfile.data, stockGuide.data)
      : (stockProfile.error ?? stockGuide.error)?.message ?? 'Loading';

  const loginDetail =
    Platform.OS !== 'web'
      ? 'Login comes with the phone build'
      : loggedIn
        ? `Logged in${me.email ? ` as ${me.email}` : ''}`
        : wallet.status === 'unavailable'
          ? "Login isn't available right now"
          : 'Log in with email to see your own test wallet';

  async function confirm() {
    const which = sheet;
    if (which === 'pause') {
      await run(api.pauseEverything, { success: 'Everything is paused.' });
    } else if (which === 'resume') {
      await run(api.resumeTrading, { success: 'Trading is back on.' });
    } else if (which === 'reset') {
      await run(api.resetAccount, { success: 'A new pretend account is open with $10,000.' });
    }
    setSheet(null);
    // These touch nearly everything: strategies, rules, approvals, the permission, the account.
    void invalidateAll();
  }

  return (
    <ScreenFrame title="Account">
      <Section n="01" title="You" meta={<Meta led={<Led on={loggedIn} tint={color.ink} />}>{loggedIn ? 'Logged in' : 'This device'}</Meta>}>
        <Card>
          <Row first label="Login and wallet" detail={loginDetail} onPress={() => nav.push({ name: 'wallet' })} />
          <View style={styles.inset}>
            <Choice
              label="Mode"
              options={modes.map((m) => m.value)}
              value={mode}
              onChange={setMode}
              format={(m) => modes.find((o) => o.value === m)?.label ?? m}
            />
            <Text style={[text.fine, styles.gap8]}>
              {owner
                ? 'Real money: your own wallet on Base and your Alpaca account, under a red bar. Demo: pretend money at live prices, kept by Osprey. Your test wallet on Base Sepolia stays under Login and wallet.'
                : 'Demo: pretend money at live prices, kept by Osprey. Live: your own test wallet on Base Sepolia (web only for now).'}
            </Text>
          </View>
        </Card>
      </Section>

      <Section
        n="02"
        title="Trading"
        meta={
          <Meta led={<Led on={!me.pause.paused} tint={me.pause.paused ? color.loss : color.accent} />}>
            {me.pause.paused ? 'Paused' : 'On'}
          </Meta>
        }
      >
        <Card padded>
          <Text style={text.heading}>{pause.title}</Text>
          <Text style={[text.body, styles.gap8]}>{pause.detail}</Text>
          {me.pause.paused ? (
            <Button label="Resume trading" variant="primary" icon="play" onPress={() => setSheet('resume')} style={styles.gap16} />
          ) : (
            <Button label="Pause everything" variant="ink" icon="pause" onPress={() => setSheet('pause')} style={styles.gap16} />
          )}
        </Card>
      </Section>

      <Section n="03" title="Your settings">
        <Card>
          <Row first label="Limits" detail={limitsSummary(me.limits)} onPress={() => nav.push({ name: 'limits' })} />
          <Row label="Loss limits" detail={lossLimitsSummary(me.limits)} onPress={() => nav.push({ name: 'lossLimits' })} />
          <Row label="Stock risk level" detail={stockLevelDetail} onPress={() => nav.push({ name: 'stockLevel' })} />
          <Row
            label="Auto-trading permission"
            detail={perm ? perm.detail : permission.error ? permission.error.message : 'Loading'}
            onPress={() => nav.push({ name: 'permission' })}
          />
          <View style={styles.toggle}>
            <Toggle label="Hints" hint="Shows the ⓘ buttons that explain each part of the app." value={hintsOn} onChange={setHintsOn} />
          </View>
        </Card>
      </Section>

      <Section n="04" title="Money and messages">
        {real ? (
          <Card>
            <Row first label="Your wallet on Base" detail="Address, balances, send USDC out, export key" onPress={() => nav.push({ name: 'realWallet' })} />
            <Row label="Inbox" detail={unread ? `${unread} unread` : 'Messages from Osprey'} onPress={() => nav.push({ name: 'inbox' })} />
            <Row label="Tax export" detail="Every real trade, as a CSV file" onPress={() => nav.push({ name: 'taxExport' })} />
          </Card>
        ) : (
        <Card>
          <Row
            first
            label="Linked bank"
            detail={
              bank.data
                ? linked
                  ? `${linked.name} ··${linked.last4} (pretend bank)`
                  : 'No pretend bank linked yet'
                : bank.error
                  ? bank.error.message
                  : 'Loading'
            }
            onPress={() => nav.push({ name: 'bank' })}
          />
          <Row label="Stock broker" detail={brokerDetail} onPress={() => nav.push({ name: 'broker' })} />
          <Row label="Inbox" detail={unread ? `${unread} unread` : 'Messages from Osprey'} onPress={() => nav.push({ name: 'inbox' })} />
          {realWaiting ? <Row label="Real money needs you" detail={realWaiting} onPress={() => setMode('real')} /> : null}
          <Row label="Tax export" detail="Every pretend trade, as a CSV file" onPress={() => nav.push({ name: 'taxExport' })} />
        </Card>
        )}
      </Section>

      {real ? <RealCryptoSection n="05" /> : null}
      {realMoney ? <RealMoneySection n={real ? '06' : '05'} status={realMoney} /> : null}

      {real ? null : (
      <Section n={realMoney ? '06' : '05'} title="Demo account" hint={<Hint id="demo" />} meta={<Meta>Pretend money</Meta>}>
        <Card padded>
          <Text style={text.body}>
            {account.data
              ? `Opened ${formatDay(account.data.startedAt)} with ${formatUsd(account.data.startUsd)} of pretend money.`
              : account.error
                ? account.error.message
                : 'Your pretend account.'}
          </Text>
          <Button label="Reset Demo" variant="secondary" onPress={() => setSheet('reset')} style={styles.gap16} />
        </Card>
      </Section>
      )}

      {me.devTools && !real ? (
        <Section n={realMoney ? '07' : '06'} title="Developer tools" meta={<Meta>Testing only</Meta>}>
          <Card>
            <Row
              first
              label="Developer tools"
              detail="Test signals, finish pretend transfers, app details"
              right={<PlaceholderBadge label="Dev only" />}
              onPress={() => nav.push({ name: 'devTools' })}
            />
          </Card>
        </Section>
      ) : null}

      <ConfirmSheet
        visible={sheet === 'pause'}
        title="Pause everything?"
        body="This stops every automatic trade: strategies, rules and recurring buys. Trades waiting for your approval are cancelled, and the auto-trading permission is turned off. Nothing is sold: you still hold your coins, and they keep rising and falling with prices. You can still trade by hand. Resume any time; then grant the permission again."
        confirmLabel="Pause everything"
        cancelLabel="Keep trading"
        danger
        busy={busy}
        onConfirm={() => void confirm()}
        onCancel={() => setSheet(null)}
      />
      <ConfirmSheet
        visible={sheet === 'resume'}
        title="Resume trading?"
        body="Strategies, rules and recurring buys can trade on their own again. Strategies catch up to their latest targets at today’s prices; recurring buys missed while paused are not made up. Auto-trade also needs the auto-trading permission: grant it again in Account if it was turned off."
        confirmLabel="Resume trading"
        cancelLabel="Stay paused"
        busy={busy}
        onConfirm={() => void confirm()}
        onCancel={() => setSheet(null)}
      />
      <ConfirmSheet
        visible={sheet === 'reset'}
        title="Reset Demo?"
        body={`Opens a new pretend account with $10,000. Your strategies (your own mix too) stop, rules and recurring buys are removed, and trades waiting for approval are cancelled. Activity keeps the old record. ${resetStocksText(stocks.data?.owner)}`}
        confirmLabel="Reset Demo"
        cancelLabel="Keep Demo"
        danger
        busy={busy}
        onConfirm={() => void confirm()}
        onCancel={() => setSheet(null)}
      >
        {facts ? (
          <>
            <Text style={[text.label, styles.factsHead]}>What resets</Text>
            <Readout lines={facts} />
          </>
        ) : null}
      </ConfirmSheet>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  // A switch row in a list card: the rows' inset and the rule above.
  toggle: { paddingHorizontal: 16, paddingVertical: 4, borderTopWidth: 1, borderTopColor: color.line },
  inset: { padding: 16, borderTopWidth: 1, borderTopColor: color.line },
  factsHead: { marginBottom: 8 },
});
