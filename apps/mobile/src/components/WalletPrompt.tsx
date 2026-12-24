import { StyleSheet, Text, View } from 'react-native';

import { color, text } from '../theme';
import type { Wallet } from '../wallet/types';
import { Icon } from './Icon';
import { Button, Card, Skeleton, TextButton } from './ui';

/** A wait of a few seconds: three pulsing bars, like the balance readout warming up. */
function Warming() {
  return (
    <View style={styles.warming}>
      <Skeleton width="100%" height={8} />
      <Skeleton width="70%" height={8} style={styles.gap8} />
    </View>
  );
}

/** What to show in place of the wallet until the user is logged in and it exists. */
export function WalletPrompt({ wallet }: { wallet: Wallet }) {
  if (wallet.status === 'in') return null;
  return (
    <Card padded>
      {wallet.status === 'out' ? (
        <>
          <Text style={text.heading}>Log in to Osprey</Text>
          <Text style={[text.body, styles.gap8]}>
            Log in with your email. Osprey trades real money in your own accounts, and only after you connect them and turn it on. You also get a paper account to practise in.
          </Text>
          <Button label="Log in with email" variant="primary" onPress={wallet.login} style={styles.gap16} />
        </>
      ) : wallet.status === 'creating' ? (
        <>
          <Text style={text.heading}>Making your wallet</Text>
          <Text style={[text.body, styles.gap8]}>This takes a few seconds.</Text>
          <Warming />
          <TextButton label="Log out" onPress={wallet.logout} style={styles.gap8} />
        </>
      ) : wallet.status === 'loading' ? (
        <>
          <Text style={text.heading}>Checking your login</Text>
          <Text style={[text.body, styles.gap8]}>This takes a few seconds.</Text>
          <Warming />
        </>
      ) : (
        <View style={styles.row}>
          <Icon name="alert" color={color.ink2} />
          <View style={styles.grow}>
            <Text style={text.heading}>{"Login isn't available"}</Text>
            <Text style={[text.body, styles.gap8]}>{wallet.reason}</Text>
          </View>
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  warming: { marginTop: 16 },
  row: { flexDirection: 'row', gap: 12 },
  grow: { flex: 1 },
});
