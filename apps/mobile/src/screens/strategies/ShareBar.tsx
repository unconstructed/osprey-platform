import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { color, shadow } from '../../theme';

const PART_TINTS = [color.accent, color.sage, color.mustard, color.ink2, color.graphite, color.chartDim];

/** The tint of a mix's nth part. */
export const partTint = (i: number): string => PART_TINTS[i % PART_TINTS.length];

/** Money as one bar: a tinted part per share (0 to 1), the sunk rest is cash. `dark`: on the dark "What it does" card. */
export function ShareBar({ shares, tint = partTint, dark = false, style }: { shares: readonly number[]; tint?: (i: number) => string; dark?: boolean; style?: StyleProp<ViewStyle> }) {
  const cash = 1 - shares.reduce((sum, s) => sum + s, 0);
  return (
    <View style={[styles.bar, dark && styles.barDark, style]}>
      {shares.map((share, i) => (
        <View key={i} style={[styles.part, dark && styles.partDark, { flexGrow: share, backgroundColor: tint(i) }]} />
      ))}
      {cash > 0.0005 ? <View style={{ flexGrow: cash }} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { height: 12, borderRadius: 6, flexDirection: 'row', overflow: 'hidden', backgroundColor: color.sunk, boxShadow: shadow.inset },
  part: { flexBasis: 0, borderRightWidth: 1, borderRightColor: color.surface },
  barDark: { backgroundColor: color.onDisplayWash, boxShadow: undefined },
  partDark: { borderRightColor: color.display },
});
