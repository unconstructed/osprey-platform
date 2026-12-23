import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { invalidateAll, useApi, useInbox, useRealBookWaiting, useRealMoney, useRun, useStockAccount, useStockLevels, useStockProfile } from '../../api/hooks';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Button, Card, ConfirmSheet, Led, Meta, Row, Section, Toggle } from '../../components/ui';
import { realMoneyFor, realWaitingText } from '../../lib/realMoney';
import { useNav } from '../../nav/nav';
import { setHintsOn, useHintsOn } from '../../state/hints';
import { useSession } from '../../state/session';
import { color, text } from '../../theme';
import { levelLine } from '../trade/access';
import { needsRealMoney, stocksAreOff } from '../trade/stocks';
import { limitsSummary, lossLimitsSummary, pauseText, permissionStatus } from './logic';
import { RealCryptoSection } from './RealCryptoSection';
import { RealMoneySection } from './RealMoneySection';

// The Account tab, for the side shown: your login, Pause everything, your settings, money and messages, and the switch
// for real money. Crypto (the owner only) has the wallet on Base, loss limits and the tax export; Stocks has the
// Alpaca account and the stock risk level.

export function AccountScreen() {
  const { me, side, setSide, owner } = useSession();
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
  const [sheet, setSheet] = useState<'pause' | 'resume' | null>(null);
  const hintsOn = useHintsOn();
  // The owner on Stocks: what waits on the crypto side (alerts and trades to approve land there).
  const cryptoWaiting = realWaitingText(useRealBookWaiting(owner && stocksSide));

  const unread = inbox.data?.filter((m) => !m.read).length;
  const pause = pauseText(me.pause);
  const perm = permission.data ? permissionStatus(permission.data) : null;
  const brokerDetail = stocks.data
    ? `${stocks.data.broker}: ${stocks.data.ownerName}`
    : stocksAreOff(stocks.error)
      ? 'Stocks aren’t switched on yet'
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
    setSheet(null);
    // These touch nearly everything: strategies, rules, approvals, the permission, the account.
    void invalidateAll();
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
          {owner ? <Text style={[text.fine, styles.gap8]}>{`This covers ${stocksSide ? 'stocks' : 'crypto'} only. ${stocksSide ? 'Crypto' : 'Stocks'} has its own, on the other side.`}</Text> : null}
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
          ) : (
            <Row first label="Your wallet on Base" detail="Address, balances, send USDC out, export key" onPress={() => nav.push({ name: 'realWallet' })} />
          )}
          <Row label="Inbox" detail={unread ? `${unread} unread` : 'Messages from Osprey'} onPress={() => nav.push({ name: 'inbox' })} />
          {cryptoWaiting ? <Row label="Crypto needs you" detail={cryptoWaiting} onPress={() => setSide('crypto')} /> : null}
          {stocksSide ? null : <Row label="Tax export" detail="Every crypto trade, as a CSV file" onPress={() => nav.push({ name: 'taxExport' })} />}
        </Card>
      </Section>

      {stocksSide ? realMoney ? <RealMoneySection n="05" status={realMoney} /> : null : <RealCryptoSection n="05" />}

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
