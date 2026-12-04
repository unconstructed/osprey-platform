import type { AccountMode } from '@osprey/shared';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';

import { ScreenFrame } from '../components/ScreenFrame';
import { SetupCard } from '../components/SetupCard';
import { WalletPrompt } from '../components/WalletPrompt';
import { Button, Card, Led, Meta, Section } from '../components/ui';
import { BASE_SEPOLIA } from '../config';
import { useLayout } from '../hooks/layout';
import { useWalletBalances } from '../hooks/useWalletBalances';
import { formatQty } from '../lib/format';
import { color, font, text } from '../theme';
import { useWallet } from '../wallet/WalletProvider';

// Login, the user's own wallet on Base Sepolia, and its test money.

type Props = { mode: AccountMode; onModeChange: (mode: AccountMode) => void };

export function AccountScreen({ mode, onModeChange }: Props) {
  const wallet = useWallet();
  const address = wallet.status === 'in' ? wallet.address : null;
  const { balances, failed, refresh } = useWalletBalances(address);
  const { sectionGap, cardGap } = useLayout();
  const loggedIn = wallet.status === 'in';

  return (
    <ScreenFrame name="Account" mode={mode} onModeChange={onModeChange}>
      <Section n="01" title="Wallet" meta={<Meta led={<Led on={loggedIn} />}>{loggedIn ? 'Logged in' : 'Logged out'}</Meta>}>
        {/* Always first and always mounted, so a login that finishes here gets its "Wallet ready" (then it folds away). */}
        <WalletPrompt wallet={wallet} style={loggedIn ? { marginBottom: cardGap } : undefined} />
        {wallet.status === 'in' ? (
          <Card padded>
            {wallet.email ? <Text style={text.label}>{wallet.email}</Text> : null}
            <Text style={[text.name, styles.gap8]}>Your wallet address</Text>
            <Text selectable style={[styles.address, styles.gap4]}>
              {wallet.address}
            </Text>
            <Link label="See it on BaseScan" url={`${BASE_SEPOLIA.explorer}/address/${wallet.address}`} />
            <Text style={[text.fine, styles.gap8]}>Privy keeps the keys safe for you. Osprey never sees them.</Text>
            <Button label="Log out" variant="ghost" onPress={wallet.logout} style={styles.gap16} />
          </Card>
        ) : null}
      </Section>

      {wallet.status === 'in' ? (
        <Section n="02" title="Test money" meta={<Meta>Base Sepolia</Meta>}>
          <Card padded>
            <Row label="Test ETH" value={balances ? formatQty(balances.eth) : '—'} />
            <Row label="Test USDC" value={balances ? formatQty(balances.usdc) : '—'} />
            <Text style={[text.fine, styles.gap8]}>
              {failed ? 'Could not reach Base Sepolia. Showing the last balances read.' : 'Test coins have no value. Get some free:'}
            </Text>
            <Link label="Free test USDC (Circle)" url={BASE_SEPOLIA.usdcFaucet} />
            <Link label="Free test ETH (Coinbase)" url={BASE_SEPOLIA.ethFaucet} />
            <Button label="Refresh balances" variant="ghost" onPress={refresh} style={styles.gap16} />
          </Card>
        </Section>
      ) : null}

      <SetupCard variant="full" style={{ marginTop: sectionGap }} />
    </ScreenFrame>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={text.name}>{label}</Text>
      <Text style={text.number}>{value}</Text>
    </View>
  );
}

function Link({ label, url }: { label: string; url: string }) {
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
  row: { height: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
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
