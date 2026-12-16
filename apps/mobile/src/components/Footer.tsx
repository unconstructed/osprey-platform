import { StyleSheet, Text, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';

import * as api from '../api/client';
import { useApi } from '../api/hooks';
import { realMoneyFor } from '../lib/realMoney';
import { useSession } from '../state/session';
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

/** What the money on screen is: Demo's pretend money kept by Osprey, or Live's own test wallet. */
export const FOOTER_NOTE = {
  demo: 'Demo: pretend money at live prices, kept by Osprey. No real money. Prices can fall as well as rise.',
  live: 'Live: your own test wallet on Base Sepolia; your crypto stays in it. Test money only, not FDIC insured.',
  real: "Real money: your own wallet on Base. Osprey's key makes swaps within your caps; your coins stay in your wallet. Prices can fall as well as rise. Not FDIC insured.",
} as const;

/** The same while real money for stocks is on (the owner only): crypto stays pretend or test money, stocks are real. */
export const FOOTER_NOTE_REAL = {
  demo: 'Demo crypto: pretend money at live prices, kept by Osprey. Stocks: real money is on, in your own Alpaca account. Prices can fall as well as rise.',
  live: 'Live: your own test wallet on Base Sepolia; test money only. Stocks: real money is on, in your own Alpaca account. Not FDIC insured.',
  real: 'Real money: crypto in your own wallet on Base, stocks in your own Alpaca account. Prices can fall as well as rise. Not FDIC insured.',
} as const;

export function Footer({ screen }: { screen: string }) {
  const { mode } = useSession();
  // Fetched when a screen opens, not polled: { available: false } for everyone but the owner.
  const realOn = realMoneyFor(useApi('realMoney', api.getRealMoney).data)?.on === true;
  return (
    <View style={styles.foot}>
      <Text style={text.fine}>{(realOn ? FOOTER_NOTE_REAL : FOOTER_NOTE)[mode]}</Text>
      <View style={styles.tag} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden aria-hidden>
        <Svg width={112} height={24} viewBox="0 0 112 24">
          {RECTS.map((r) => (
            <Rect key={r.x} x={r.x} y={0} width={r.width} height={24} fill={color.ink2} />
          ))}
        </Svg>
        <Text style={styles.tagText}>OSP · {screen} · v0.4</Text>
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
