import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import {
  ActivityIndicator,
  Animated,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type DimensionValue,
  type GestureResponderEvent,
  type KeyboardTypeOptions,
  type LayoutChangeEvent,
  type MouseEvent,
  type PressableProps,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ScrollViewInstance,
  type ViewInstance,
  type ViewStyle,
} from 'react-native';
import Svg, { Line } from 'react-native-svg';

import type { ApiQuery } from '../api/hooks';
import { useLayout } from '../hooks/layout';
import { NATIVE_DRIVER, useAppear, useLoop, usePressScale, useReducedMotion, useTweenedNumber } from '../hooks/motion';
import { checkAmount, formatOption, formatSignedPct, formatSignedUsd, readsAsLoss } from '../lib/format';
import { haptics } from '../lib/haptics';
import { card, color, duration, ease, focusRing, font, glow, radius, shadow, text } from '../theme';
import { Field } from './Field';
import { Icon, type IconName } from './Icon';
import { Sheet, SheetActions } from './Sheet';
import { Notice } from './StateView';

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

/** A numbered label: "01 — BALANCE", or just its words. */
export function Label({ n, title, dark = false }: { n?: string; title: string; dark?: boolean }) {
  return (
    <View style={styles.label}>
      {n === undefined ? null : (
        <>
          <Text style={[text.label, text.labelStrong, dark && { color: color.onDisplay }]}>{n}</Text>
          <View style={[styles.labelRule, { backgroundColor: dark ? color.onDisplay2 : color.ink2 }]} />
        </>
      )}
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

/** A section: numbered label, its hint (an ⓘ), dotted leader, status, then its content. `flush` drops the space above. */
export function Section({
  n,
  title,
  hint,
  meta,
  children,
  onLayout,
  flush = false,
  style,
}: {
  n: string;
  title: string;
  /** A `<Hint>` beside the title. */
  hint?: ReactNode;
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
        {hint}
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

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'ink' | 'dark';

type Look = { bg: string; fg: string; border?: string; overlay: string };
const LOOKS: Record<ButtonVariant, Look> = {
  // The one action per screen or sheet.
  primary: { bg: color.accent, fg: color.onAccent, overlay: color.inkWash },
  // Outlined in ink2 (3:1 or better): the everyday second choice.
  secondary: { bg: 'transparent', fg: color.ink, border: color.borderStrong, overlay: color.sunk },
  // A quiet sunk key, for small actions inside a card or list.
  ghost: { bg: color.sunk, fg: color.ink, overlay: color.inkWash },
  // Solid ink: a strong second choice that isn't the screen's action.
  ink: { bg: color.ink, fg: color.onDisplay, overlay: color.onDisplayWash },
  // Outlined in light, on a dark card.
  dark: { bg: 'transparent', fg: color.onDisplay, border: color.onDisplay2, overlay: color.onDisplayWash },
  // Hover darkens: a light wash would take the label under 4.5:1 on the loss colour.
  danger: { bg: color.danger, fg: color.onDanger, overlay: color.inkWash },
};

/**
 * 48 pt button with all six states: pressed (0.97 in 60 ms), hover (mouse only: a wash
 * and a 1 pt lift), keyboard focus ring (web), loading (keeps its width, a spinner, no
 * presses), disabled (45%, still). One primary (orange) per screen or sheet; the rest
 * are secondary (outlined), ghost (sunk), ink, or danger (destructive only).
 * `disabledReason` turns it off and says why under it. Pass `toggledOn` to make it a
 * toggle that turns orange while on (or `onVariant` while on).
 */
export function Button({
  label,
  icon,
  mark,
  variant = 'secondary',
  onPress,
  disabled = false,
  disabledReason,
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
  /** A logo in place of an icon (the sign-in buttons). */
  mark?: ReactNode;
  variant?: ButtonVariant;
  onPress: () => void;
  disabled?: boolean;
  /** Off, and this sentence under it says why. */
  disabledReason?: string | null;
  /** Keeps its width, shows a spinner and ignores presses. */
  loading?: boolean;
  toggledOn?: boolean;
  /** The look while toggled on. */
  onVariant?: 'primary' | 'ink';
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
  const look = LOOKS[toggledOn ? onVariant : variant];
  const isToggle = toggledOn !== undefined;
  const off = disabled || !!disabledReason;
  const name = accessibilityLabel ?? label;
  return (
    <View style={style}>
      <Tap
        ref={ref}
        onPress={loading ? undefined : onPress}
        disabled={off}
        feedback={loading ? 'none' : 'scale'}
        dark={variant === 'dark'}
        lift={!loading}
        hoverOverlay={loading ? undefined : look.overlay}
        haptic={loading ? undefined : haptic}
        // 'togglebutton' isn't an ARIA role, so the web gets a button with aria-pressed.
        accessibilityRole={isToggle && !WEB ? 'togglebutton' : 'button'}
        accessibilityLabel={disabledReason ? `${name}. ${disabledReason}` : name}
        accessibilityState={{ busy: loading, ...(isToggle ? { checked: toggledOn } : null) }}
        aria-busy={loading || undefined}
        {...webOnly(isToggle ? { 'aria-pressed': !!toggledOn } : {})}
        style={[
          styles.button,
          { backgroundColor: look.bg },
          look.border ? { borderWidth: 1, borderColor: look.border } : null,
          fit && kind !== 'phone' ? styles.fit : null,
          off ? styles.disabled : null,
        ]}
      >
        <Animated.View style={[styles.buttonInner, { opacity: labelOpacity }]}>
          {mark ?? (icon ? <Icon name={icon} color={look.fg} /> : null)}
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
      {disabledReason ? <Text style={[text.fine, styles.reason]}>{disabledReason}</Text> : null}
    </View>
  );
}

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
 * Crypto/Stocks switch; 'key' is the squarer Buy/Sell style. Each choice is 44 tall
 * (the web ignores hitSlop), reaching 48 on phones with a little slop.
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  accessibilityLabel,
  shape = 'pill',
  disabled = false,
  tint,
  style,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  accessibilityLabel: string;
  shape?: 'pill' | 'key';
  disabled?: boolean;
  /** One option in its own colour (REAL MONEY in the danger red): its label, and the thumb while it is chosen. */
  tint?: { value: T; color: string };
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
            tint && tint.value === value ? { backgroundColor: tint.color } : null,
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
              <Text style={[text.action, { color: on ? (tint?.value === o.value ? color.onDanger : color.onDisplay) : tint?.value === o.value ? tint.color : color.ink2 }]} numberOfLines={1}>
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


// ---------------------------------------------------------------------------
// Forms. Label above (6 under it), 16 pt or more, the right keyboard, and errors on
// blur: once a field has shown an error it checks as you type, so it clears the
// moment it's fixed. Amounts are the exception: their money button is pinned above
// the keyboard and greys out, so "too much" or "too little" shows as you type.

/** On-blur checking: the error shows once the field has been left (or already showed one). */
function useBlurError(error: string | null) {
  const [touched, setTouched] = useState(false);
  const [showing, setShowing] = useState(false);
  const show = !!error && (touched || showing);
  if (show !== showing) setShowing(show);
  return { shown: show ? error : null, onBlur: () => setTouched(true) };
}

/** A dollar amount: "$" and a number pad. `onChange` gets the text and the amount (null while it isn't valid). */
export function AmountField({
  label,
  value,
  onChange,
  min,
  max,
  hint,
  autoFocus = false,
  disabled = false,
  hideLabel = false,
}: {
  label: string;
  value: string;
  onChange: (text: string, usd: number | null) => void;
  /** Smallest allowed (default: anything above $0). */
  min?: number;
  max?: number;
  hint?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  /** The label is only read out (another control above shows it). */
  hideLabel?: boolean;
}) {
  const id = useId();
  // Empty is never an error; anything typed is checked at once.
  const { error } = checkAmount(value, { min, max });
  return (
    <Field
      label={label}
      hideLabel={hideLabel}
      nativeID={`amount${id}`}
      prefix="$"
      value={value}
      onChangeText={(t) => onChange(t, checkAmount(t, { min, max }).usd)}
      error={error}
      hint={hint}
      keyboardType="decimal-pad"
      inputMode="decimal"
      placeholder="0.00"
      autoFocus={autoFocus}
      editable={!disabled}
      style={disabled ? styles.disabled : null}
    />
  );
}

/** An amount that may be left off: "No limit" or "Set a limit", then the amount. Off means none. */
export function OptionalAmountField({
  label,
  on,
  onToggle,
  value,
  onChange,
  offLabel,
  onLabel,
  min,
  max,
  hint,
}: {
  label: string;
  on: boolean;
  onToggle: (on: boolean) => void;
  value: string;
  onChange: (text: string) => void;
  /** "No limit". */
  offLabel: string;
  /** "Set a limit". */
  onLabel: string;
  min?: number;
  max?: number;
  hint?: string;
}) {
  return (
    <View>
      <Choice
        label={label}
        options={['off', 'on'] as const}
        value={on ? 'on' : 'off'}
        onChange={(v) => onToggle(v === 'on')}
        format={(v) => (v === 'on' ? onLabel : offLabel)}
      />
      {on ? (
        <View style={styles.gap8}>
          <AmountField label={label} value={value} onChange={(t) => onChange(t)} min={min} max={max} hideLabel />
        </View>
      ) : null}
      {hint ? <Text style={[text.fine, styles.gap8]}>{hint}</Text> : null}
    </View>
  );
}

/** A line of text, such as a bank's name. `error` shows once the field has been left. */
export function TextField({
  label,
  value,
  onChange,
  placeholder,
  keyboardType,
  maxLength,
  error,
  autoComplete,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  keyboardType?: KeyboardTypeOptions;
  maxLength?: number;
  error?: string | null;
  autoComplete?: TextInputProps['autoComplete'];
}) {
  const id = useId();
  const blur = useBlurError(error ?? null);
  return (
    <Field
      label={label}
      size="text"
      nativeID={`text${id}`}
      value={value}
      onChangeText={onChange}
      onBlur={blur.onBlur}
      error={blur.shown}
      placeholder={placeholder}
      keyboardType={keyboardType}
      maxLength={maxLength}
      autoComplete={autoComplete}
      autoCorrect={false}
    />
  );
}

/**
 * Pick one of a few values, such as a setting's steps: chips on a sunk track, the
 * chosen one in ink. Values show with their unit ("5%", "12 hours"); null shows as
 * "Off". Pass `format` for other labels.
 */
export function Choice<T extends string | number | null>({
  label,
  options,
  value,
  onChange,
  unit = '',
  format,
  disabled = false,
}: {
  label?: string;
  options: readonly T[];
  value: T | undefined;
  onChange: (value: T) => void;
  unit?: string;
  format?: (value: T) => string;
  disabled?: boolean;
}) {
  return (
    <View>
      {label ? <Text style={[text.label, styles.fieldLabel]}>{label}</Text> : null}
      <View style={[styles.choices, disabled && styles.disabled]} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {options.map((option) => {
          const selected = option === value;
          const name = format ? format(option) : formatOption(option, unit);
          return (
            <Tap
              key={String(option)}
              onPress={() => {
                if (selected) return;
                haptics.select();
                onChange(option);
              }}
              disabled={disabled}
              hoverOverlay={selected ? undefined : color.inkWash}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected, selected }}
              aria-checked={selected}
              hitSlop={{ top: 2, bottom: 2 }}
              style={[styles.choice, selected && styles.choiceOn]}
            >
              <Text style={[text.action, styles.choiceText, selected && styles.choiceTextOn]}>{name}</Text>
            </Tap>
          );
        })}
      </View>
    </View>
  );
}

/**
 * Pick any of a few values (coins, say): the same chips as Choice, each on or off on its own, a check on those that are
 * on. `onChange` gets the values that are on, in the order of `options`.
 */
export function Choices<T extends string>({
  label,
  options,
  values,
  onChange,
}: {
  label?: string;
  options: readonly T[];
  values: readonly T[];
  onChange: (values: T[]) => void;
}) {
  return (
    <View>
      {label ? <Text style={[text.label, styles.fieldLabel]}>{label}</Text> : null}
      <View style={styles.choices} role="group" aria-label={label}>
        {options.map((option) => {
          const on = values.includes(option);
          return (
            <Tap
              key={option}
              onPress={() => {
                haptics.select();
                onChange(options.filter((o) => (o === option ? !on : values.includes(o))));
              }}
              hoverOverlay={on ? undefined : color.inkWash}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on }}
              aria-checked={on}
              hitSlop={{ top: 2, bottom: 2 }}
              style={[styles.choice, styles.choiceRow, on && styles.choiceOn]}
            >
              {on ? <Icon name="check" color={color.onDisplay} size={14} /> : null}
              <Text style={[text.action, styles.choiceText, on && styles.choiceTextOn]}>{option}</Text>
            </Tap>
          );
        })}
      </View>
    </View>
  );
}

/**
 * One row that scrolls sideways out to the screen's edges, so the next item peeks in
 * at the edge instead of wrapping onto a second line (filter chips). On the web too:
 * a finger or trackpad slides it, and a mouse wheel turns into sideways scrolling.
 */
export function ScrollRow({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { gutter } = useLayout();
  const ref = useRef<ScrollViewInstance>(null);
  useEffect(() => {
    if (!WEB) return;
    const node = (ref.current as { getScrollableNode?: () => HTMLElement } | null)?.getScrollableNode?.();
    if (!node) return;
    const onWheel = (e: WheelEvent) => {
      // Only a plain up-down wheel, and only while the row has somewhere to go; otherwise the page scrolls.
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const max = node.scrollWidth - node.clientWidth;
      if (max <= 0 || (e.deltaY < 0 && node.scrollLeft <= 0) || (e.deltaY > 0 && node.scrollLeft >= max)) return;
      node.scrollLeft += e.deltaY;
      e.preventDefault();
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, []);
  return (
    <ScrollView
      ref={ref}
      horizontal
      showsHorizontalScrollIndicator={false}
      decelerationRate="fast"
      style={[{ marginHorizontal: -gutter }, style]}
      contentContainerStyle={[{ paddingHorizontal: gutter }, styles.scrollRow]}
    >
      {children}
    </ScrollView>
  );
}

/**
 * Words most people skip, folded away under a caret: a short `label` ("How it works") that
 * opens and closes them. Starts closed unless `open`.
 */
export function Details({ label, open: startOpen = false, children, style }: { label: string; open?: boolean; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const [open, setOpen] = useState(startOpen);
  const reduced = useReducedMotion();
  const [turn] = useState(() => new Animated.Value(startOpen ? 1 : 0));
  useEffect(() => {
    Animated.timing(turn, { toValue: open ? 1 : 0, duration: reduced ? 0 : duration.toggle, easing: ease.outExpo, useNativeDriver: NATIVE_DRIVER }).start();
  }, [open, reduced, turn]);
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] });
  return (
    <View style={style}>
      <Tap
        onPress={() => setOpen((o) => !o)}
        feedback="highlight"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${label}, ${open ? 'hide' : 'show'} details`}
        style={styles.details}
      >
        <Text style={[text.label, styles.detailsLabel]}>{label}</Text>
        <Animated.View style={{ transform: [{ rotate }] }}>
          <Icon name="chevronDown" color={color.ink2} size={18} />
        </Animated.View>
      </Tap>
      {open ? <Appear>{children}</Appear> : null}
    </View>
  );
}

/** An on/off switch with its label. The knob slides with a little overshoot; on is ink. */
export function Toggle({
  mark,
  label,
  value,
  onChange,
  hint,
  disabled = false,
}: {
  /** On the left: an account's mark. */
  mark?: ReactNode;
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
  hint?: string;
  disabled?: boolean;
}) {
  const reduced = useReducedMotion();
  const [x] = useState(() => new Animated.Value(value ? 1 : 0));
  useEffect(() => {
    if (reduced) {
      x.setValue(value ? 1 : 0);
      return;
    }
    const a = Animated.timing(x, { toValue: value ? 1 : 0, duration: duration.toggle, easing: ease.overshoot, useNativeDriver: NATIVE_DRIVER });
    a.start();
    return () => a.stop();
  }, [value, reduced, x]);
  return (
    <Tap
      onPress={() => {
        haptics.select();
        onChange(!value);
      }}
      disabled={disabled}
      feedback="highlight"
      insetRing
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value }}
      aria-checked={value}
      style={[styles.toggleRow, disabled && styles.disabled]}
    >
      {mark}
      <View style={styles.grow}>
        <Text style={text.name}>{label}</Text>
        {hint ? <Text style={[text.fine, styles.gap4]}>{hint}</Text> : null}
      </View>
      <View style={[styles.switchTrack, value && styles.switchTrackOn]}>
        <Animated.View style={[styles.knob, { transform: [{ translateX: x.interpolate({ inputRange: [0, 1], outputRange: [0, 20] }) }] }]} />
      </View>
    </Tap>
  );
}

/** One line in a list card: a mark, a label (and detail), a value (and detail), and a chevron when it opens something. */
export function Row({
  mark,
  label,
  value,
  valueDetail,
  detail,
  tags,
  onPress,
  chevron,
  first = false,
  right,
}: {
  /** On the left: a CoinMark, an account's mark. */
  mark?: ReactNode;
  label: string;
  value?: string;
  /** Under the value: a gain, say. */
  valueDetail?: string;
  detail?: string;
  /** Under the label: small tags, such as Crypto and Stocks. */
  tags?: ReactNode;
  onPress?: () => void;
  /** Defaults to true when the row opens something. */
  chevron?: boolean;
  /** The first row in its card has no rule above it. */
  first?: boolean;
  /** Something other than text on the right, such as a badge. */
  right?: ReactNode;
}) {
  const showChevron = chevron ?? !!onPress;
  const body = (
    <>
      {mark ? <View style={styles.rowMark}>{mark}</View> : null}
      <View style={styles.grow}>
        <Text style={text.name} numberOfLines={2}>
          {label}
        </Text>
        {tags ? <View style={styles.rowTags}>{tags}</View> : null}
        {detail ? <Text style={[text.fine, styles.gap4]}>{detail}</Text> : null}
      </View>
      {right}
      {value !== undefined ? (
        <View>
          <Text style={[text.number, styles.rowValue]}>{value}</Text>
          {valueDetail ? <Text style={[text.fine, styles.gap4, styles.rowValue, readsAsLoss(valueDetail) && styles.loss]}>{valueDetail}</Text> : null}
        </View>
      ) : null}
      {showChevron ? <Icon name="chevron" color={color.ink2} size={20} /> : null}
    </>
  );
  const rowStyle = [styles.row, !first && styles.rule];
  return onPress ? (
    <Tap onPress={onPress} feedback="highlight" insetRing accessibilityRole="button" style={rowStyle}>
      {body}
    </Tap>
  ) : (
    <View style={rowStyle}>{body}</View>
  );
}

/**
 * A yes-or-no bottom sheet. `danger` makes the confirm button the loss colour. Name both
 * buttons after what they do ("Delete rule" / "Keep rule"), never OK and Cancel.
 */
export function ConfirmSheet({
  visible,
  title,
  body,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
  children,
}: {
  visible: boolean;
  title: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  return (
    <Sheet
      visible={visible}
      kind="confirm"
      title={title}
      onClose={onCancel}
      footer={
        <SheetActions>
          <Button label={confirmLabel} variant={danger ? 'danger' : 'primary'} haptic={danger ? 'warn' : undefined} onPress={onConfirm} loading={busy} />
          <Button label={cancelLabel} variant="secondary" onPress={onCancel} />
        </SheetActions>
      }
    >
      {body ? <Text style={text.body}>{body}</Text> : null}
      {children ? <View style={body ? styles.gap16 : null}>{children}</View> : null}
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// The states around the happy path (see StateView.tsx for the pieces).

/** A request that didn't work: what happened, in plain words, and Try again. */
export function ErrorBox({ error, onRetry, retrying = false }: { error: { message: string } | string; onRetry?: () => void; retrying?: boolean }) {
  return (
    <Notice
      tone="error"
      body={typeof error === 'string' ? error : error.message}
      action={onRetry ? { label: 'Try again', onPress: onRetry, loading: retrying } : undefined}
    />
  );
}

/** While something loads: a card of pulsing lines. Pass Loaded a `skeleton` shaped like the real thing where you can. */
export function Loading({ label = 'Loading', lines = 2 }: { label?: string; lines?: number }) {
  return (
    <Card padded>
      <View accessibilityRole="progressbar" accessibilityLabel={label} aria-busy>
        <Skeleton width="55%" height={20} />
        {Array.from({ length: lines }, (_, i) => (
          <Skeleton key={i} width={i === lines - 1 ? '70%' : '100%'} height={14} style={styles.gap12} />
        ))}
      </View>
    </Card>
  );
}

/** Nothing here yet, said plainly, with an optional way forward. An `icon` centres it as a first-use state. */
export function Empty({
  title,
  body,
  action,
  icon,
}: {
  title: string;
  body?: string;
  action?: { label: string; onPress: () => void; variant?: ButtonVariant };
  icon?: IconName;
}) {
  return (
    <Card padded style={icon ? styles.emptyCentre : null}>
      {icon ? (
        <View style={styles.emptyIcon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
          <Icon name={icon} size={48} strokeWidth={1} color={color.ink2} />
        </View>
      ) : null}
      <Text style={[text.heading, icon && styles.centreText]} accessibilityRole="header">
        {title}
      </Text>
      {body ? <Text style={[text.body, styles.gap8, icon && styles.centreText]}>{body}</Text> : null}
      {action ? (
        <Button label={action.label} variant={action.variant ?? 'secondary'} onPress={action.onPress} style={[styles.gap16, icon && styles.stretch]} />
      ) : null}
    </Card>
  );
}

/**
 * The usual three states of a useApi() result: a skeleton, a Notice with Try again, or
 * `children(data)`. If a refresh fails while there is data, the data stays with a note above it.
 */
export function Loaded<T>({
  q,
  children,
  label,
  skeleton,
  quiet = false,
}: {
  q: ApiQuery<T>;
  children: (data: T) => ReactNode;
  label?: string;
  /** Drawn while loading, shaped like what's coming. Default: a card of pulsing lines. */
  skeleton?: ReactNode;
  /** One banner (or the shell's pill) already says what failed and has Try again: a failure here is one quiet line. */
  quiet?: boolean;
}) {
  if (q.data !== undefined) {
    return (
      <>
        {q.error ? <StaleNote error={q.error} /> : null}
        {children(q.data)}
      </>
    );
  }
  if (q.error) return quiet ? <NotLoaded /> : <ErrorBox error={q.error} onRetry={() => void q.refresh()} retrying={q.refreshing} />;
  return q.loading ? (skeleton ?? <Loading label={label} />) : null;
}

/** Over data that's on screen but didn't refresh: a still loss light and what went wrong. */
export function StaleNote({ error }: { error: { message: string } }) {
  return (
    <View style={styles.stale}>
      <Led on tint={color.loss} still size={5} />
      <Text style={[text.fine, styles.staleText]}>{`Not up to date. ${error.message}`}</Text>
    </View>
  );
}

/** In place of a section that failed to load while one banner above says why: a still light and two words. */
export function NotLoaded() {
  return (
    <View style={styles.stale}>
      <Led on tint={color.loss} still size={5} />
      <Text style={[text.fine, styles.staleText]}>Not loaded.</Text>
    </View>
  );
}

/** A small printed tag: a light and mono capitals in a hairline box. */
function Tag({ label, tint, lit = true, accessibilityLabel }: { label: string; tint: string; lit?: boolean; accessibilityLabel?: string }) {
  return (
    <View style={styles.tag} accessibilityLabel={accessibilityLabel}>
      <Led on={lit} size={5} tint={tint} still />
      <Text style={styles.tagText}>{label}</Text>
    </View>
  );
}

/** Marks what isn't the real thing: "Paper". Mustard light, ink words. */
export function PlaceholderBadge({ label }: { label: string }) {
  return <Tag label={label} tint={color.mustard} accessibilityLabel={label} />;
}

/**
 * Marks real money, unmistakably: a filled tag in the danger colour, "REAL MONEY".
 */
export function RealMoneyBadge({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.tag, styles.realTag, style]} accessibilityLabel="Real money">
      <Text style={[styles.tagText, styles.realTagText]}>Real money</Text>
    </View>
  );
}

/** At the top of a stock page or form while it uses real money: the badge and what it spends, on a danger wash. */
export function RealMoneyNote({ body, style }: { body: string; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.realNote, style]}>
      <RealMoneyBadge />
      <Text style={[text.body, styles.realNoteText]}>{body}</Text>
    </View>
  );
}

export type TradeMode = 'now' | 'auto' | 'approve';
const MODE_LABEL: Record<TradeMode, string> = { now: 'Now', auto: 'Auto-trade', approve: 'Approve each' };
const MODE_TINT: Record<TradeMode, string> = { now: color.ink2, auto: color.accent, approve: color.mustard };

/** How a strategy, rule or buy trades: now, on its own (Auto-trade, a live light), or after your yes (Approve each trade). */
export function ModeBadge({ mode }: { mode: TradeMode }) {
  return <Tag label={MODE_LABEL[mode]} tint={MODE_TINT[mode]} lit={mode !== 'now'} />;
}

const styles = StyleSheet.create({
  label: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  labelRule: { width: 12, height: 1 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', minHeight: 16, marginBottom: 8 },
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
  reason: { marginTop: 8 },
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap12: { marginTop: 12 },
  gap16: { marginTop: 16 },
  grow: { flex: 1 },
  stretch: { alignSelf: 'stretch' },
  fieldLabel: { marginBottom: 6 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 2, borderRadius: 24, backgroundColor: color.sunk, boxShadow: shadow.inset, alignSelf: 'flex-start' },
  choice: { height: 44, minWidth: 52, paddingHorizontal: 12, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  choiceOn: { backgroundColor: color.ink },
  choiceRow: { flexDirection: 'row', gap: 4 },
  choiceText: { fontFamily: font.monoMedium, fontSize: 12, letterSpacing: 0.24, textTransform: 'none', color: color.ink2 },
  choiceTextOn: { color: color.onDisplay },
  toggleRow: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 16, marginHorizontal: -8, paddingHorizontal: 8, borderRadius: radius.sm },
  switchTrack: { width: 48, height: 28, borderRadius: 14, padding: 3, backgroundColor: color.sunk, borderWidth: 1, borderColor: color.borderStrong },
  switchTrackOn: { backgroundColor: color.ink, borderColor: color.ink },
  knob: { width: 20, height: 20, borderRadius: 10, backgroundColor: color.surface, boxShadow: '0 1px 2px rgba(26,26,24,0.25)' },
  scrollRow: { flexGrow: 0 },
  // A 44 pt target; pulled in so the caret's label lines up with the text above it.
  details: { minHeight: 44, marginHorizontal: -8, paddingHorizontal: 8, borderRadius: radius.sm, flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
  detailsLabel: { color: color.ink },
  row: { minHeight: 56, paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 8 },
  rule: { borderTopWidth: 1, borderTopColor: color.line },
  rowValue: { textAlign: 'right' },
  rowMark: { marginRight: 4 },
  rowTags: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 6 },
  emptyCentre: { alignItems: 'center' },
  emptyIcon: { opacity: 0.6, marginBottom: 16 },
  centreText: { textAlign: 'center' },
  stale: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  staleText: { flex: 1, color: color.ink },
  tag: {
    height: 24,
    paddingHorizontal: 8,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: color.borderStrong,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
  },
  tagText: { fontFamily: font.monoMedium, fontSize: 11, lineHeight: 12, letterSpacing: 0.88, textTransform: 'uppercase', color: color.ink },
  realTag: { backgroundColor: color.danger, borderColor: color.danger },
  realTagText: { color: color.onDanger },
  realNote: { padding: 12, gap: 8, borderRadius: radius.sm, borderWidth: 1, borderColor: color.danger, backgroundColor: color.lossWash },
  realNoteText: { color: color.ink },
});
