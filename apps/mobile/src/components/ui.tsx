import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import {
  ActivityIndicator,
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type DimensionValue,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type MouseEvent,
  type PressableProps,
  type StyleProp,
  type TextStyle,
  type ViewInstance,
  type ViewStyle,
} from 'react-native';
import Svg, { Line } from 'react-native-svg';

import { useLayout } from '../hooks/layout';
import { NATIVE_DRIVER, useAppear, useLoop, usePressScale, useReducedMotion, useTweenedNumber } from '../hooks/motion';
import { formatSignedPct, formatSignedUsd, readsAsLoss } from '../lib/format';
import { haptics } from '../lib/haptics';
import { card, color, duration, ease, focusRing, font, glow, radius, shadow, text } from '../theme';
import { Icon, type IconName } from './Icon';

/** Height of a section's label row plus the gap below it. */
export const SECTION_HEAD = 24;

const WEB = Platform.OS === 'web';

/**
 * Attributes React Native's types don't list but react-native-web turns into HTML
 * (aria-pressed, aria-invalid, dataSet for data-*). Empty on phones.
 */
export function webOnly(attrs: Record<string, unknown>): object {
  return WEB ? attrs : {};
}

// The keyboard focus ring, once, on the web only. The browser's own :focus-visible
// rules mean a mouse click or a tap never shows it; Tab does. Field's inputs draw
// their own focus border, so only they skip the browser's outline; every other
// input (and any login form) keeps it. data-ring "dark" lightens it; "inset" draws it
// just inside the edge, for rows that fill a clipped card.
if (WEB && typeof document !== 'undefined' && !document.getElementById('osprey-focus-ring')) {
  const el = document.createElement('style');
  el.id = 'osprey-focus-ring';
  el.textContent =
    `[tabindex]:focus-visible{outline:${focusRing.width}px solid ${focusRing.color};outline-offset:${focusRing.offset}px}` +
    `[data-ring~=dark]:focus-visible{outline-color:${focusRing.onDark}}` +
    `[data-ring~=inset]:focus-visible{outline-offset:-${focusRing.width}px}` +
    '[data-field]:focus-visible{outline:none}';
  document.head.appendChild(el);
}

/** Vellum card. Ornament may show through it, but never sits under a label. */
export function Card({
  children,
  padded = false,
  style,
}: {
  children: ReactNode;
  padded?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { cardPad } = useLayout();
  return <View style={[card.base, padded && { padding: cardPad }, style]}>{children}</View>;
}

/** A numbered label: "01 — BALANCE". */
export function Label({ n, title, dark = false }: { n: string; title: string; dark?: boolean }) {
  return (
    <View style={styles.label}>
      <Text style={[text.label, text.labelStrong, dark && { color: color.onDisplay }]}>{n}</Text>
      <View style={[styles.labelRule, { backgroundColor: dark ? color.onDisplay2 : color.ink2 }]} />
      <Text style={[text.label, dark && { color: color.onDisplay2 }]}>{title}</Text>
    </View>
  );
}

/** Small status text on the right of a label row, with an optional light. */
export function Meta({ children, led, dark = false }: { children: ReactNode; led?: ReactNode; dark?: boolean }) {
  return (
    <View style={styles.meta}>
      {led}
      <Text style={[text.label, dark && { color: color.onDisplay2 }]}>{children}</Text>
    </View>
  );
}

/** Status light. Lit means live; an empty ring means off. A new `pulseKey` makes it glow once. */
export function Led({
  on,
  size = 6,
  tint = color.accent,
  blink = false,
  still = false,
  pulseKey,
}: {
  on: boolean;
  size?: number;
  tint?: string;
  blink?: boolean;
  still?: boolean;
  pulseKey?: string | number;
}) {
  const reduced = useReducedMotion();
  const animate = on && blink && !still;
  const t = useLoop(1400, animate);
  const opacity = animate ? t.interpolate({ inputRange: [0, 0.5, 0.5001, 1], outputRange: [1, 1, 0.2, 0.2] }) : 1;
  const [pulse] = useState(() => new Animated.Value(1));
  const lastKey = useRef(pulseKey);
  useEffect(() => {
    if (Object.is(lastKey.current, pulseKey)) return;
    lastKey.current = pulseKey;
    if (reduced || still) return;
    const a = Animated.sequence([
      Animated.timing(pulse, { toValue: 1.8, duration: 200, easing: ease.outExpo, useNativeDriver: NATIVE_DRIVER }),
      Animated.timing(pulse, { toValue: 1, duration: 400, easing: ease.inOut, useNativeDriver: NATIVE_DRIVER }),
    ]);
    a.start();
    return () => {
      a.stop();
      pulse.setValue(1);
    };
  }, [pulseKey, reduced, still, pulse]);
  return (
    <Animated.View
      style={[
        { width: size, height: size, borderRadius: size / 2, opacity },
        pulseKey !== undefined && { transform: [{ scale: pulse }] },
        on ? { backgroundColor: tint, boxShadow: glow(tint) } : { borderWidth: 1.5, borderColor: color.ink2 },
      ]}
    />
  );
}

/** A section: numbered label, dotted leader, status, then its content. `flush` drops the space above. */
export function Section({
  n,
  title,
  meta,
  children,
  onLayout,
  flush = false,
  style,
}: {
  n: string;
  title: string;
  meta?: ReactNode;
  children: ReactNode;
  onLayout?: (e: LayoutChangeEvent) => void;
  flush?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { sectionGap } = useLayout();
  return (
    <View style={[{ marginTop: flush ? 0 : sectionGap }, style]} onLayout={onLayout}>
      <View style={styles.sectionHead} accessibilityRole="header">
        <Label n={n} title={title} />
        <View style={styles.leader}>
          <Svg width="100%" height={1}>
            <Line x1="0" y1="0.5" x2="100%" y2="0.5" stroke={color.ink2} strokeWidth={1} strokeDasharray="1 3" />
          </Svg>
        </View>
        {meta}
      </View>
      {children}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Tap: every pressable thing. Pressed feedback within a frame, hover only for a
// mouse (react-native-web ignores touch for hover, so taps never stick), the
// focus ring from the stylesheet above, and haptics on press.

export type TapState = { pressed: boolean; hovered: boolean };

export type TapProps = Omit<PressableProps, 'style' | 'children'> & {
  /** 'scale' shrinks to 0.97; 'highlight' washes the background (rows, text buttons). Default 'scale'. */
  feedback?: 'scale' | 'highlight' | 'none';
  haptic?: keyof typeof haptics;
  /** On a dark surface: a light focus ring and light washes. */
  dark?: boolean;
  /** Rise 1 pt while a mouse is over it. */
  lift?: boolean;
  /** Draw the keyboard focus ring inside the edge (web), for rows a clipped card would cut. */
  insetRing?: boolean;
  /** A wash laid over the whole target while a mouse is over it. */
  hoverOverlay?: string;
  /**
   * Reads as disabled to screen readers but still takes presses, so a tap can say why
   * (a tab for something not built yet). Draw the dimmed look yourself.
   */
  unavailable?: boolean;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode | ((state: TapState) => ReactNode);
  /** The pressable itself, to focus it (a sheet's first button, say). */
  ref?: Ref<ViewInstance>;
};

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** A pressable with the app's feedback. With feedback 'highlight', don't set a background in `style`. */
export function Tap({
  feedback = 'scale',
  haptic,
  dark = false,
  lift = false,
  insetRing = false,
  hoverOverlay,
  unavailable = false,
  style,
  children,
  disabled,
  onPress,
  onPressIn,
  onPressOut,
  onHoverIn,
  onHoverOut,
  accessibilityState,
  ...rest
}: TapProps) {
  const off = !!disabled;
  const press = usePressScale();
  const [pressed, setPressed] = useState(false);
  const [hovered, setHovered] = useState(false);
  // 0 → 1 while hovered: lift and overlay (native-safe: transform and opacity only).
  const [hover] = useState(() => new Animated.Value(0));
  // 0 idle, 1 hovered, 2 pressed: the highlight colour (JavaScript driver, it's a colour).
  const [wash] = useState(() => new Animated.Value(0));

  const washTo = (toValue: number, ms: number) =>
    Animated.timing(wash, { toValue, duration: ms, easing: ease.outExpo, useNativeDriver: false }).start();
  const hoverTo = (toValue: number) =>
    Animated.timing(hover, { toValue, duration: duration.hover, easing: ease.outExpo, useNativeDriver: NATIVE_DRIVER }).start();

  const handlePressIn = (e: GestureResponderEvent) => {
    setPressed(true);
    if (!off && feedback === 'scale') press.onPressIn();
    if (!off && feedback === 'highlight') washTo(2, duration.press);
    onPressIn?.(e);
  };
  const handlePressOut = (e: GestureResponderEvent) => {
    setPressed(false);
    // Both settle whatever the feedback is now: a press can change it (a nav row that
    // becomes the chosen one), and a wash left behind would show once it changes back.
    press.onPressOut();
    washTo(feedback === 'highlight' && hovered && !off ? 1 : 0, duration.release);
    onPressOut?.(e);
  };
  const handleHoverIn = (e: MouseEvent) => {
    setHovered(true);
    if (!off && feedback === 'highlight') washTo(1, duration.hover);
    if (!off && (lift || hoverOverlay)) hoverTo(1);
    onHoverIn?.(e);
  };
  const handleHoverOut = (e: MouseEvent) => {
    setHovered(false);
    washTo(0, duration.hover);
    if (lift || hoverOverlay) hoverTo(0);
    onHoverOut?.(e);
  };
  const handlePress = (e: GestureResponderEvent) => {
    if (haptic) haptics[haptic]();
    onPress?.(e);
  };

  // Disabled things never move.
  const transform: ({ scale: Animated.Value } | { translateY: Animated.AnimatedInterpolation<number> })[] = [];
  let pressOpacity: Animated.Value | undefined;
  if (!off && feedback === 'scale') {
    if (press.reduced) pressOpacity = press.value;
    else transform.push({ scale: press.value });
  }
  if (!off && lift && !press.reduced) transform.push({ translateY: hover.interpolate({ inputRange: [0, 1], outputRange: [0, -1] }) });

  const washStyle =
    feedback === 'highlight' && !off
      ? {
          backgroundColor: wash.interpolate({
            inputRange: [0, 1, 2],
            outputRange: dark
              ? [color.onDisplayClear, color.onDisplayWash, color.onDisplayPress]
              : [color.sunkClear, color.hoverWash, color.sunk],
          }),
        }
      : null;

  const content = typeof children === 'function' ? children({ pressed, hovered }) : children;
  return (
    <AnimatedPressable
      {...rest}
      {...webOnly(dark || insetRing ? { dataSet: { ring: [dark && 'dark', insetRing && 'inset'].filter(Boolean).join(' ') } } : {})}
      disabled={off}
      aria-disabled={off || unavailable || undefined}
      accessibilityState={{ ...accessibilityState, disabled: off || unavailable }}
      onPress={handlePress}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      onHoverIn={handleHoverIn}
      onHoverOut={handleHoverOut}
      style={[style, washStyle, transform.length ? { transform } : null, pressOpacity ? { opacity: pressOpacity } : null]}
    >
      {hoverOverlay ? (
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: hoverOverlay, opacity: hover }]} />
      ) : null}
      {content}
    </AnimatedPressable>
  );
}

// ---------------------------------------------------------------------------

/** An 18 pt spinner for busy buttons. iOS only draws 20, so it is scaled to match. */
export function Spinner({ color: tint }: { color: string }) {
  const ios = Platform.OS === 'ios';
  return <ActivityIndicator size={ios ? 'small' : 18} color={tint} style={ios ? styles.spinnerIos : null} />;
}

/** An opacity that fades a label out (over 60 ms) while `hidden`, and back when it isn't. */
function useLabelFade(hidden: boolean): Animated.Value {
  const [opacity] = useState(() => new Animated.Value(hidden ? 0 : 1));
  useEffect(() => {
    const a = Animated.timing(opacity, {
      toValue: hidden ? 0 : 1,
      duration: duration.press,
      easing: ease.outExpo,
      useNativeDriver: NATIVE_DRIVER,
    });
    a.start();
    return () => a.stop();
  }, [hidden, opacity]);
  return opacity;
}

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'ink';

type Look = { bg: string; fg: string; border?: string; overlay: string };
const LOOKS: Record<Exclude<ButtonVariant, 'ink'>, Look> = {
  primary: { bg: color.accent, fg: color.onAccent, overlay: color.inkWash },
  secondary: { bg: color.ink, fg: color.onDisplay, overlay: color.onDisplayWash },
  ghost: { bg: 'transparent', fg: color.ink, border: color.borderStrong, overlay: color.sunk },
  // Hover darkens: a light wash would take the label under 4.5:1 on the loss colour.
  danger: { bg: color.danger, fg: color.onDanger, overlay: color.inkWash },
};

/**
 * 48 pt button. One primary (orange) per screen or sheet; the rest are secondary
 * (ink), ghost (outlined) or danger (loss colour, destructive only). 'ink' is the
 * old name for secondary. Pass `toggledOn` to make it a toggle that turns orange while on
 * (or `onVariant` while on, when another orange button already shares the view).
 */
export function Button({
  label,
  icon,
  variant,
  onPress,
  disabled = false,
  loading = false,
  toggledOn,
  onVariant = 'primary',
  fit = false,
  haptic,
  style,
  accessibilityLabel,
  ref,
}: {
  label: string;
  icon?: IconName;
  variant: ButtonVariant;
  onPress: () => void;
  disabled?: boolean;
  /** Keeps its width, shows a spinner and ignores presses. */
  loading?: boolean;
  toggledOn?: boolean;
  /** The look while toggled on. */
  onVariant?: 'primary' | 'secondary';
  /** On tablet and desktop, size to the label (at least 200) instead of filling the row. */
  fit?: boolean;
  haptic?: keyof typeof haptics;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  /** The button itself, to focus it (a confirmation's safe choice, say). */
  ref?: Ref<ViewInstance>;
}) {
  const { kind } = useLayout();
  const labelOpacity = useLabelFade(loading);
  const look = LOOKS[toggledOn ? onVariant : variant === 'ink' ? 'secondary' : variant];
  const isToggle = toggledOn !== undefined;
  return (
    <Tap
      ref={ref}
      onPress={loading ? undefined : onPress}
      disabled={disabled}
      feedback={loading ? 'none' : 'scale'}
      lift={!loading}
      hoverOverlay={loading ? undefined : look.overlay}
      haptic={loading ? undefined : haptic}
      // 'togglebutton' isn't an ARIA role, so the web gets a button with aria-pressed.
      accessibilityRole={isToggle && !WEB ? 'togglebutton' : 'button'}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ busy: loading, ...(isToggle ? { checked: toggledOn } : null) }}
      aria-busy={loading || undefined}
      {...webOnly(isToggle ? { 'aria-pressed': !!toggledOn } : {})}
      style={[
        styles.button,
        { backgroundColor: look.bg },
        look.border ? { borderWidth: 1, borderColor: look.border } : null,
        fit && kind !== 'phone' ? styles.fit : null,
        disabled ? styles.disabled : null,
        style,
      ]}
    >
      <Animated.View style={[styles.buttonInner, { opacity: labelOpacity }]}>
        {icon ? <Icon name={icon} color={look.fg} /> : null}
        <Text style={[styles.buttonText, { color: look.fg }]} numberOfLines={1}>
          {label}
        </Text>
      </Animated.View>
      {loading ? (
        <View style={styles.spinner} pointerEvents="none">
          <Spinner color={look.fg} />
        </View>
      ) : null}
    </Tap>
  );
}

/**
 * An underlined text action: "Show 7 more", "Try again". 44 tall, aligned with the
 * text around it. While `loading`, the label fades for a spinner and presses are ignored.
 */
export function TextButton({
  label,
  onPress,
  tone = 'ink',
  icon,
  role = 'button',
  disabled = false,
  loading = false,
  haptic,
  dark,
  accessibilityLabel,
  style,
}: {
  label: string;
  onPress: () => void;
  tone?: 'ink' | 'onDisplay' | 'loss';
  /** On a dark surface (light focus ring and wash). Defaults to true for tone 'onDisplay'. */
  dark?: boolean;
  icon?: IconName;
  role?: 'button' | 'link';
  disabled?: boolean;
  loading?: boolean;
  haptic?: keyof typeof haptics;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const fg = tone === 'onDisplay' ? color.onDisplay : tone === 'loss' ? color.loss : color.ink;
  const labelOpacity = useLabelFade(loading);
  return (
    <Tap
      onPress={loading ? undefined : onPress}
      feedback={loading ? 'none' : 'highlight'}
      dark={dark ?? tone === 'onDisplay'}
      disabled={disabled}
      haptic={loading ? undefined : haptic}
      hitSlop={{ top: 2, bottom: 2 }}
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ busy: loading }}
      aria-busy={loading || undefined}
      style={[styles.textButton, disabled && styles.disabled, style]}
    >
      <Animated.View style={[styles.textButtonInner, { opacity: labelOpacity }]}>
        {icon ? <Icon name={icon} color={fg} size={16} /> : null}
        <Text style={[text.action, styles.underline, { color: fg }]}>{label}</Text>
      </Animated.View>
      {loading ? (
        <View style={styles.spinner} pointerEvents="none">
          <Spinner color={fg} />
        </View>
      ) : null}
    </Tap>
  );
}

/**
 * A row of choices with one ink thumb that slides to the chosen one. 'pill' is the
 * Live/Demo switch; 'key' is the squarer Buy/Sell style. Each choice is 44 tall
 * (the web ignores hitSlop), reaching 48 on phones with a little slop.
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  accessibilityLabel,
  shape = 'pill',
  disabled = false,
  style,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  accessibilityLabel: string;
  shape?: 'pill' | 'key';
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const reduced = useReducedMotion();
  const pill = shape === 'pill';
  const pad = pill ? 2 : 4;
  const height = pill ? 48 : 52;
  const slop = Math.max(0, (48 - (height - 2 * pad)) / 2);
  const n = Math.max(1, options.length);
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  const [width, setWidth] = useState(0);
  const seg = width / n;
  const [x] = useState(() => new Animated.Value(0));
  const placed = useRef(false);

  useEffect(() => {
    if (!width) return;
    if (!placed.current || reduced) {
      placed.current = true;
      x.setValue(index * seg);
      return;
    }
    const a = Animated.timing(x, { toValue: index * seg, duration: duration.toggle, easing: ease.overshoot, useNativeDriver: NATIVE_DRIVER });
    a.start();
    return () => a.stop();
  }, [index, seg, width, reduced, x]);

  const thumbRadius = pill ? radius.full : radius.sm;
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      aria-disabled={disabled || undefined}
      style={[styles.track, { height, padding: pad, borderRadius: pill ? radius.full : radius.key }, disabled && styles.disabled, style]}
    >
      <View style={styles.trackInner} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        <Animated.View
          pointerEvents="none"
          style={[
            styles.thumb,
            { borderRadius: thumbRadius },
            width ? { width: seg, transform: [{ translateX: x }] } : { width: `${100 / n}%`, left: `${(index * 100) / n}%` },
          ]}
        />
        {options.map((o) => {
          const on = o.value === value;
          return (
            <Tap
              key={o.value}
              onPress={() => {
                if (on) return;
                haptics.select();
                onChange(o.value);
              }}
              disabled={disabled}
              // A faint ink wash under a mouse; the chosen one already stands out.
              hoverOverlay={on ? undefined : color.inkWash}
              hitSlop={{ top: slop, bottom: slop }}
              accessibilityRole="radio"
              accessibilityState={{ checked: on, selected: on }}
              aria-checked={on}
              style={[styles.segment, { borderRadius: thumbRadius }]}
            >
              <Text style={[text.action, { color: on ? color.onDisplay : color.ink2 }]} numberOfLines={1}>
                {o.label}
              </Text>
            </Tap>
          );
        })}
      </View>
    </View>
  );
}

/** A placeholder block that pulses while the real thing loads. Size it like what it stands for. */
export function Skeleton({
  width,
  height,
  radius: r = 4,
  dark = false,
  style,
}: {
  width: DimensionValue;
  height: DimensionValue;
  radius?: number;
  dark?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const reduced = useReducedMotion();
  const t = useLoop(duration.pulse, true);
  const opacity = reduced ? 0.6 : t.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.45, 1, 0.45], easing: ease.inOut });
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={[{ width, height, borderRadius: r, backgroundColor: dark ? color.skeletonDark : color.skeleton, opacity }, style]}
    />
  );
}

/** A coin's round mark with its symbol. `ring` draws a 2 pt border in that tint (for coins you hold). */
export function CoinMark({ coin, size = 32, ring }: { coin: string; size?: number; ring?: string }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={[
        styles.coin,
        { width: size, height: size, borderRadius: size / 2, borderWidth: ring ? 2 : 1, borderColor: ring ?? color.borderSubtle },
      ]}
    >
      <Text style={styles.coinText} numberOfLines={1}>
        {coin}
      </Text>
    </View>
  );
}

/** Money that glides to each new value. While `value` is null: a skeleton if sized, else a dash. */
export function MoneyText({
  value,
  format,
  style,
  tween = true,
  skeleton,
  numberOfLines,
  accessibilityLabel,
}: {
  value: number | null;
  format: (n: number) => string;
  style?: StyleProp<TextStyle>;
  tween?: boolean;
  skeleton?: { width: DimensionValue; height: DimensionValue; dark?: boolean };
  numberOfLines?: number;
  accessibilityLabel?: string;
}) {
  const shown = useTweenedNumber(value, { enabled: tween });
  if (value === null || shown === null) {
    if (skeleton) return <Skeleton width={skeleton.width} height={skeleton.height} dark={skeleton.dark} />;
    return <Text style={[styles.tabular, style]}>—</Text>;
  }
  return (
    // Screen readers get the final number, never one mid-glide.
    <Text style={[styles.tabular, style]} numberOfLines={numberOfLines} accessibilityLabel={accessibilityLabel ?? format(value)}>
      {format(shown)}
    </Text>
  );
}

/**
 * "−$0.15 · 0.00% since start": each figure in the loss colour only when it reads as a
 * loss, so a percent that rounds to nothing never shows in it beside a dollar loss.
 */
export function SinceStartText({ changeUsd, changePct, style }: { changeUsd: number; changePct: number; style?: StyleProp<TextStyle> }) {
  const usd = formatSignedUsd(changeUsd);
  const pct = formatSignedPct(changePct, 2);
  return (
    <Text style={[text.readout, style]} numberOfLines={1}>
      <Text style={readsAsLoss(usd) ? styles.loss : null}>{usd}</Text>
      {' · '}
      <Text style={readsAsLoss(pct) ? styles.loss : null}>{pct}</Text>
      {' since start'}
    </Text>
  );
}

/** Fades its children up into place once, 25 ms after the item before (`index`). */
export function Appear({ index = 0, children, style }: { index?: number; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const appear = useAppear(index);
  return <Animated.View style={[appear, style]}>{children}</Animated.View>;
}

/**
 * Shows its children for `after` ms, then folds them away (height and opacity, on the
 * exit curve) and calls `onDone`, so what's below slides up instead of jumping. Put
 * any margin inside, so it folds too. Reduced motion: the same in 100 ms.
 */
export function FoldAway({ after, onDone, children }: { after: number; onDone: () => void; children: ReactNode }) {
  const reduced = useReducedMotion();
  const [t] = useState(() => new Animated.Value(1));
  const [height, setHeight] = useState<number | null>(null);
  const [folding, setFolding] = useState(false);

  useEffect(() => {
    const id = setTimeout(() => setFolding(true), after);
    return () => clearTimeout(id);
  }, [after]);

  useEffect(() => {
    if (!folding) return;
    const a = Animated.timing(t, { toValue: 0, duration: reduced ? duration.reduced : duration.out, easing: ease.inSnappy, useNativeDriver: false });
    a.start(({ finished }) => {
      if (finished) onDone();
    });
    return () => a.stop();
  }, [folding, t, reduced, onDone]);

  return (
    <Animated.View
      onLayout={(e) => {
        if (!folding) setHeight(e.nativeEvent.layout.height);
      }}
      style={[styles.fold, { opacity: t }, folding && height !== null && { height: t.interpolate({ inputRange: [0, 1], outputRange: [0, height] }) }]}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  label: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  labelRule: { width: 12, height: 1 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', height: 16, marginBottom: 8 },
  leader: { flex: 1, height: 1, marginHorizontal: 12, opacity: 0.4 },
  button: {
    height: 48,
    paddingHorizontal: 16,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  buttonInner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  buttonText: { fontFamily: font.medium, fontSize: 16, lineHeight: 20 },
  spinner: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' },
  spinnerIos: { transform: [{ scale: 0.9 }] },
  fit: { alignSelf: 'flex-start', minWidth: 200 },
  disabled: { opacity: 0.45 },
  textButton: {
    height: 44,
    paddingHorizontal: 8,
    marginHorizontal: -8,
    borderRadius: radius.sm,
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
  },
  textButtonInner: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  underline: { textDecorationLine: 'underline' },
  track: { backgroundColor: color.sunk, boxShadow: shadow.inset },
  trackInner: { flex: 1, flexDirection: 'row' },
  thumb: { position: 'absolute', top: 0, bottom: 0, left: 0, backgroundColor: color.ink },
  segment: { flex: 1, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  coin: { backgroundColor: color.sunk, alignItems: 'center', justifyContent: 'center' },
  coinText: { fontFamily: font.monoMedium, fontSize: 11, lineHeight: 12, color: color.ink },
  tabular: { fontVariant: ['tabular-nums'] },
  loss: { color: color.loss },
  fold: { overflow: 'hidden' },
});
