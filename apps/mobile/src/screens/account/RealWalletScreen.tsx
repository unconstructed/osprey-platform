import { CASH, type Coin, type RealWallet } from '@osprey/shared';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { invalidate, useAccount, useBook, useRealCrypto } from '../../api/hooks';
import { SuccessMark } from '../../components/Celebrate';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Notice } from '../../components/StateView';
import { useToast } from '../../components/Toast';
import { Button, Card, ConfirmSheet, Details, ErrorBox, Loading, Meta, RealMoneyBadge, Row, Section, TextField } from '../../components/ui';
import { addMoneyBlocked, addMoneyErrorMessage } from '../../lib/addMoney';
import { confirmWithBiometrics } from '../../lib/biometric';
import { shortAddress } from '../../lib/chain';
import { formatQty, formatUsd, formatWhen } from '../../lib/format';
import { haptics } from '../../lib/haptics';
import { addressUrl, type RealCrypto } from '../../lib/realMoney';
import { checkRealSend, mostToSend, realSendErrorMessage } from '../../lib/realSend';
import { color, font, text } from '../../theme';
import type { Wallet } from '../../wallet/types';
import { useWallet } from '../../wallet/WalletProvider';
import { Chip } from '../trade/parts';
import { CoinbaseCryptoScreen } from './CoinbaseCryptoScreen';
import { RealCryptoSection } from './RealCryptoSection';
import { Link } from './WalletScreen';

// Account > Crypto: everything about your own crypto wallet on one page. Turn crypto on (first while it is
// off, near the end once it is on), Add money by bank or card (Privy's own window, lib/addMoney.ts guards it) or by
// sending USDC in, what is in the wallet as the server last read it (every 5 minutes), Cash out (USDC to Coinbase, say,
// which pays your bank; signed by your own login, lib/realSend.ts guards it) and Export key (Privy's own window: the way
// out if Osprey breaks). Osprey's key can't send money; only you can, here.

type LoggedIn = Extract<Wallet, { status: 'in' }>;

/** The cash, then each coin the wallet holds, with the token it is held as when that has another name. */
export function walletRows(
  coins: readonly { coin: Coin; token: string }[],
  balances: Partial<Record<Coin, number>> | null,
): { coin: Coin; label: string; detail?: string; value: string }[] {
  return coins
    .filter((c) => c.coin === CASH || (balances?.[c.coin] ?? 0) > 0)
    .map(({ coin, token }) => ({
      coin,
      label: coin === CASH ? 'Cash' : coin,
      detail: coin === CASH ? 'USDC, digital dollars' : token === coin ? undefined : `Held as ${token}`,
      value: !balances ? '—' : coin === CASH ? formatUsd(balances[CASH] ?? 0) : formatQty(balances[coin] ?? 0),
    }));
}

/** Account > Crypto, for the crypto book shown: the wallet on Base, or their own Coinbase. */
export function CryptoScreen() {
  return useBook() === 'coinbase' ? <CoinbaseCryptoScreen /> : <RealWalletScreen />;
}

function RealWalletScreen() {
  const q = useRealCrypto();
  const wallet = useWallet();
  const mine = wallet.status === 'in' ? wallet : null;
  const c = q.data?.crypto;
  let count = 0;
  const n = () => String(++count).padStart(2, '0');
  return (
    <ScreenFrame title="Crypto" refresh={{ refreshing: q.refreshing, onRefresh: () => void q.refresh() }}>
      {!c ? (
        q.error ? (
          <ErrorBox error={q.error} onRetry={() => void q.refresh()} retrying={q.refreshing} />
        ) : (
          <Loading label="Loading your wallet" />
        )
      ) : (
        <>
          {c.on ? null : <RealCryptoSection n={n()} crypto={c} />}
          {c.wallet ? (
            <>
              <AddMoneySection n={n()} address={c.wallet.address} wallet={mine} />
              <BalancesSection n={n()} crypto={c} w={c.wallet} />
              {mine ? <CashOutSection n={n()} wallet={mine} crypto={c} /> : null}
            </>
          ) : null}
          {c.on ? <RealCryptoSection n={n()} crypto={c} /> : null}
        </>
      )}
      {/* Export key needs only your Privy login, never Osprey's server: the way out still works. */}
      {mine && (c?.wallet || (!c && q.error)) ? <ExportSection n={n()} wallet={mine} /> : null}
    </ScreenFrame>
  );
}

function AddMoneySection({ n, address, wallet }: { n: string; address: string; wallet: LoggedIn | null }) {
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
    <Section n={n} title="Add money" meta={<RealMoneyBadge />}>
      {wallet ? (
        <Card padded>
          <Text style={text.heading}>From your bank or card</Text>
          <Text style={[text.body, styles.gap8]}>
            Pay in dollars and get USDC, the cash you buy coins with. The payment company checks who you are the first time, and shows its fee before you pay.
          </Text>
          {blocked ? <Notice tone="error" body={blocked} style={styles.gap8} /> : null}
          {paid ? <Notice tone="info" live body="Payment sent. Your money shows here within about 5 minutes of arriving. A bank payment can take a few days." style={styles.gap8} /> : null}
          <Button label="Add money" variant="primary" loading={paying} onPress={() => void pay()} disabledReason={blocked} style={styles.gap16} />
        </Card>
      ) : null}
      <Card padded style={wallet ? styles.gap16 : undefined}>
        <Text style={text.heading}>From another wallet or exchange</Text>
        <Text style={[text.body, styles.gap8]}>Send only USDC, and only on the Base network. Anything else could be lost.</Text>
        <Text selectable style={[styles.address, styles.gap8]}>
          {address}
        </Text>
        <Button label="Copy address" variant="secondary" icon="copy" onPress={() => void copy()} style={styles.gap16} />
      </Card>
    </Section>
  );
}

function BalancesSection({ n, crypto: c, w }: { n: string; crypto: RealCrypto; w: RealWallet }) {
  const matches = w.matchesBooks === null ? 'Not checked yet' : w.matchesBooks ? "Matches Osprey's books" : w.status === 'short' ? 'Less than the books' : 'Differs from the books';
  const diffs = Object.entries(w.diff).filter((e): e is [Coin, number | null] => e[1] !== undefined);
  return (
    <Section n={n} title="In your wallet" meta={<Meta>{w.reconciledAt ? `Read ${formatWhen(w.reconciledAt)}` : 'Not read yet'}</Meta>}>
      <Card>
        {walletRows(c.coins, w.balances).map((s, i) => (
          <Row key={s.coin} first={i === 0} label={s.label} detail={s.detail} value={s.value} />
        ))}
      </Card>
      {w.status === 'short' ? (
        <Notice tone="error" body="Your wallet holds less than Osprey's books, so automatic trading is paused. Add the difference, or resume once it matches." style={styles.gap8} />
      ) : null}
      <Details label="About these numbers" style={styles.gap8}>
        <Text style={text.fine}>{`Osprey reads your wallet every 5 minutes. ${matches}${diffs.length ? `: ${diffs.map(([coin, usd]) => `${coin} ${usd === null ? 'differs' : formatUsd(usd)}`).join(', ')}` : ''}.`}</Text>
        <Text style={[text.fine, styles.gap8]}>
          Coins you send in yourself have no purchase price here, so take-profit and trailing-stop rules leave them alone. You can still sell them by hand.
        </Text>
        <Link label="See your wallet on BaseScan" url={addressUrl(w.address)} />
      </Details>
    </Section>
  );
}

const TO_YOUR_BANK = [
  'Sell what you want to cash out on Trade. That turns it into USDC.',
  'In the Coinbase app, tap Pay, pick USDC, then Receive. Choose the Base network and copy the address.',
  'Paste it here and send.',
  'In Coinbase, turn the USDC into dollars and cash out to your bank.',
];

function CashOutSection({ n, wallet, crypto: c }: { n: string; wallet: LoggedIn; crypto: RealCrypto }) {
  const toast = useToast();
  const account = useAccount();
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<{ landed: boolean; amount: string; to: string } | null>(null);
  const balance = c.wallet?.balances?.USDC ?? null;
  const freeCash = account.data ? account.data.free.cash : null;
  const walletId = c.wallet?.id ?? null;
  const check = checkRealSend({ to, amount, from: wallet.address, bookAddress: c.wallet?.address ?? null, balance, freeCash, swapsOnTheirWay: c.activeSwaps.length });
  const all = mostToSend(balance === null || freeCash === null ? null : Math.min(balance, freeCash));
  const reason = check.blocked ?? (!walletId ? 'Turn crypto on once, so Osprey knows your wallet.' : !check.to || !check.units ? 'Enter an address and an amount first.' : null);

  async function send() {
    if (!walletId || !check.to || !check.units || check.blocked) return;
    if (!(await confirmWithBiometrics('Send USDC out of your wallet'))) return;
    setSending(true);
    try {
      const { landed } = await wallet.sendRealUsdc(walletId, check.to, check.units);
      setSent({ landed, amount: amount.trim(), to: check.to });
      setTo('');
      setAmount('');
    } catch (e) {
      toast.show(realSendErrorMessage(e), 'error');
    } finally {
      setSending(false);
      setConfirming(false);
      void invalidate('realCrypto');
    }
  }

  return (
    <Section n={n} title="Cash out" meta={<RealMoneyBadge />}>
      <Card padded>
        <Text style={text.body}>Send USDC to an exchange such as Coinbase, which can pay it into your bank.</Text>
        <Details label="How to get it to your bank">
          {TO_YOUR_BANK.map((step, i) => (
            <Text key={step} style={[text.body, i > 0 && styles.gap8]}>{`${i + 1}. ${step}`}</Text>
          ))}
        </Details>
        <View style={styles.gap16}>
          <TextField label="Send to (address on Base)" value={to} onChange={setTo} placeholder="0x…" maxLength={42} autoComplete="off" error={check.toError} />
        </View>
        <View style={styles.gap16}>
          <TextField label="Amount (USDC)" value={amount} onChange={setAmount} placeholder="0.00" keyboardType="decimal-pad" error={check.amountError} />
        </View>
        {all === '0' ? null : (
          <View style={styles.chips}>
            <Chip label={`All free cash, ${formatUsd(Math.floor(Number(all) * 100) / 100)}`} on={amount === all} onPress={() => setAmount(all)} />
          </View>
        )}
        {check.warning ? <Notice tone="error" body={check.warning} style={styles.gap8} /> : null}
        <Button label="Review" variant="primary" onPress={() => setConfirming(true)} disabledReason={reason} style={styles.gap16} />
        {sent ? (
          <View style={styles.sent}>
            <View style={styles.sentHead} accessibilityLiveRegion="polite" aria-live="polite">
              <SuccessMark size={32} />
              <Text style={[text.name, styles.grow]}>{`${sent.landed ? 'Sent' : 'On its way:'} ${sent.amount} USDC to ${shortAddress(sent.to)}`}</Text>
            </View>
            <Text style={[text.fine, styles.gap4]}>Activity shows it within about 5 minutes.</Text>
            <Link label="See it on BaseScan" url={addressUrl(sent.to)} />
          </View>
        ) : null}
      </Card>
      <ConfirmSheet
        visible={confirming}
        title={`Send ${amount.trim()} USDC?`}
        body={`Real money, to ${check.to ?? ''} on Base. Check the address: a send can't be undone. The network fee, usually about a cent, comes out of your USDC.${check.warning ? ` ${check.warning}` : ''}`}
        confirmLabel="Send"
        cancelLabel="Not now"
        danger
        busy={sending}
        onConfirm={() => void send()}
        onCancel={() => setConfirming(false)}
      />
    </Section>
  );
}

function ExportSection({ n, wallet }: { n: string; wallet: LoggedIn }) {
  const toast = useToast();
  return (
    <Section n={n} title="Export key">
      <Card padded>
        <Text style={text.body}>
          Your wallet&apos;s secret key, to use it in another app, even without Osprey. Anyone who has it can take everything, so never share it.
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
  chips: { flexDirection: 'row', gap: 8, marginTop: 8 },
  sent: { marginTop: 16, paddingTop: 16, borderTopWidth: 1, borderTopColor: color.line },
  sentHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  grow: { flex: 1 },
});
