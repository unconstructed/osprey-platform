import { CASH, type Coin } from '@osprey/shared';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useAccount, useRealCrypto } from '../../api/hooks';
import { SuccessMark } from '../../components/Celebrate';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Notice } from '../../components/StateView';
import { useToast } from '../../components/Toast';
import { Button, Card, ConfirmSheet, ErrorBox, Loading, Meta, RealMoneyBadge, Row, Section, TextField } from '../../components/ui';
import { addMoneyBlocked, addMoneyErrorMessage } from '../../lib/addMoney';
import { shortAddress, type Hex } from '../../lib/chain';
import { formatQty, formatUsd, formatWhen } from '../../lib/format';
import { haptics } from '../../lib/haptics';
import { addressUrl, txUrl, type RealCrypto } from '../../lib/realMoney';
import { checkRealSend, realSendErrorMessage } from '../../lib/realSend';
import { color, font, text } from '../../theme';
import type { Wallet } from '../../wallet/types';
import { useWallet } from '../../wallet/WalletProvider';
import { Link } from './WalletScreen';

// REAL MONEY > Account > Your wallet on Base (the owner only): the wallet Osprey's books follow, its balances as the
// server last read them (every 5 minutes), whether they match the books, ETH for network fees, Add money by bank or card
// (Privy's own window, lib/addMoney.ts guards it), Send USDC out (signed by
// you in Privy's own window, lib/realSend.ts guards it) and Export key (Privy's own window: the way out if Osprey
// breaks). Osprey's key can't send money; only you can, here.

type LoggedIn = Extract<Wallet, { status: 'in' }>;

/** The cash, then each coin real money trades, with the token it is held as ("XRP, held as cbXRP"). */
export function walletRows(coins: readonly { coin: Coin; token: string }[]): { coin: Coin; label: string }[] {
  return coins.map((t) => ({ coin: t.coin, label: t.coin === CASH ? `${CASH} (cash)` : t.token === t.coin ? t.coin : `${t.coin}, held as ${t.token}` }));
}

export function RealWalletScreen() {
  const q = useRealCrypto();
  const wallet = useWallet();
  const c = q.data?.crypto;
  return (
    <ScreenFrame title="Your wallet on Base" refresh={{ refreshing: q.refreshing, onRefresh: () => void q.refresh() }}>
      {!c ? (
        q.error ? (
          <>
            <ErrorBox error={q.error} onRetry={() => void q.refresh()} retrying={q.refreshing} />
            {/* Export key needs only your Privy login, never Osprey's server: the way out still works. */}
            {wallet.status === 'in' ? <ExportSection wallet={wallet} /> : null}
          </>
        ) : (
          <Loading label="Loading your wallet" />
        )
      ) : !c.wallet ? (
        <Card padded>
          <Text style={text.heading}>Not linked yet</Text>
          <Text style={[text.body, styles.gap8]}>Osprey learns your wallet when you turn on real money for crypto in Account.</Text>
        </Card>
      ) : (
        <>
          <AddMoneySection address={c.wallet.address} wallet={wallet.status === 'in' ? wallet : null} />
          <BalancesSection crypto={c} />
          {wallet.status === 'in' ? (
            <>
              <SendSection wallet={wallet} crypto={c} />
              <ExportSection wallet={wallet} />
            </>
          ) : (
            <Section n="03" title="Send USDC out and export key">
              <Card padded>
                <Text style={text.body}>
                  {wallet.status === 'loading' || wallet.status === 'creating'
                    ? 'Your wallet is still loading.'
                    : 'Both need your Privy login in this browser, since you approve them in Privy’s own window. Log in under Account, Login and wallet.'}
                </Text>
              </Card>
            </Section>
          )}
        </>
      )}
    </ScreenFrame>
  );
}

function AddMoneySection({ address, wallet }: { address: string; wallet: LoggedIn | null }) {
  const toast = useToast();
  const [paying, setPaying] = useState(false);
  const [paid, setPaid] = useState(false);
  const blocked = wallet ? addMoneyBlocked(wallet.address, address) : null;
  async function pay() {
    if (!wallet || blocked) return;
    setPaying(true);
    try {
      await wallet.addMoney();
      setPaid(true);
    } catch (e) {
      const message = addMoneyErrorMessage(e);
      if (message) toast.show(message, 'error');
    } finally {
      setPaying(false);
    }
  }
  async function copy() {
    try {
      await Clipboard.setStringAsync(address);
      haptics.success();
      toast.show('Address copied.', 'success');
    } catch {
      toast.show("Couldn't copy here. Press and hold the address to copy it.", 'error');
    }
  }
  return (
    <Section n="01" title="Add money" meta={<RealMoneyBadge />}>
      {wallet ? (
        <Card padded>
          <Text style={text.heading}>From your bank or card</Text>
          <Text style={[text.body, styles.gap8]}>
            Pay in dollars and get USDC, the cash you buy coins with. The payment company checks who you are the first time, and shows its fee before you pay.
          </Text>
          {blocked ? <Notice tone="error" body={blocked} style={styles.gap8} /> : null}
          {paid ? <Notice tone="info" live body="Payment sent. Your USDC shows here within about 5 minutes of arriving. A bank payment can take a few days." style={styles.gap8} /> : null}
          <Button label="Add money" variant="primary" loading={paying} onPress={() => void pay()} disabledReason={blocked} style={styles.gap16} />
        </Card>
      ) : null}
      <Card padded style={wallet ? styles.gap16 : undefined}>
        <Text style={text.heading}>Or send crypto you already have</Text>
        <Text selectable style={[styles.address, styles.gap8]}>
          {address}
        </Text>
        <Text style={[text.fine, styles.gap8]}>
          Send USDC, or a little ETH for network fees, to this address. Only send on Base.
        </Text>
        <Button label="Copy address" variant="secondary" icon="copy" onPress={() => void copy()} style={styles.gap16} />
        <Link label="See it on BaseScan" url={addressUrl(address)} />
      </Card>
    </Section>
  );
}

function BalancesSection({ crypto: c }: { crypto: RealCrypto }) {
  const w = c.wallet;
  if (!w) return null;
  const matches = w.matchesBooks === null ? 'Not checked yet' : w.matchesBooks ? "Matches Osprey's books" : w.status === 'short' ? 'Less than the books' : 'Differs from the books';
  const diffs = Object.entries(w.diff).filter((e): e is [Coin, number | null] => e[1] !== undefined);
  return (
    <Section n="02" title="In your wallet" meta={<Meta>{w.reconciledAt ? `Read ${formatWhen(w.reconciledAt)}` : 'Not read yet'}</Meta>}>
      <Card>
        {walletRows(c.coins).map((s, i) => (
          <Row key={s.coin} first={i === 0} label={s.label} value={!w.balances ? '—' : s.coin === CASH ? `${(w.balances[CASH] ?? 0).toFixed(2)} USDC` : `${formatQty(w.balances[s.coin] ?? 0)} ${s.coin}`} />
        ))}
        <Row label="ETH for network fees" detail={w.lowOnFees ? 'Low: add a little ETH on Base' : 'Pays for each swap'} value={w.ethForFees === null ? '—' : formatQty(w.ethForFees)} />
        <Row label="Osprey's books" detail={diffs.length ? diffs.map(([coin, usd]) => `${coin} ${usd === null ? 'differs' : formatUsd(usd)}`).join(' · ') : undefined} value={matches} />
      </Card>
      {w.lowOnFees ? (
        <Notice tone="error" body="Low on ETH for network fees. Swaps stop until you send a little ETH on Base to this address." style={styles.gap8} />
      ) : null}
      {w.status === 'short' ? (
        <Notice tone="error" body="Your wallet holds less than Osprey's books, so automatic trading is paused and no swap is made. Add the difference, or resume once it matches." style={styles.gap8} />
      ) : null}
      <Text style={[text.fine, styles.gap8]}>
        Read by Osprey&apos;s server every 5 minutes. Coins you send in or out show in Activity as Received on Base or Sent from Base. Coins from outside Osprey have no purchase price here, so take-profit and trailing-stop rules leave them alone; you can still sell them by hand.
      </Text>
    </Section>
  );
}

function SendSection({ wallet, crypto: c }: { wallet: LoggedIn; crypto: RealCrypto }) {
  const toast = useToast();
  const account = useAccount();
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<{ hash: Hex; amount: string; to: string } | null>(null);
  const check = checkRealSend({
    to,
    amount,
    from: wallet.address,
    bookAddress: c.wallet?.address ?? null,
    balance: c.wallet?.balances?.USDC ?? null,
    freeCash: account.data ? account.data.free.cash : null,
    swapsOnTheirWay: c.activeSwaps.length,
  });
  const reason = check.blocked ?? (!check.to || !check.units ? 'Enter an address and an amount first.' : null);

  async function send() {
    if (!check.to || !check.units || check.blocked) return;
    setSending(true);
    try {
      const hash = await wallet.sendRealUsdc(check.to, check.units);
      setSent({ hash, amount: amount.trim(), to: check.to });
      setTo('');
      setAmount('');
    } catch (e) {
      toast.show(realSendErrorMessage(e), 'error');
    } finally {
      setSending(false);
      setConfirming(false);
    }
  }

  return (
    <Section n="03" title="Send USDC out" meta={<RealMoneyBadge />}>
      <Card padded>
        <TextField label="To address on Base" value={to} onChange={setTo} placeholder="0x…" maxLength={42} autoComplete="off" error={check.toError} />
        <View style={styles.gap16}>
          <TextField label="Amount (USDC)" value={amount} onChange={setAmount} placeholder="0.00" keyboardType="decimal-pad" error={check.amountError} />
          {account.data ? <Text style={[text.fine, styles.gap4]}>{`Free cash ${formatUsd(account.data.free.cash)}: this much can go without leaving strategies short.`}</Text> : null}
        </View>
        {check.warning ? <Notice tone="error" body={check.warning} style={styles.gap8} /> : null}
        <Text style={[text.fine, styles.gap8]}>On Base only. You sign it in Privy&apos;s window; Osprey&apos;s key can&apos;t send. A send can&apos;t be undone.</Text>
        <Button label="Review send" variant="primary" onPress={() => setConfirming(true)} disabledReason={reason} style={styles.gap16} />
        {sent ? (
          <View style={styles.sent}>
            <View key={sent.hash} style={styles.sentHead} accessibilityLiveRegion="polite" aria-live="polite">
              <SuccessMark size={32} />
              <Text style={[text.name, styles.grow]}>{`Sent ${sent.amount} USDC to ${shortAddress(sent.to)}`}</Text>
            </View>
            <Text style={[text.fine, styles.gap4]}>It shows in Activity as Sent from Base once Osprey reads your wallet again.</Text>
            <Link label="See the send on BaseScan" url={txUrl(sent.hash)} />
          </View>
        ) : null}
      </Card>
      <ConfirmSheet
        visible={confirming}
        title={`Send ${amount.trim()} USDC?`}
        body={`Real money: to ${check.to ? shortAddress(check.to) : ''} on Base. A send can't be undone. ${check.warning ?? ''} Privy asks you to approve it next.`}
        confirmLabel="Send USDC"
        cancelLabel="Not now"
        danger
        busy={sending}
        onConfirm={() => void send()}
        onCancel={() => setConfirming(false)}
      />
    </Section>
  );
}

function ExportSection({ wallet }: { wallet: LoggedIn }) {
  const toast = useToast();
  return (
    <Section n="04" title="Export key">
      <Card padded>
        <Text style={text.body}>
          Your wallet&apos;s key, shown in Privy&apos;s own window, so you can use the wallet in another app. Osprey never sees it. This is your way out if Osprey ever breaks.
        </Text>
        <Button
          label="Export key"
          variant="secondary"
          onPress={() => void wallet.exportKey().catch(() => toast.show("Privy's window didn't open. Try again.", 'error'))}
          style={styles.gap16}
        />
      </Card>
    </Section>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  address: { fontFamily: font.mono, fontSize: 13, lineHeight: 20, color: color.ink },
  sent: { marginTop: 16, paddingTop: 16, borderTopWidth: 1, borderTopColor: color.line },
  sentHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  grow: { flex: 1 },
});
