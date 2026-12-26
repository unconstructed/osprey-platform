import { StyleSheet, Text, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';

import { useSession, type Side } from '../state/session';
import { color, font, size, text } from '../theme';

// Decorative barcode: bar and gap widths, alternating.
const BARS = [2, 1, 1, 2, 3, 1, 1, 1, 2, 2, 1, 3, 1, 1, 2, 1, 1, 2, 3, 1, 2, 1, 1, 1, 3, 2, 1, 1, 2, 1, 1, 3, 1, 2, 1, 1, 2, 2, 1, 1];
const RECTS = (() => {
  const rects: { x: number; width: number }[] = [];
  let x = 0;
  BARS.forEach((w, i) => {
    if (x >= 112) return;
    if (i % 2 === 0) rects.push({ x, width: w });
    x += w + (i % 2 === 0 ? 0 : 1);
  });
  return rects;
})();

/** What the money on screen is, and where it stays. */
export const FOOTER_NOTE: Record<Side | 'coinbase' | 'both' | 'paper', string> = {
  crypto:
    "Real money: your Osprey wallet, which only you own. Osprey's key makes swaps within your caps; your coins stay in your wallet. Prices can fall as well as rise. Not FDIC insured.",
  coinbase: "Real money: your own Coinbase, where your cash and coins stay. Osprey trades there only while it's on, within your caps. Prices can fall as well as rise.",
  both: 'Real money: your coins stay in your own Osprey wallet or your own Coinbase, and your cash and shares in your own stock account. Osprey trades within your caps. Prices can fall as well as rise. Not FDIC insured.',
  paper: 'Paper money: practice trades at live prices. Nothing here is real money, and it never touches your real accounts.',
  stocks: 'Real money: your own stock account, where your cash and shares stay. Osprey trades it only while real money for stocks is on, within your caps. Prices can fall as well as rise.',
};

export function Footer({ screen, bothSides = false }: { screen: string; bothSides?: boolean }) {
  const { side, cryptoBook, realCrypto, paper } = useSession();
  return (
    <View style={styles.foot}>
      <Text style={text.fine}>{FOOTER_NOTE[paper ? 'paper' : bothSides && realCrypto ? 'both' : side === 'crypto' && cryptoBook === 'coinbase' ? 'coinbase' : side]}</Text>
      <View style={styles.tag} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden aria-hidden>
        <Svg width={112} height={24} viewBox="0 0 112 24">
          {RECTS.map((r) => (
            <Rect key={r.x} x={r.x} y={0} width={r.width} height={24} fill={color.ink2} />
          ))}
        </Svg>
        <Text style={styles.tagText}>OSP · {screen} · v0.5</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // The small print stays at a readable width.
  foot: { marginTop: 32, paddingBottom: 32, maxWidth: size.prose },
  tag: { marginTop: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  tagText: { fontFamily: font.mono, fontSize: 11, lineHeight: 16, letterSpacing: 0.88, textTransform: 'uppercase', color: color.ink2 },
});
