import { StyleSheet, Text, View } from 'react-native';

import { color, text } from '../theme';
import type { Wallet } from '../wallet/types';
import { Icon } from './Icon';
import { SignInMark } from './SignInMark';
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
          <Text style={text.title}>Sign up or log in</Text>
          <Text style={[text.body, styles.gap8]}>
            New here? Your account is made the first time you continue. You start with $10,000 of paper money, to practise.
          </Text>
          {wallet.problem ? (
            <View style={[styles.row, styles.gap16]} accessibilityRole="alert">
              <Icon name="alert" color={color.loss} />
              <Text style={[text.body, styles.grow, styles.problem]}>{wallet.problem}</Text>
            </View>
          ) : null}
          <View style={styles.ways}>
            {wallet.ways.map((way) => (
              <Button
                key={way.id}
                label={`Continue with ${way.name}`}
                variant={way.id === 'email' ? 'primary' : 'secondary'}
                mark={way.id === 'email' ? undefined : <SignInMark way={way} />}
                onPress={() => wallet.signIn(way)}
              />
            ))}
          </View>
          <Text style={[text.fine, styles.gap16]}>
            This is your Osprey account, not Alpaca. You can connect Alpaca later, in the app. Privy runs our logins, so you may see its name.
          </Text>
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
  ways: { marginTop: 24, gap: 12 },
  problem: { color: color.loss },
  warming: { marginTop: 16 },
  row: { flexDirection: 'row', gap: 12 },
  grow: { flex: 1 },
});
