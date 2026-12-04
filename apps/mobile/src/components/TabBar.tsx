import { useEffect, useRef, useState } from 'react';
import { Animated, Platform, StyleSheet, Text, View, type ViewStyle } from 'react-native';

import { useLayout } from '../hooks/layout';
import { NATIVE_DRIVER, usePressScale, useReducedMotion } from '../hooks/motion';
import { color, duration, ease, font, radius, size, z } from '../theme';
import { Icon, type IconName } from './Icon';
import { Tap } from './ui';

export const TAB_BAR_HEIGHT = size.tabBar;

export type Tab = 'home' | 'strategies' | 'trade' | 'activity' | 'account';

export const TABS: readonly { tab: Tab; label: string; icon: IconName }[] = [
  { tab: 'home', label: 'Home', icon: 'home' },
  { tab: 'strategies', label: 'Strategies', icon: 'strategies' },
  { tab: 'trade', label: 'Trade', icon: 'trade' },
  { tab: 'activity', label: 'Activity', icon: 'activity' },
  { tab: 'account', label: 'Account', icon: 'account' },
];

/** Tabs whose screens aren't built yet. They read as unavailable, and a tap says so. */
export const LATER: readonly Tab[] = ['strategies'];

const WEB = Platform.OS === 'web';

/** A frosted backdrop on the web. Phones get no backdrop blur, so their bars stay near-solid. */
export const webBlur: ViewStyle | null = WEB ? ({ backdropFilter: 'blur(16px) saturate(1.4)' } as ViewStyle) : null;

/** Bars over scrolling content: translucent and blurred on the web, near-solid on phones. */
export const barGlass: ViewStyle = { backgroundColor: WEB ? color.tabBar : color.tabBarSolid, ...webBlur };

const PAD = 4;
const MARK = 16;
// Below this width a tab is under 66 wide, too narrow for "STRATEGIES" at the usual
// tracking (60 of type plus 0.6 a letter): it gets 0.2, which fits down to 320.
const TIGHT_BELOW = 340;

/** Phones: the bottom tab bar, 60 tall plus the home indicator. */
export function TabBar({
  current,
  onSelect,
  unseenActivity = false,
  bottomInset,
}: {
  current: Tab;
  onSelect: (tab: Tab) => void;
  /** A Demo trade has happened since Activity was last open. */
  unseenActivity?: boolean;
  bottomInset: number;
}) {
  const reduced = useReducedMotion();
  const tight = useLayout().width < TIGHT_BELOW;
  const [width, setWidth] = useState(0);
  const index = TABS.findIndex((t) => t.tab === current);
  const tabWidth = (width - 2 * PAD) / TABS.length;
  const target = PAD + index * tabWidth + tabWidth / 2 - MARK / 2;

  // One accent mark that slides to the chosen tab, with a little overshoot.
  const [x] = useState(() => new Animated.Value(0));
  const placed = useRef(false);
  useEffect(() => {
    if (!width || index < 0) return;
    if (!placed.current || reduced) {
      placed.current = true;
      x.setValue(target);
      return;
    }
    const a = Animated.timing(x, { toValue: target, duration: duration.toggle, easing: ease.overshoot, useNativeDriver: NATIVE_DRIVER });
    a.start();
    return () => a.stop();
  }, [target, width, index, reduced, x]);

  return (
    <View
      accessibilityRole="tablist"
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={[styles.bar, barGlass, { height: TAB_BAR_HEIGHT + bottomInset, paddingBottom: bottomInset }]}
    >
      {TABS.map((t) => (
        <TabItem
          key={t.tab}
          {...t}
          selected={t.tab === current}
          later={LATER.includes(t.tab)}
          dot={t.tab === 'activity' && unseenActivity}
          tight={tight}
          onPress={() => onSelect(t.tab)}
        />
      ))}
      {width > 0 && index >= 0 ? <Animated.View style={[styles.mark, { transform: [{ translateX: x }] }]} /> : null}
    </View>
  );
}

function TabItem({
  label,
  icon,
  selected,
  later,
  dot,
  tight,
  onPress,
}: {
  label: string;
  icon: IconName;
  selected: boolean;
  later: boolean;
  dot: boolean;
  tight: boolean;
  onPress: () => void;
}) {
  const press = usePressScale();
  const tint = selected ? color.ink : color.ink2;
  return (
    <Tap
      onPress={onPress}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
      feedback="none"
      hoverOverlay={color.hoverWash}
      unavailable={later}
      accessibilityRole="tab"
      accessibilityLabel={dot ? `${label}, new trades` : label}
      accessibilityHint={later ? 'Not built yet' : undefined}
      accessibilityState={{ selected }}
      aria-selected={selected}
      style={[styles.tab, later && styles.later]}
    >
      <Animated.View style={[styles.group, press.style]}>
        <View>
          <Icon name={icon} size={24} color={tint} strokeWidth={selected ? 2 : 1.5} />
          {dot ? <View style={styles.dot} /> : null}
        </View>
        <Text style={[styles.label, { color: tint }, selected && styles.labelOn, tight && styles.labelTight]} numberOfLines={1}>
          {label}
        </Text>
      </Animated.View>
    </Tap>
  );
}

/** The small "new" dot on a nav icon: ink, not accent (nothing to act on). */
export const navDot: ViewStyle = {
  position: 'absolute',
  top: -1,
  right: -3,
  width: 6,
  height: 6,
  borderRadius: 3,
  backgroundColor: color.ink,
  boxShadow: `0 0 0 1.5px ${color.surface}`,
};

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: z.nav,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: PAD,
    borderTopWidth: 1,
    borderTopColor: color.line,
  },
  tab: { flex: 1, height: 52, borderRadius: radius.md, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  group: { maxWidth: '100%', alignItems: 'center', gap: 4 },
  later: { opacity: 0.45 },
  dot: navDot,
  mark: { position: 'absolute', pointerEvents: 'none', top: 0, left: 0, width: MARK, height: 2, borderRadius: 1, backgroundColor: color.accent },
  label: { maxWidth: '100%', fontFamily: font.mono, fontSize: 10, lineHeight: 12, letterSpacing: 0.6, textTransform: 'uppercase' },
  labelOn: { fontFamily: font.monoMedium },
  labelTight: { letterSpacing: 0.2 },
});
