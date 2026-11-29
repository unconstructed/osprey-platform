import type { ReactNode } from 'react';
import { Animated, Pressable, StyleSheet, Text, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Line } from 'react-native-svg';

import { useLoop } from '../hooks/motion';
import { card, color, font, glow, radius, text } from '../theme';
import { Icon, type IconName } from './Icon';

/** Height of a section's label row plus the gap below it. */
export const SECTION_HEAD = 24;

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
  return <View style={[card.base, padded && card.padded, style]}>{children}</View>;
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
export function Meta({ children, led, dark = false }: { children: string; led?: ReactNode; dark?: boolean }) {
  return (
    <View style={styles.meta}>
      {led}
      <Text style={[text.label, dark && { color: color.onDisplay2 }]}>{children}</Text>
    </View>
  );
}

/** Status light. Lit means live; an empty ring means off. */
export function Led({
  on,
  size = 6,
  tint = color.accent,
  blink = false,
  still = false,
}: {
  on: boolean;
  size?: number;
  tint?: string;
  blink?: boolean;
  still?: boolean;
}) {
  const animate = on && blink && !still;
  const t = useLoop(1400, animate);
  const opacity = animate ? t.interpolate({ inputRange: [0, 0.5, 0.5001, 1], outputRange: [1, 1, 0.2, 0.2] }) : 1;
  return (
    <Animated.View
      style={[
        { width: size, height: size, borderRadius: size / 2, opacity },
        on ? { backgroundColor: tint, boxShadow: glow(tint) } : { borderWidth: 1.5, borderColor: color.ink2 },
      ]}
    />
  );
}

/** A section: numbered label, dotted leader, status, then its card. */
export function Section({
  n,
  title,
  meta,
  children,
  onLayout,
}: {
  n: string;
  title: string;
  meta: ReactNode;
  children: ReactNode;
  onLayout?: (e: LayoutChangeEvent) => void;
}) {
  return (
    <View style={styles.section} onLayout={onLayout}>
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

type Variant = 'ghost' | 'primary' | 'ink';
const VARIANTS: Record<Variant, { bg: string; fg: string }> = {
  ghost: { bg: color.sunk, fg: color.ink },
  primary: { bg: color.accent, fg: color.accentInk },
  ink: { bg: color.ink, fg: color.onDisplay },
};

/** 48 pt button. Pass `toggledOn` to make it a toggle that turns orange while on. */
export function Button({
  label,
  icon,
  variant,
  onPress,
  disabled = false,
  toggledOn,
  style,
}: {
  label: string;
  icon?: IconName;
  variant: Variant;
  onPress: () => void;
  disabled?: boolean;
  toggledOn?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { bg, fg } = toggledOn ? VARIANTS.primary : VARIANTS[variant];
  const isToggle = toggledOn !== undefined;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={isToggle ? 'togglebutton' : 'button'}
      accessibilityState={isToggle ? { disabled, checked: toggledOn } : { disabled }}
      style={({ pressed }) => [styles.button, { backgroundColor: bg }, disabled && styles.disabled, pressed && !disabled && styles.pressed, style]}
    >
      {icon ? <Icon name={icon} color={fg} /> : null}
      <Text style={[styles.buttonText, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  label: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  labelRule: { width: 12, height: 1 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  section: { marginTop: 32 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', height: 16, marginBottom: 8 },
  leader: { flex: 1, height: 1, marginHorizontal: 12, opacity: 0.4 },
  button: {
    height: 48,
    paddingHorizontal: 16,
    borderRadius: radius.inner,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  buttonText: { fontFamily: font.medium, fontSize: 16 },
  disabled: { opacity: 0.4 },
  pressed: { transform: [{ translateY: 1 }] },
});
