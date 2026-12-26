import type { Coin, RealWallet } from '@osprey/shared';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import * as api from '../../api/client';
import { invalidate, POLL, useAccount, useApi, useBook, useRealCrypto } from '../../api/hooks';
import { PaperCashButton } from '../../components/AddPaperCash';
import { SuccessMark } from '../../components/Celebrate';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Notice } from '../../components/StateView';
import { useToast } from '../../components/Toast';
import { Button, Card, CoinMark, ConfirmSheet, Details, ErrorBox, Loading, Row, TextButton, TextField } from '../../components/ui';
import { addMoneyBlocked, arrivedSince, keepWaiting, pay, type Payment, paymentWords } from '../../lib/addMoney';
import { confirmWithBiometrics } from '../../lib/biometric';
import { shortAddress } from '../../lib/chain';
import { formatUsd, formatWhen } from '../../lib/format';
import { haptics } from '../../lib/haptics';
import { addressUrl, type RealCrypto } from '../../lib/realMoney';
import { checkRealSend, mostToSend, realSendErrorMessage } from '../../lib/realSend';
import { useNav } from '../../nav/nav';
import { usePayment } from '../../state/payment';
import { color, font, text } from '../../theme';
import type { Wallet } from '../../wallet/types';
import { useWallet } from '../../wallet/WalletProvider';
import { Chip } from '../trade/parts';
import { AccountCard, HistorySection, MoveMoney, OwnedSection, ThisAccount } from './AccountPage';
import { activityLines, cashIn, coinLines } from './accounts';
import { CoinbaseCryptoScreen } from './CoinbaseCryptoScreen';
import { RealCryptoSection } from './RealCryptoSection';
import { Link } from './WalletScreen';

// Account > Crypto: your own crypto wallet, on the page every account has: what is in it, Deposit and Withdraw (each
// its own page, below), what you own, its history, the switch that turns crypto on (first while it is off), the
// wallet's address and Export key (Privy's own window: the way out if Osprey breaks). Osprey's key can't send money;
// only you can, on the Withdraw page. In the paper account: the paper money.

type LoggedIn = Extract<Wallet, { status: 'in' }>;

/** Account > Crypto, for the crypto book shown: the wallet on Base, their own Coinbase, or the paper account's. */
export function CryptoScreen() {
  const book = useBook();
  return book === 'coinbase' ? <CoinbaseCryptoScreen /> : book === 'paper' ? <PaperCryptoScreen /> : <RealWalletScreen />;
}

/** What is in the crypto book shown. */
function useCryptoAccount(on = true) {
  const account = useAccount();
  const history = useApi(on ? 'activity:account' : null, () => api.getActivity({ limit: 200 }), { pollMs: POLL.account });
  const a = account.data;
  const cash = a && cashIn(a);
  const total = a ? a.totalValueUsd : account.error ? null : undefined;
  return { account, history, total, cash, invested: total == null || cash === undefined ? undefined : total - cash };
}

function Holdings({ n, account }: { n: string; account: ReturnType<typeof useAccount> }) {
  const nav = useNav();
  if (!account.data) return account.error ? <ErrorBox error={account.error} onRetry={() => void account.refresh()} retrying={account.refreshing} /> : null;
  return (
    <OwnedSection n={n} empty="No coins yet">
      {coinLines(account.data).map((c, i) => (
        <Row key={c.coin} first={i === 0} mark={<CoinMark coin={c.coin} size={36} />} label={c.name} detail={c.qty} value={formatUsd(c.usd)} onPress={() => nav.push({ name: 'coin', coin: c.coin })} />
      ))}
    </OwnedSection>
  );
}

function PaperCryptoScreen() {
  const { account, history, total, cash, invested } = useCryptoAccount();
  return (
    <ScreenFrame title="Crypto" refresh={{ refreshing: account.refreshing, onRefresh: () => void Promise.all([account.refresh(), history.refresh()]) }}>
      <AccountCard name="Paper crypto" total={total} cash={cash} invested={invested} actions={<PaperCashButton />} />
      <Holdings n="01" account={account} />
      <HistorySection n="02" q={history} lines={activityLines} />
    </ScreenFrame>
  );
}

function RealWalletScreen() {
  const nav = useNav();
  const toast = useToast();
  const q = useRealCrypto();
  const wallet = useWallet();
  const mine = wallet.status === 'in' ? wallet : null;
  const c = q.data?.crypto;
  const w = c?.wallet;
  const { account, history, total, cash, invested } = useCryptoAccount(!!w);
  const [exporting, setExporting] = useState(false);
  let count = 0;
  const n = () => String(++count).padStart(2, '0');
  // Export key needs only your Privy login, never Osprey's server: the way out still works.
  const canExport = mine && (w || (!c && q.error));
  const exportKey = () => {
    setExporting(false);
    void mine?.exportKey().catch(() => toast.show("Privy's window didn't open. Try again.", 'error'));
  };
  return (
    <ScreenFrame title="Crypto" refresh={{ refreshing: q.refreshing, onRefresh: () => void Promise.all([q.refresh(), account.refresh(), history.refresh()]) }}>
      {!c ? (
        q.error ? (
          <ErrorBox error={q.error} onRetry={() => void q.refresh()} retrying={q.refreshing} />
        ) : (
          <Loading label="Loading your wallet" />
        )
      ) : (
        <>
          {w ? (
            <AccountCard
              name="Your Osprey wallet"
              total={total}
              cash={cash}
              invested={invested}
              actions={<MoveMoney quiet={!c.on} ways={[{ kind: 'crypto', detail: '', go: (out) => nav.push({ name: out ? 'cryptoWithdraw' : 'cryptoDeposit' }) }]} />}
            />
          ) : null}
          {w?.status === 'short' ? (
            <Notice tone="error" body="Your wallet holds less than Osprey's books, so automatic trading is paused. Add the difference, or resume once it matches." style={styles.gap8} />
          ) : null}
          {c.on ? null : <RealCryptoSection n={n()} crypto={c} />}
          {w ? (
            <>
              <Holdings n={n()} account={account} />
              <AboutNumbers crypto={c} />
              <HistorySection n={n()} q={history} lines={activityLines} />
            </>
          ) : null}
          {c.on ? <RealCryptoSection n={n()} crypto={c} /> : null}
        </>
      )}
      <ThisAccount n={n()}>
        {w ? <Row label="Wallet address" detail={shortAddress(w.address)} onPress={() => nav.push({ name: 'cryptoDeposit' })} /> : null}
        {canExport ? <Row label="Export key" detail="To use your wallet in another app" onPress={() => setExporting(true)} /> : null}
      </ThisAccount>
      <ConfirmSheet
        visible={exporting}
        title="Export your wallet's key?"
        body="It works in any wallet app, even without Osprey. Anyone who has it can take everything, so never share it."
        confirmLabel="Export key"
        cancelLabel="Not now"
        onConfirm={exportKey}
        onCancel={() => setExporting(false)}
      />
    </ScreenFrame>
  );
}

function AboutNumbers({ crypto: c }: { crypto: RealCrypto }) {
  const w = c.wallet;
  if (!w) return null;
  const matches = w.matchesBooks === null ? 'Not checked yet' : w.matchesBooks ? "Matches Osprey's books" : w.status === 'short' ? 'Less than the books' : 'Differs from the books';
  const diffs = Object.entries(w.diff).filter((e): e is [Coin, number | null] => e[1] !== undefined);
  return (
    <Details label="About these numbers" style={styles.gap8}>
      <Text style={text.fine}>
        {`Osprey reads your wallet every 5 minutes${w.reconciledAt ? `, last at ${formatWhen(w.reconciledAt)}` : ''}. ${matches}${diffs.length ? `: ${diffs.map(([coin, usd]) => `${coin} ${usd === null ? 'differs' : formatUsd(usd)}`).join(', ')}` : ''}.`}
      </Text>
      <Text style={[text.fine, styles.gap8]}>
        Coins you send in yourself have no purchase price here, so take-profit and trailing-stop rules leave them alone. You can still sell them by hand.
      </Text>
      <Link label="See your wallet on BaseScan" url={addressUrl(w.address)} />
    </Details>
  );
}

/** Your wallet for the pages below, or what to say while there is none to show. */
function useMyWallet() {
  const q = useRealCrypto();
  const wallet = useWallet();
  const c = q.data?.crypto;
  const missing = c ? (
    c.wallet ? null : <Notice tone="info" body="Turn crypto on once, so Osprey knows your wallet." style={styles.gap24} />
  ) : q.error ? (
    <ErrorBox error={q.error} onRetry={() => void q.refresh()} retrying={q.refreshing} />
  ) : (
    <Loading label="Loading your wallet" />
  );
  return { crypto: c, mine: wallet.status === 'in' ? wallet : null, missing };
}

/** Crypto > Deposit: send USDC in from another wallet or exchange, or pay by bank or card (Privy's own window,
 * lib/addMoney.ts guards it). */
export function CryptoDepositScreen() {
  const { crypto: c, mine: wallet, missing } = useMyWallet();
  const w = c?.wallet;
  const address = w?.address;
  const test = w?.depositTest ?? false;
  const toast = useToast();
  const [payment, keep] = usePayment(address, test);
  const [paying, setPaying] = useState(false);
  const [again, setAgain] = useState(false);
  const blocked = wallet && address ? addMoneyBlocked(wallet.address, address) : null;
  const waiting = !!payment && !payment.test && !!w && arrivedSince(payment, w.received).length < payment.count;
  async function start() {
    setAgain(false);
    if (!wallet || !w || blocked || payment === undefined) return;
    setPaying(true);
    const problem = await pay(() => wallet.addMoney(test), { before: waiting ? payment : null, received: w.received, test, keep });
    if (problem) toast.show(problem, 'error');
    setPaying(false);
  }
  async function copy() {
    if (!address) return;
    try {
      await Clipboard.setStringAsync(address);
      haptics.success();
      toast.show('Address copied.', 'success');
    } catch {
      toast.show("Couldn't copy here. Press and hold the address to copy it.", 'error');
    }
  }
  return (
    <ScreenFrame title="Deposit">
      {missing}
      {address ? (
        <Card padded style={styles.gap24}>
          <Text style={text.heading}>From another wallet or exchange</Text>
          <Text style={[text.body, styles.gap8]}>Send only USDC, and only on the Base network. Anything else could be lost.</Text>
          <Text selectable style={[styles.address, styles.gap8]}>
            {address}
          </Text>
          <Button label="Copy address" variant="primary" icon="copy" onPress={() => void copy()} style={styles.gap16} />
        </Card>
      ) : null}
      {w && wallet ? (
        <Card padded style={styles.gap16}>
          <Text style={text.heading}>From your bank or card</Text>
          <Text style={[text.body, styles.gap8]}>
            Pay in dollars and get USDC, the cash you buy coins with. The payment company checks who you are the first time, and shows its fee before you pay.
          </Text>
          <Text style={[text.body, styles.gap8]}>To get dollars back to your bank later, you need an account at an exchange such as Coinbase.</Text>
          {blocked ? <Notice tone="error" body={blocked} style={styles.gap8} /> : null}
          {test ? <Notice tone="warn" body="Test mode: no real money moves." style={styles.gap8} /> : null}
          {payment && !paying ? <PaymentNotice wallet={w} payment={payment} keep={keep} /> : null}
          <Button
            label={test ? 'Test a payment' : waiting ? 'Pay again' : 'Add money'}
            variant="secondary"
            loading={paying || payment === undefined}
            onPress={() => (waiting ? setAgain(true) : void start())}
            disabledReason={blocked}
            style={styles.gap16}
          />
        </Card>
      ) : null}
      <ConfirmSheet
        visible={again}
        title="Pay a second time?"
        body="Your last payment may still arrive. Check your bank or card first: this would be a new payment."
        confirmLabel="Pay again"
        cancelLabel="Not now"
        onConfirm={() => void start()}
        onCancel={() => setAgain(false)}
      />
    </ScreenFrame>
  );
}

/** The payment by bank or card being waited for: what is known of it, what has come in since, and where to check. */
function PaymentNotice({ wallet: w, payment, keep }: { wallet: RealWallet; payment: Payment; keep: (p: Payment | null) => void }) {
  const arrived = arrivedSince(payment, w.received);
  const { title, body } = paymentWords(payment, arrived);
  const done = arrived.length > 0 || payment.test;
  return (
    <View style={styles.gap16}>
      <Notice tone={payment.status === 'unsure' && !done ? 'warn' : 'info'} live title={title} body={body} />
      {done ? null : <Link label="See your wallet on BaseScan" url={addressUrl(w.address)} />}
      <View style={styles.actions}>
        <TextButton label={done ? 'Done' : 'Stop waiting'} onPress={() => keep(null)} />
        {arrived.length > 0 ? <TextButton label="Keep waiting" onPress={() => keep(keepWaiting(payment, w.received))} /> : null}
      </View>
    </View>
  );
}

/** Crypto > Withdraw: USDC out of the wallet, to Coinbase, say, which pays your bank; signed by your own login. */
export function CryptoWithdrawScreen() {
  const { crypto: c, mine: wallet, missing } = useMyWallet();
  return (
    <ScreenFrame title="Withdraw">
      {missing}
      {c?.wallet && wallet ? <CashOut wallet={wallet} crypto={c} /> : null}
    </ScreenFrame>
  );
}

const TO_YOUR_BANK = [
  'Sell what you want to cash out on Trade. That turns it into USDC.',
  'In the Coinbase app, tap Pay, pick USDC, then Receive. Choose the Base network and copy the address.',
  'Paste it here and send.',
  'In Coinbase, turn the USDC into dollars and cash out to your bank.',
];

function CashOut({ wallet, crypto: c }: { wallet: LoggedIn; crypto: RealCrypto }) {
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
    <>
      <Card padded style={styles.gap24}>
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
    </>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  gap24: { marginTop: 24 },
  address: { fontFamily: font.mono, fontSize: 13, lineHeight: 20, color: color.ink },
  chips: { flexDirection: 'row', gap: 8, marginTop: 8 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 24 },
  sent: { marginTop: 16, paddingTop: 16, borderTopWidth: 1, borderTopColor: color.line },
  sentHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  grow: { flex: 1 },
});
