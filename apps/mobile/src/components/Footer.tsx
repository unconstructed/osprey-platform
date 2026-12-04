import { StyleSheet, Text, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';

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

/** The small print at the foot of every screen, kept to a readable width. */
export function Footer({ screen }: { screen: string }) {
  return (
    <View style={styles.foot}>
      <Text style={text.fine}>Your crypto stays in your own wallet. Not FDIC insured. Prices can fall as well as rise.</Text>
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
  foot: { marginTop: 32, paddingBottom: 32, maxWidth: size.prose },
  tag: { marginTop: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  tagText: { fontFamily: font.mono, fontSize: 11, lineHeight: 16, letterSpacing: 0.88, textTransform: 'uppercase', color: color.ink2 },
});
