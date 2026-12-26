import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { invalidateAll, useApi, useInbox, useRealBookWaiting, useRealCrypto, useRealMoney, useRun, useStockAccount, useStockLevels, useStockProfile } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, Led, Meta, Row, Section, Toggle } from '../../components/ui';
import { realMoneyFor, realWaitingText } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { setHintsOn, useHintsOn } from '../../state/hints';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { levelLine } from '../trade/access';
import { needsPaperAccount, needsRealMoney, stocksAreOff } from '../trade/stocks';
import { limitsSummary, lossLimitsSummary, pauseText, permissionStatus } from './logic';
import { RealMoneySection } from './RealMoneySection';

// The Account tab, for the side shown: your login, Pause everything, your settings, money and messages. Crypto has your
// wallet on Base (its own page: the switch, add money, cash out), loss limits and the tax export; Stocks has the Alpaca
// account, the stock risk level and its real-money switch. The paper account is opened from here, and in it this screen
// has its reset and the way back instead.

export function AccountScreen() {
  const { me, side, setSide, realCrypto, paper, setPaper } = useSession();
  const stocksSide = side === 'stocks';
  const nav = useNav();
  const permission = useApi('permission', api.getPermission);
  const inbox = useInbox();
  const stocks = useStockAccount();
  const stockProfile = useStockProfile();
  const stockGuide = useStockLevels();
  // Real money for stocks: { available: false } for anyone who can't use it, and then nothing shows.
  const realMoney = realMoneyFor(useRealMoney().data);
  const { run, busy } = useRun();
  const [sheet, setSheet] = useState<'pause' | 'resume' | 'reset' | null>(null);
  const [switching, setSwitching] = useState(false);
  const hintsOn = useHintsOn();
  // On Stocks: what waits on the crypto side (alerts and trades to approve land there).
  const cryptoWaiting = realWaitingText(useRealBookWaiting(realCrypto && stocksSide && !paper));
  const crypto = useRealCrypto(!stocksSide && !paper).data?.crypto;

  const unread = inbox.data?.filter((m) => !m.read).length;
  const pause = pauseText(me.pause);
  const perm = permission.data ? permissionStatus(permission.data) : null;
  const brokerDetail = stocks.data
    ? `${stocks.data.broker}: ${stocks.data.ownerName}`
    : stocksAreOff(stocks.error)
      ? 'Stocks aren’t switched on yet'
      : needsPaperAccount(stocks.error)
        ? 'Connect your Alpaca paper account'
        : needsRealMoney(stocks.error)
        ? realMoney?.account
          ? 'Connected. Real money is off'
          : 'Connect your Alpaca account'
        : (stocks.error?.message ?? 'Loading');
  const stockLevelDetail =
    stockProfile.data && stockGuide.data
      ? levelLine(stockProfile.data, stockGuide.data)
      : (stockProfile.error ?? stockGuide.error)?.message ?? 'Loading';

  async function confirm() {
    if (sheet === 'pause') await run(api.pauseEverything, { success: 'Everything is paused.' });
    else if (sheet === 'resume') await run(api.resumeTrading, { success: 'Trading is back on.' });
    else if (sheet === 'reset') await run(api.resetAccount, { success: 'Your paper account starts again with $10,000.' });
    setSheet(null);
    // These touch nearly everything: strategies, rules, approvals, the permission, the account.
    void invalidateAll();
  }

  async function switchPaper(on: boolean) {
    setSwitching(true);
    await setPaper(on);
    setSwitching(false);
  }

  return (
    <ScreenFrame title="Account">
      <Section n="01" title="You" meta={<Meta led={<Led on tint={color.ink} />}>Logged in</Meta>}>
        <Card>
          <Row first label="Login" detail={me.email ? `Logged in as ${me.email}` : 'Logged in'} onPress={() => nav.push({ name: 'wallet' })} />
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
          {realCrypto && !paper ? <Text style={[text.fine, styles.gap8]}>{`This covers ${stocksSide ? 'stocks' : 'crypto'} only. ${stocksSide ? 'Crypto' : 'Stocks'} has its own, on the other side.`}</Text> : null}
        </Card>
      </Section>

      <Section n="03" title="Your settings">
        <Card>
          <Row first label="Limits" detail={limitsSummary(me.limits)} onPress={() => nav.push({ name: 'limits' })} />
          {stocksSide ? (
            <Row label="Stock risk level" detail={stockLevelDetail} onPress={() => nav.push({ name: 'stockLevel' })} />
          ) : (
            <Row label="Loss limits" detail={lossLimitsSummary(me.limits)} onPress={() => nav.push({ name: 'lossLimits' })} />
          )}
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
        <Card>
          {stocksSide ? (
            <Row first label="Stock broker" detail={brokerDetail} onPress={() => nav.push({ name: 'broker' })} />
          ) : paper ? null : (
            <Row
              first
              label="Your wallet on Base"
              detail={!crypto ? 'Add money, cash out, balances' : crypto.on ? 'Crypto is on. Add money, cash out, balances' : 'Crypto is off. Turn it on here'}
              onPress={() => nav.push({ name: 'realWallet' })}
            />
          )}
          <Row first={paper && !stocksSide} label="Inbox" detail={unread ? `${unread} unread` : 'Messages from Osprey'} onPress={() => nav.push({ name: 'inbox' })} />
          {cryptoWaiting ? <Row label="Crypto needs you" detail={cryptoWaiting} onPress={() => setSide('crypto')} /> : null}
          {stocksSide ? null : <Row label="Tax export" detail={`Every ${paper ? 'paper crypto' : 'crypto'} trade, as a CSV file`} onPress={() => nav.push({ name: 'taxExport' })} />}
        </Card>
      </Section>

      {!paper && stocksSide && realMoney ? <RealMoneySection n="05" status={realMoney} /> : null}

      <Section n={!paper && stocksSide && realMoney ? '06' : '05'} title="Paper account">
        <Card padded>
          <Text style={text.body}>
            {paper
              ? me.realMoney.started
                ? "You're in your paper account: practice trades at live prices. Your real accounts carry on as you left them."
                : "You start in your paper account: practice trades at live prices. Once you connect a real-money account, Osprey opens on that instead."
              : 'Practise with $10,000 of paper money at live prices. It has its own strategies, rules and limits, and never touches your real accounts.'}
          </Text>
          <Button
            label={paper ? 'Go to real money' : 'Open your paper account'}
            variant={paper ? 'primary' : 'secondary'}
            onPress={() => void switchPaper(!paper)}
            loading={switching}
            style={styles.gap16}
          />
          {paper ? <Button label="Reset paper account" variant="secondary" onPress={() => setSheet('reset')} style={styles.gap8} /> : null}
        </Card>
      </Section>

      <ConfirmSheet
        visible={sheet === 'pause'}
        title="Pause everything?"
        body="This stops every automatic trade: strategies, rules and recurring buys. Trades waiting for your approval are cancelled, and the auto-trading permission is turned off. Nothing is sold: you keep what you hold, and it keeps rising and falling with prices. You can still trade by hand. Resume any time; then grant the permission again."
        confirmLabel="Pause everything"
        cancelLabel="Keep trading"
        danger
        busy={busy}
        onConfirm={() => void confirm()}
        onCancel={() => setSheet(null)}
      />
      <ConfirmSheet
        visible={sheet === 'reset'}
        title="Reset your paper account?"
        body="It starts again with $10,000 of paper cash. Your paper crypto is gone, its strategies and recurring buys stop, its rules are removed, and trades waiting for your OK are cancelled. Activity keeps the old record. Paper stocks stay as they are, in your Alpaca paper account."
        confirmLabel="Reset paper account"
        cancelLabel="Keep it"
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
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  // A switch row in a list card: the rows' inset and the rule above.
  toggle: { paddingHorizontal: 16, paddingVertical: 4, borderTopWidth: 1, borderTopColor: color.line },
});
