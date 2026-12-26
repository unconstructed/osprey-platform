import { Linking, Pressable, StyleSheet, Text } from 'react-native';

import { ScreenFrame } from '../../components/ScreenFrame';
import { WalletPrompt } from '../../components/WalletPrompt';
import { Button, Card, Led, Meta, Section } from '../../components/ui';
import { color, font, text } from '../../theme';
import { useWallet } from '../../wallet/WalletProvider';

/** Your login: who you are to Osprey, and log out. */
export function WalletScreen() {
  const wallet = useWallet();
  return (
    <ScreenFrame title="Login" bothSides>
      <Section
        n="01"
        title="Login"
        meta={<Meta led={<Led on={wallet.status === 'in'} tint={color.ink} />}>{wallet.status === 'in' ? 'Logged in' : 'Logged out'}</Meta>}
      >
        {wallet.status === 'in' ? (
          <Card padded>
            {wallet.email ? <Text style={text.name}>{wallet.email}</Text> : null}
            <Text style={[text.body, styles.gap8]}>Osprey knows you by this login, on any browser.</Text>
            <Text style={[text.fine, styles.gap8]}>Privy runs the login and keeps your wallet&apos;s keys safe for you. Osprey never sees them.</Text>
            <Button label="Log out" variant="secondary" onPress={wallet.logout} style={styles.gap16} />
          </Card>
        ) : (
          <WalletPrompt wallet={wallet} />
        )}
      </Section>
    </ScreenFrame>
  );
}

/** A plain link that opens outside the app (BaseScan). */
export function Link({ label, url }: { label: string; url: string }) {
  return (
    <Pressable onPress={() => void Linking.openURL(url)} accessibilityRole="link" style={styles.link}>
      <Text style={styles.linkText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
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
