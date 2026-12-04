import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { useLayout } from '../hooks/layout';
import { halftonePath } from '../lib/halftone';
import { color, size } from '../theme';

// The printed paper behind every screen: faint column lines on the layout grid, a
// ruler down the left edge and, on request, a small sage halftone moon in the
// bottom-right corner. Ornament only: it never takes a touch and never sits under a
// label.

const MOON = 64;
const r1 = (n: number) => Math.round(n * 10) / 10;

export function PaperGrid({
  width,
  height,
  moon = false,
}: {
  /** The area to cover, usually the scroll content's measured size. */
  width: number;
  height: number;
  /**
   * The moon sits beside the footer, which wide screens keep to 560, and is left out
   * where there isn't room for it beside that, so it stays clear of every label. On
   * phones it is cut to the right-hand gutter.
   */
  moon?: boolean;
}) {
  const layout = useLayout();

  const art = useMemo(() => {
    if (width <= 0 || height <= 0) return null;
    // The content column: at most 1280 wide, centred, inside the gutters.
    const inner = Math.min(width, size.container);
    const left = (width - inner) / 2 + layout.gutter;
    const right = (width - inner) / 2 + inner - layout.gutter;
    // Phones keep the design's four print columns; wider screens follow the card grid.
    const phone = layout.kind === 'phone';
    const cols = phone ? 4 : layout.cols;
    const gap = phone ? 8 : layout.cardGap;
    const col = (right - left - (cols - 1) * gap) / cols;
    const xs = [left];
    for (let i = 1; i < cols; i++) xs.push(left + i * col + (i - 0.5) * gap);
    xs.push(right);

    let ruler = '';
    for (let y = 0; y <= height; y += 8) ruler += `M0 ${y}h${y % 64 === 0 ? 8 : y % 32 === 0 ? 5 : 3}`;

    let disc: { x: number; y: number; dots: string } | null = null;
    const x = phone ? width : right - MOON;
    // Wide screens: only where its ring clears the footer's text column by 16 (content 720 wide or more).
    const clear = phone || x - (MOON + 16) >= left + size.prose + 16;
    if (moon && clear) {
      const y = height - layout.bottomPad - 80;
      const dots = halftonePath(x, y, MOON, 6, 2.2, 0.75, { width, height }, phone ? (px) => px < right + 2 : undefined);
      disc = { x, y, dots };
    }
    return { grid: xs.map((x) => `M${r1(x)} 0V${r1(height)}`).join(''), ruler, disc };
  }, [width, height, moon, layout.gutter, layout.kind, layout.cols, layout.cardGap, layout.bottomPad]);

  if (!art) return null;
  const { disc } = art;
  return (
    <View style={styles.fill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      <Svg width={width} height={height}>
        {disc ? <Path d={disc.dots} fill={color.sage} /> : null}
        {disc && layout.kind !== 'phone' ? (
          <Circle cx={disc.x} cy={disc.y} r={MOON + 16} fill="none" stroke={color.ink} strokeOpacity={0.14} strokeWidth={0.75} />
        ) : null}
        <Path d={art.grid} stroke={color.ink} strokeOpacity={0.06} fill="none" />
        <Path d={art.ruler} stroke={color.ink} strokeOpacity={0.3} strokeWidth={1} fill="none" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, overflow: 'hidden', pointerEvents: 'none' },
});
