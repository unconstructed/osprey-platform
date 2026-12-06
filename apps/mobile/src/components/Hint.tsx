import { BlurView } from 'expo-blur';
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Modal, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View, type ViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { HINTS, type HintId, type HintText } from '../hints';
import { NATIVE_DRIVER, useReducedMotion } from '../hooks/motion';
import { placeTile, type Rect } from '../lib/place';
import { overlays } from '../nav/nav';
import { useHintsOn } from '../state/hints';
import { color, duration, ease, font, radius, text } from '../theme';
import { Icon } from './Icon';
import { Tap, webOnly } from './ui';

// The ⓘ hints. A tap opens a tile beside the button: Apple's Liquid Glass on iPhones that have it (iOS 26 and later,
// in a build that carries its native code), a frosted tile everywhere else. Account turns every hint off.

const WEB = Platform.OS === 'web';

/** Liquid Glass is drawn only when this phone and this build both have it; anything else falls back, never crashes. */
const LIQUID_GLASS = (() => {
  if (Platform.OS !== 'ios') return false;
  try {
    return isGlassEffectAPIAvailable() && isLiquidGlassAvailable();
  } catch {
    // This build lacks the glass's native code (an older Expo Go, say): the frosted tile instead.
    return false;
  }
})();

/** A small ⓘ that opens a hint about what's beside it. Nothing while hints are off. `dark` on the dark display. */
export function Hint({ id, dark = false }: { id: HintId; dark?: boolean }) {
  const on = useHintsOn();
  const button = useRef<ViewInstance>(null);
  const [anchor, setAnchor] = useState<Rect | null>(null);
  if (!on) return null;
  const hint = HINTS[id];
  return (
    <>
      <Tap
        ref={button}
        onPress={() => button.current?.measureInWindow((x, y, width, height) => setAnchor({ x, y, width, height }))}
        dark={dark}
        hoverOverlay={dark ? color.onDisplayWash : color.inkWash}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={`About ${hint.title}`}
        style={styles.button}
      >
        <Icon name="info" color={dark ? color.onDisplay2 : color.ink2} size={16} />
      </Tap>
      {anchor ? (
        <HintTile
          hint={hint}
          anchor={anchor}
          onClosed={() => {
            setAnchor(null);
            // The web's dialog hands focus back to nothing; a keyboard user carries on from the ⓘ.
            if (WEB) button.current?.focus?.();
          }}
        />
      ) : null}
    </>
  );
}

function HintTile({ hint, anchor, onClosed }: { hint: HintText; anchor: Rect; onClosed: () => void }) {
  const win = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const [height, setHeight] = useState(0);
  const [t] = useState(() => new Animated.Value(0));
  const closing = useRef(false);

  // While it's up, Escape closes the tile rather than going back a screen (nav.tsx).
  useEffect(() => {
    overlays.open++;
    return () => {
      overlays.open--;
    };
  }, []);

  // It fades in once measured, so it never shows in the wrong place first.
  const measured = height > 0;
  useEffect(() => {
    if (!measured) return;
    const a = Animated.timing(t, { toValue: 1, duration: reduced ? duration.reduced : duration.in, easing: ease.outExpo, useNativeDriver: NATIVE_DRIVER });
    a.start();
    return () => a.stop();
  }, [measured, reduced, t]);

  const close = () => {
    if (closing.current) return;
    closing.current = true;
    Animated.timing(t, { toValue: 0, duration: reduced ? duration.reduced : duration.out, easing: ease.inSnappy, useNativeDriver: NATIVE_DRIVER }).start(() =>
      onClosed(),
    );
  };

  const { left, top, width, under } = placeTile(anchor, height, win, insets);

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={close} {...webOnly({ 'aria-label': hint.title })}>
      {/* A tap anywhere else closes it; the close button is the accessible way out. */}
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={close}
        focusable={false}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        aria-hidden
      />
      <Animated.View
        {...(WEB ? {} : { accessibilityViewIsModal: true })}
        onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
        style={[
          styles.tile,
          !LIQUID_GLASS && styles.lifted,
          { left, top, width, opacity: measured ? t : 0 },
          !reduced && {
            transform: [
              { translateY: t.interpolate({ inputRange: [0, 1], outputRange: [under ? -6 : 6, 0] }) },
              { scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) },
            ],
          },
        ]}
      >
        <Glass>
          <View style={styles.head}>
            <Text style={[text.name, styles.title]} accessibilityRole="header">
              {hint.title}
            </Text>
            <Tap onPress={close} feedback="highlight" accessibilityRole="button" accessibilityLabel="Close" style={styles.close}>
              <Icon name="close" color={color.ink} size={20} />
            </Tap>
          </View>
          <Text style={styles.body}>{hint.body}</Text>
          <Text style={[text.fine, styles.off]}>Turn hints off in Account.</Text>
        </Glass>
      </Animated.View>
    </Modal>
  );
}

/** Paper, lightly: the glass keeps its edge and shine, and dark text stays easy to read over a busy page. */
const PAPER_TINT = 'rgba(246,245,241,0.5)';

/** The tile's surface: Liquid Glass, else a live blur (iPhone, web), else frosted paper (Android has no live blur). */
function Glass({ children }: { children: ReactNode }) {
  if (LIQUID_GLASS) {
    return (
      <GlassView glassEffectStyle="regular" colorScheme="light" tintColor={PAPER_TINT} style={styles.surface}>
        {children}
      </GlassView>
    );
  }
  if (Platform.OS === 'android') return <View style={[styles.surface, styles.clip, styles.paper]}>{children}</View>;
  return (
    <BlurView tint="systemMaterialLight" intensity={80} style={[styles.surface, styles.clip, styles.rim]}>
      <View style={styles.milk} />
      {children}
    </BlurView>
  );
}

const styles = StyleSheet.create({
  // 24 square in a 16-tall label row (it reaches 4 above and below), 44 to a finger with the slop.
  button: { width: 24, height: 24, marginVertical: -4, marginLeft: 4, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  tile: { position: 'absolute', borderRadius: radius.lg },
  lifted: { boxShadow: '0 12px 32px rgba(26,26,24,0.18)' },
  surface: { borderRadius: radius.lg, paddingHorizontal: 16, paddingBottom: 16 },
  clip: { overflow: 'hidden' },
  // A light rim, like the edge of a pane of glass.
  rim: { borderWidth: 1, borderColor: 'rgba(255,255,255,0.7)' },
  // Over the blur: frosted with it, and still about 85% solid where a blur can't be drawn (reduced transparency).
  milk: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(246,245,241,0.6)' },
  paper: { backgroundColor: 'rgba(246,245,241,0.97)', borderWidth: 1, borderColor: color.line },
  head: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1 },
  close: { width: 44, height: 44, marginRight: -12, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  body: { fontFamily: font.regular, fontSize: 15, lineHeight: 22, color: color.ink },
  off: { marginTop: 8 },
});
