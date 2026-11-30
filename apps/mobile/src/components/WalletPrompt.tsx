import { StyleSheet, Text } from 'react-native';

import { text } from '../theme';
import type { Wallet } from '../wallet/types';
import { Button, Card } from './ui';

/** What to show in place of the wallet until the user is logged in and it exists. */
export function WalletPrompt({ wallet }: { wallet: Wallet }) {
  if (wallet.status === 'in') return null;
  return (
    <Card padded>
      {wallet.status === 'out' ? (
        <>
          <Text style={text.heading}>Log in to see your wallet</Text>
          <Text style={[text.body, styles.gap8]}>
            Log in with your email. A wallet is made for you on Base Sepolia, a test network: test money only.
          </Text>
          <Button label="Log in with email" variant="primary" onPress={wallet.login} style={styles.gap16} />
        </>
      ) : wallet.status === 'creating' ? (
        <>
          <Text style={text.heading}>Making your wallet</Text>
          <Text style={[text.body, styles.gap8]}>This takes a few seconds.</Text>
          <Button label="Log out" variant="ghost" onPress={wallet.logout} style={styles.gap16} />
        </>
      ) : wallet.status === 'loading' ? (
        <>
          <Text style={text.heading}>Checking your login</Text>
          <Text style={[text.body, styles.gap8]}>This takes a few seconds.</Text>
        </>
      ) : (
        <>
          <Text style={text.heading}>{"Login isn't available"}</Text>
          <Text style={[text.body, styles.gap8]}>{wallet.reason}</Text>
        </>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
});
