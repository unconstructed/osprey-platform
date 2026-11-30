import { StyleSheet, Text, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';

import { useSession } from '../state/session';
import { color, font } from '../theme';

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
} as const;

export function Footer({ screen }: { screen: string }) {
  const { mode } = useSession();
  return (
    <View style={styles.foot}>
      <Text style={styles.note}>{FOOTER_NOTE[mode]}</Text>
      <View style={styles.tag} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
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
  foot: { marginTop: 32, paddingBottom: 32 },
  note: { fontFamily: font.mono, fontSize: 10, lineHeight: 16, letterSpacing: 0.2, color: color.ink2 },
  tag: { marginTop: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  tagText: { fontFamily: font.mono, fontSize: 10, lineHeight: 16, letterSpacing: 0.8, textTransform: 'uppercase', color: color.ink2 },
});
