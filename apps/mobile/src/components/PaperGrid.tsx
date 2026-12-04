import { useMemo, useState } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { useLayout } from '../hooks/layout';
import { halftonePath } from '../lib/halftone';
import { color, size } from '../theme';

// The printed paper behind every screen: faint column lines on the layout grid, a
// ruler down the left edge and, on request, a small sage halftone moon beside the
// footer. Ornament only: it never takes a touch and never sits under a label.
//
// The grid and ruler are one drawing the size of the screen, fixed behind the scroll
// view, with the ruler sliding as the page scrolls, so it reads as printed on the
// page. Never one drawing as tall as the content: Android draws each into a single
// bitmap, and a long Activity would pass the size it can draw.

const MOON = 64;
/** The ruler repeats every 64 (a long tick, then shorter ones every 8). */
const RULER_REPEAT = 64;
const r1 = (n: number) => Math.round(n * 10) / 10;

/** The content column's edges: at most 1280 wide, centred, inside the gutters. */
function columnEdges(width: number, gutter: number) {
  const inner = Math.min(width, size.container);
  return { left: (width - inner) / 2 + gutter, right: (width - inner) / 2 + inner - gutter };
}

/**
 * The grid and ruler. Put it before the screen's scroll view, inside the same parent:
 * it fills that parent. `width` is the scroll content's measured width (a desktop
 * scroll bar can make it narrower than the screen); `scrollY` the scroll position.
 */
export function PaperGrid({ width, scrollY }: { width: number; scrollY: Animated.Value }) {
  const layout = useLayout();
  const [height, setHeight] = useState(0);

  const art = useMemo(() => {
    if (width <= 0 || height <= 0) return null;
    const { left, right } = columnEdges(width, layout.gutter);
    // Phones keep the design's four print columns; wider screens follow the card grid.
    const phone = layout.kind === 'phone';
    const cols = phone ? 4 : layout.cols;
    const gap = phone ? 8 : layout.cardGap;
    const col = (right - left - (cols - 1) * gap) / cols;
    const xs = [left];
    for (let i = 1; i < cols; i++) xs.push(left + i * col + (i - 0.5) * gap);
    xs.push(right);

    // One repeat taller than the screen, so it still reaches the bottom while slid up.
    const tall = height + RULER_REPEAT;
    let ruler = '';
    for (let y = 0; y <= tall; y += 8) ruler += `M0 ${y}h${y % 64 === 0 ? 8 : y % 32 === 0 ? 5 : 3}`;
    return { tall, grid: xs.map((x) => `M${r1(x)} 0V${tall}`).join(''), ruler };
  }, [width, height, layout.gutter, layout.kind, layout.cols, layout.cardGap]);

  // Slides up with the page, then jumps back one repeat: the same marks, so it never shows.
  const slide = useMemo(() => Animated.multiply(Animated.modulo(scrollY, RULER_REPEAT), -1), [scrollY]);

  return (
    <View
      style={styles.fill}
      onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
    >
      {art ? (
        <Animated.View style={{ transform: [{ translateY: slide }] }}>
          <Svg width={width} height={art.tall}>
            <Path d={art.grid} stroke={color.ink} strokeOpacity={0.06} fill="none" />
            <Path d={art.ruler} stroke={color.ink} strokeOpacity={0.3} strokeWidth={1} fill="none" />
          </Svg>
        </Animated.View>
      ) : null}
    </View>
  );
}

/**
 * The moon, beside the footer: put it inside the scroll content, which it measures by
 * `width` and `height`. Wide screens keep the footer to 560, so it shows only where there
 * is room for it beside that, clear of every label. On phones it is cut to the
 * right-hand gutter. A small drawing of its own, never one as tall as the content.
 */
export function PaperMoon({ width, height }: { width: number; height: number }) {
  const layout = useLayout();

  const art = useMemo(() => {
    if (width <= 0 || height <= 0) return null;
    const { left, right } = columnEdges(width, layout.gutter);
    const phone = layout.kind === 'phone';
    const x = phone ? width : right - MOON;
    // Wide screens: only where its ring clears the footer's text column by 16 (content 720 wide or more).
    if (!phone && x - (MOON + 16) < left + size.prose + 16) return null;
    const y = height - layout.bottomPad - 80;
    // The drawing's own box: the ring (MOON + 16) and its stroke, around the centre.
    const reach = MOON + 17;
    const ox = x - reach;
    const oy = y - reach;
    const box = { width: Math.max(0, width - ox), height: Math.max(0, height - oy) };
    const dots = halftonePath(reach, reach, MOON, 6, 2.2, 0.75, box, phone ? (px) => px + ox < right + 2 : undefined);
    return { ox, oy, side: 2 * reach, reach, dots, ring: !phone };
  }, [width, height, layout.gutter, layout.kind, layout.bottomPad]);

  if (!art) return null;
  return (
    <View style={styles.fill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      <Svg width={art.side} height={art.side} style={[styles.moon, { left: art.ox, top: art.oy }]}>
        <Path d={art.dots} fill={color.sage} />
        {art.ring ? (
          <Circle cx={art.reach} cy={art.reach} r={MOON + 16} fill="none" stroke={color.ink} strokeOpacity={0.14} strokeWidth={0.75} />
        ) : null}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, overflow: 'hidden', pointerEvents: 'none' },
  moon: { position: 'absolute' },
});
