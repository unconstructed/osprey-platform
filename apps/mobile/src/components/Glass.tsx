import { BlurView } from 'expo-blur';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Animated, Platform, StyleSheet, View, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { useLayout } from '../hooks/layout';
import { color, size, z } from '../theme';

// Frosted glass bars and the soft "focus" bands just inside them: content scrolling
// under a bar is blurred and pale, and goes gradually soft as it nears the bar, so the
// middle of the screen is the part in focus.
//
// iOS: expo-blur's BlurView. Web: the browser's backdrop-filter (expo-blur's web view
// adds its own white tint, which isn't in the palette, so we set the filter ourselves).
// Android: expo-blur only blurs there with a blur target wrapped round the content, so
// Android gets a stronger tint and the pale gradient, no blur.

const IOS = Platform.OS === 'ios';
const WEB = Platform.OS === 'web';
const BLURS = IOS || WEB;

/** Content this far under the top bar before its band shows; the band is clear at rest. */
const BAND_AFTER = 8;
/** ...and fully there by this far. */
const BAND_FULL = 56;

/** A bar's frosted background: blur and the surface tint (stronger where there's no blur). */
export function GlassFill() {
  return (
    <View style={styles.fill}>
      {IOS ? <BlurView intensity={40} tint="light" style={StyleSheet.absoluteFill} /> : null}
      <View style={[StyleSheet.absoluteFill, { backgroundColor: BLURS ? color.glass : color.tabBar }, WEB && webGlass]} />
    </View>
  );
}

const webGlass = { backdropFilter: 'blur(16px) saturate(1.4)' } as ViewStyle;

/**
 * The soft band just inside a bar. `offset` is how far the bar's inner edge is from that
 * edge of the screen. A paper gradient pales the content toward the bar; where there is
 * blur, a blur that rises toward the bar softens it too.
 */
export function FocusBand({
  edge,
  offset,
  opacity = 1,
  blur = true,
}: {
  edge: 'top' | 'bottom';
  offset: number;
  /** The pale gradient's opacity (the top band fades in as the page scrolls). */
  opacity?: number | Animated.AnimatedInterpolation<number>;
  /** Show the blur (on iOS a blur view can't fade, so it comes and goes). */
  blur?: boolean;
}) {
  const id = `focus${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const top = edge === 'top';
  const h = top ? size.focusTop : size.focusBottom;
  const place: ViewStyle = top ? { top: offset, height: h } : { bottom: offset, height: h };
  // From the bar's edge (0) to the band's far edge (1): pale, then fading out on an ease.
  const at = (f: number) => (top ? f : 1 - f);
  const stops: [number, number][] = [
    [0, BLURS ? 0.42 : 0.6],
    [0.35, BLURS ? 0.18 : 0.28],
    [0.7, 0.05],
    [1, 0],
  ];
  return (
    <View style={[styles.band, place]}>
      {blur && BLURS ? <BandBlur top={top} /> : null}
      <Animated.View style={[StyleSheet.absoluteFill, { opacity }]}>
        <Svg width="100%" height={h}>
          <Defs>
            <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              {(top ? stops : [...stops].reverse()).map(([f, a]) => (
                <Stop key={f} offset={at(f)} stopColor={color.paper} stopOpacity={a} />
              ))}
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height={h} fill={`url(#${id})`} />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** The band's blur, strongest at the bar. */
function BandBlur({ top }: { top: boolean }) {
  if (WEB) {
    // One blur, faded out toward the middle of the screen with a mask.
    const mask = `linear-gradient(to ${top ? 'bottom' : 'top'}, #000 0%, rgba(0,0,0,0.55) 40%, transparent 100%)`;
    return <View style={[StyleSheet.absoluteFill, { backdropFilter: 'blur(3px)', maskImage: mask, WebkitMaskImage: mask } as ViewStyle]} />;
  }
  // iOS: three thin blurs stacked from the bar, so the blur adds up toward it.
  return (
    <>
      {[1, 2 / 3, 1 / 3].map((f) => (
        <BlurView key={f} intensity={7} tint="light" style={[styles.layer, top ? { top: 0 } : { bottom: 0 }, { height: `${f * 100}%` }]} />
      ))}
    </>
  );
}

/** True once `y` is past `at`. Re-renders only when that flips. */
function usePast(y: Animated.Value, at: number): boolean {
  const [past, setPast] = useState(false);
  useEffect(() => {
    const id = y.addListener(({ value }) => setPast(value > at));
    return () => y.removeListener(id);
  }, [y, at]);
  return past;
}

/** Height of the glass top bar, status bar included. Content starts at its bar's bottom edge. */
export function useGlassTop(): number {
  return useSafeAreaInsets().top + size.glassTop;
}

/**
 * The glass top bar, fixed over a scrolling screen, with its focus band under it. The
 * band appears as the page scrolls, so the first content is sharp at rest.
 */
export function GlassTop({ children, scrollY }: { children: ReactNode; scrollY: Animated.Value }) {
  const insets = useSafeAreaInsets();
  const { gutter } = useLayout();
  const height = insets.top + size.glassTop;
  const scrolled = usePast(scrollY, BAND_AFTER);
  const fade = scrollY.interpolate({ inputRange: [BAND_AFTER, BAND_FULL], outputRange: [0, 1], extrapolate: 'clamp' });
  return (
    <>
      <FocusBand edge="top" offset={height} opacity={fade} blur={scrolled} />
      <View style={[styles.top, { height, paddingTop: insets.top + 8, paddingHorizontal: gutter }]}>
        <GlassFill />
        {children}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, pointerEvents: 'none' },
  band: { position: 'absolute', left: 0, right: 0, zIndex: z.nav, pointerEvents: 'none', overflow: 'hidden' },
  layer: { position: 'absolute', left: 0, right: 0 },
  top: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: z.nav,
    borderBottomWidth: 1,
    borderBottomColor: color.line,
  },
});
