import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { SuccessMark } from '../../components/Celebrate';
import { ScreenFrame } from '../../components/ScreenFrame';
import { Notice } from '../../components/StateView';
import { WalletPrompt } from '../../components/WalletPrompt';
import { Button, Card, ConfirmSheet, Led, Meta, Row, Section, Skeleton, TextField } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { BASE_SEPOLIA } from '../../config';
import { useWalletBalances } from '../../hooks/useWalletBalances';
import { checkUsdcSend, sendErrorMessage, shortAddress, type Hex } from '../../lib/chain';
import { formatQty } from '../../lib/format';
import { haptics } from '../../lib/haptics';
import { useSession } from '../../state/session';
import { color, font, text } from '../../theme';
import type { Wallet } from '../../wallet/types';
import { useWallet } from '../../wallet/WalletProvider';

// Login and your own wallet on Base Sepolia, a test network (web): address, test balances, faucets, send test USDC.
// In Live mode on the web this is the whole app. Test coins only: nothing here can touch mainnet.

type LoggedIn = Extract<Wallet, { status: 'in' }>;

export function WalletScreen() {
  const wallet = useWallet();
  const { loggedIn } = useSession();
  const address = wallet.status === 'in' ? wallet.address : null;
  const balances = useWalletBalances(address);
  // Not read yet: skeletons where the figures go.
  const reading = !balances.balances && !balances.failed;

  return (
    <ScreenFrame title="Wallet">
      <Section
        n="01"
        title="Login"
        meta={<Meta led={<Led on={wallet.status === 'in'} tint={color.ink} />}>{wallet.status === 'in' ? 'Logged in' : 'Logged out'}</Meta>}
      >
        {wallet.status === 'in' ? (
          <Card padded>
            {wallet.email ? <Text style={text.name}>{wallet.email}</Text> : null}
            <Text style={[text.body, styles.gap8]}>
              {loggedIn
                ? 'Osprey knows you by this login, so Demo shows the pretend account of this login on any browser.'
                : 'Logged in. Osprey is still connecting your login to your pretend account.'}
            </Text>
            <Text style={[text.fine, styles.gap8]}>Privy keeps your wallet&apos;s keys safe for you. Osprey never sees them.</Text>
            <Button label="Log out" variant="secondary" onPress={wallet.logout} style={styles.gap16} />
          </Card>
        ) : wallet.status === 'unavailable' && Platform.OS !== 'web' ? (
          <Card padded>
            <Text style={text.heading}>Login comes with the phone build</Text>
            <Text style={[text.body, styles.gap8]}>{wallet.reason}</Text>
          </Card>
        ) : (
          <WalletPrompt wallet={wallet} />
        )}
      </Section>

      {wallet.status === 'in' ? (
        <>
          <AddressSection address={wallet.address} />
          <Section n="03" title="Test money" meta={<Meta>Base Sepolia</Meta>}>
            <Card>
              <Row
                first
                label="Test ETH"
                detail="Pays the network fee when you send"
                value={balances.balances ? formatQty(balances.balances.eth) : balances.failed ? '—' : undefined}
                right={reading ? <Skeleton width={72} height={16} /> : undefined}
              />
              <Row
                label="Test USDC"
                value={balances.balances ? formatQty(balances.balances.usdc) : balances.failed ? '—' : undefined}
                right={reading ? <Skeleton width={72} height={16} /> : undefined}
              />
              <View style={styles.inset}>
                {balances.failed ? (
                  <Notice
                    tone="error"
                    body={
                      balances.balances
                        ? "Base Sepolia isn't answering. Showing the last balances read."
                        : "Base Sepolia isn't answering, so your balances aren't known yet."
                    }
                    action={{ label: 'Try again', onPress: balances.refresh }}
                    style={styles.gap8}
                  />
                ) : null}
                <Text style={[text.fine, balances.failed && styles.gap16]}>Test coins have no value. Get some free:</Text>
                <Link label="Free test USDC (Circle)" url={BASE_SEPOLIA.usdcFaucet} />
                <Link label="Free test ETH (Coinbase)" url={BASE_SEPOLIA.ethFaucet} />
                {balances.failed ? null : (
                  <Button label="Refresh balances" variant="ghost" icon="refresh" onPress={balances.refresh} style={styles.gap8} />
                )}
              </View>
            </Card>
          </Section>
          <SendSection
            wallet={wallet}
            usdc={balances.balances?.usdc ?? null}
            eth={balances.balances?.eth ?? null}
            onSent={balances.refresh}
          />
        </>
      ) : null}
    </ScreenFrame>
  );
}

function AddressSection({ address }: { address: string }) {
  const toast = useToast();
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
    <Section n="02" title="Your address" meta={<Meta>Receive</Meta>}>
      <Card padded>
        <Text selectable style={styles.address}>
          {address}
        </Text>
        <Text style={[text.fine, styles.gap8]}>
          To receive test coins, send them to this address on Base Sepolia. It&apos;s a test network: never send real money here.
        </Text>
        <Button label="Copy address" variant="secondary" icon="copy" onPress={() => void copy()} style={styles.gap16} />
        <Link label="See it on BaseScan" url={`${BASE_SEPOLIA.explorer}/address/${address}`} />
      </Card>
    </Section>
  );
}

function SendSection({ wallet, usdc, eth, onSent }: { wallet: LoggedIn; usdc: number | null; eth: number | null; onSent: () => void }) {
  const toast = useToast();
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<{ hash: Hex; amount: string; to: string } | null>(null);
  const check = checkUsdcSend({ to, amount, from: wallet.address, balance: usdc });

  const reason =
    usdc === null
      ? 'Reading your test USDC first.'
      : usdc <= 0
        ? 'You have no test USDC yet. Get some free from the faucet above.'
        : eth !== null && eth <= 0
          ? 'You need a little test ETH for the network fee. Get some free from the faucet above.'
          : !check.to || !check.units
            ? 'Enter an address and an amount first.'
            : null;

  async function send() {
    if (!check.to || !check.units) return;
    setSending(true);
    try {
      const hash = await wallet.sendUsdc(check.to, check.units);
      setSent({ hash, amount: amount.trim(), to: check.to });
      setTo('');
      setAmount('');
      onSent();
    } catch (e) {
      toast.show(sendErrorMessage(e), 'error');
    } finally {
      setSending(false);
      setConfirming(false);
    }
  }

  return (
    <Section n="04" title="Send test USDC" meta={<Meta>Test network</Meta>}>
      <Card padded>
        <TextField label="To address" value={to} onChange={setTo} placeholder="0x…" maxLength={42} autoComplete="off" error={check.toError} />
        <View style={styles.gap16}>
          <TextField
            label="Amount (test USDC)"
            value={amount}
            onChange={setAmount}
            placeholder="0.00"
            keyboardType="decimal-pad"
            error={check.amountError}
          />
          {!check.amountError && usdc !== null ? (
            <Text style={[text.fine, styles.gap4]}>{`You have ${formatQty(usdc)} test USDC.`}</Text>
          ) : null}
        </View>
        <Text style={[text.fine, styles.gap8]}>Base Sepolia only. Privy asks you to approve the send. A send can&apos;t be undone.</Text>
        <Button label="Review send" variant="primary" onPress={() => setConfirming(true)} disabledReason={reason} style={styles.gap16} />
        {sent ? (
          <View style={styles.sent}>
            <View key={sent.hash} style={styles.sentHead} accessibilityLiveRegion="polite" aria-live="polite">
              <SuccessMark size={32} />
              <Text style={[text.name, styles.grow]}>{`Sent ${sent.amount} test USDC to ${shortAddress(sent.to)}`}</Text>
            </View>
            <Text style={[text.fine, styles.gap4]}>Balances update once the network confirms it.</Text>
            <Link label="See the send on BaseScan" url={`${BASE_SEPOLIA.explorer}/tx/${sent.hash}`} />
          </View>
        ) : null}
      </Card>
      <ConfirmSheet
        visible={confirming}
        title={`Send ${amount.trim()} test USDC?`}
        body={`To ${check.to ? shortAddress(check.to) : ''} on Base Sepolia, a test network. Test coins have no value. A send can't be undone. Privy asks you to approve it next.`}
        confirmLabel="Send test USDC"
        cancelLabel="Don't send"
        busy={sending}
        onConfirm={() => void send()}
        onCancel={() => setConfirming(false)}
      />
    </Section>
  );
}

/** A plain link that opens outside the app (BaseScan, a faucet). */
export function Link({ label, url }: { label: string; url: string }) {
  return (
    <Pressable onPress={() => void Linking.openURL(url)} accessibilityRole="link" style={styles.link}>
      <Text style={styles.linkText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  address: { fontFamily: font.mono, fontSize: 13, lineHeight: 20, color: color.ink },
  inset: { padding: 16, borderTopWidth: 1, borderTopColor: color.line },
  sent: { marginTop: 16, paddingTop: 16, borderTopWidth: 1, borderTopColor: color.line },
  sentHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  grow: { flex: 1 },
  link: { height: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  linkText: {
    fontFamily: font.monoMedium,
    fontSize: 10,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    textDecorationLine: 'underline',
    color: color.ink,
  },
});
