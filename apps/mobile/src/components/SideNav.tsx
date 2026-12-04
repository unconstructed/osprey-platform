import { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { NATIVE_DRIVER, usePressScale, useReducedMotion } from '../hooks/motion';
import { color, duration, ease, font, radius, size, text, z } from '../theme';
import { Mark, Wordmark } from './AppBar';
import { Icon, type IconName } from './Icon';
import { barGlass, LATER, navDot, TABS, type Tab } from './TabBar';
import { Tap, webOnly } from './ui';

// Wide screens: a 72 icon rail on tablets, a 240 sidebar on desktops. Same tabs, same
// handler as the phone's tab bar, and exactly one of the three is ever drawn.

const RAIL_ITEM = 64;
// Narrower than the rail, so the hover wash stays off its hairline and the focus ring
// (2 pt, 2 pt clear) has room on both sides.
const RAIL_ITEM_WIDTH = size.rail - 12;
const ROW = 48;
const ROW_GAP = 8;
const BAR = 24;
const ROW_BAR = 20;

export function SideNav({
  collapsed,
  current,
  onSelect,
  unseenActivity = false,
}: {
  /** The tablet rail (72) instead of the desktop sidebar (240). */
  collapsed: boolean;
  current: Tab;
  onSelect: (tab: Tab) => void;
  unseenActivity?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const index = TABS.findIndex((t) => t.tab === current);
  const target = collapsed ? index * RAIL_ITEM + (RAIL_ITEM - BAR) / 2 : index * (ROW + ROW_GAP) + (ROW - ROW_BAR) / 2;

  // The accent bar slides to the chosen item, with a little overshoot.
  const [y] = useState(() => new Animated.Value(target));
  const placed = useRef(false);
  useEffect(() => {
    if (index < 0) return;
    if (!placed.current || reduced) {
      placed.current = true;
      y.setValue(target);
      return;
    }
    const a = Animated.timing(y, { toValue: target, duration: duration.toggle, easing: ease.overshoot, useNativeDriver: NATIVE_DRIVER });
    a.start();
    return () => a.stop();
  }, [target, index, reduced, y]);

  const items = TABS.map((t) => {
    const props = {
      ...t,
      selected: t.tab === current,
      later: LATER.includes(t.tab),
      dot: t.tab === 'activity' && unseenActivity,
      onPress: () => onSelect(t.tab),
    };
    return collapsed ? <RailItem key={t.tab} {...props} /> : <SidebarItem key={t.tab} {...props} />;
  });

  const bar =
    index >= 0 ? (
      <Animated.View style={[collapsed ? styles.railBar : styles.rowBar, { transform: [{ translateY: y }] }]} />
    ) : null;

  if (collapsed) {
    return (
      <View style={[styles.rail, barGlass, { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 }]}>
        <View style={styles.markBox}>
          <Mark />
        </View>
        <View accessibilityRole="tablist" {...webOnly({ 'aria-orientation': 'vertical' })} style={styles.list}>
          {items}
          {bar}
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.sidebar, { paddingTop: insets.top, paddingBottom: insets.bottom + 16 }]}>
      <View style={styles.brand}>
        <Wordmark />
      </View>
      <View accessibilityRole="tablist" {...webOnly({ 'aria-orientation': 'vertical' })} style={[styles.list, styles.rows]}>
        {items}
        {bar}
      </View>
    </View>
  );
}

type ItemProps = { label: string; icon: IconName; selected: boolean; later: boolean; dot: boolean; onPress: () => void };

function NavIcon({ icon, tint, selected, dot, size: s }: { icon: IconName; tint: string; selected: boolean; dot: boolean; size: number }) {
  return (
    <View>
      <Icon name={icon} size={s} color={tint} strokeWidth={selected ? 2 : 1.5} />
      {dot ? <View style={styles.dot} /> : null}
    </View>
  );
}

/** Tablet: icon over a short label, like the phone's tab bar standing on end. */
function RailItem({ label, icon, selected, later, dot, onPress }: ItemProps) {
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
      accessibilityState={{ selected }}
      aria-selected={selected}
      style={[styles.railItem, later && styles.later]}
    >
      <Animated.View style={[styles.railGroup, press.style]}>
        <NavIcon icon={icon} tint={tint} selected={selected} dot={dot} size={24} />
        <Text style={[styles.railLabel, { color: tint }, selected && styles.railLabelOn]} numberOfLines={1}>
          {label}
        </Text>
      </Animated.View>
    </Tap>
  );
}

/** Desktop: a row with the icon and the full label. */
function SidebarItem({ label, icon, selected, later, dot, onPress }: ItemProps) {
  const tint = selected ? color.ink : color.ink2;
  return (
    <Tap
      onPress={onPress}
      // The chosen row has its own background; the others wash under a mouse.
      feedback={selected ? 'none' : 'highlight'}
      unavailable={later}
      accessibilityRole="tab"
      accessibilityLabel={dot ? `${label}, new trades` : label}
      accessibilityState={{ selected }}
      aria-selected={selected}
      style={[styles.row, selected && styles.rowOn]}
    >
      <NavIcon icon={icon} tint={tint} selected={selected} dot={dot} size={20} />
      <Text style={[styles.rowLabel, { color: tint }]} numberOfLines={1}>
        {label}
      </Text>
      {later ? <Text style={[text.label, styles.soon]}>Soon</Text> : null}
    </Tap>
  );
}

const styles = StyleSheet.create({
  rail: {
    width: size.rail,
    height: '100%',
    zIndex: z.nav,
    borderRightWidth: 1,
    borderRightColor: color.line,
  },
  markBox: { width: '100%', height: 48, alignItems: 'center', justifyContent: 'center', marginBottom: 16 },
  list: { position: 'relative' },
  railItem: { width: RAIL_ITEM_WIDTH, alignSelf: 'center', height: RAIL_ITEM, borderRadius: radius.md, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  railGroup: { alignItems: 'center', gap: 4 },
  railLabel: { fontFamily: font.mono, fontSize: 10, lineHeight: 12, letterSpacing: 0.2, textTransform: 'uppercase' },
  railLabelOn: { fontFamily: font.monoMedium },
  railBar: {
    position: 'absolute',
    pointerEvents: 'none',
    top: 0,
    left: 0,
    width: 3,
    height: BAR,
    borderTopRightRadius: 2,
    borderBottomRightRadius: 2,
    backgroundColor: color.accent,
  },
  later: { opacity: 0.45 },
  dot: navDot,
  sidebar: {
    width: size.sidebar,
    height: '100%',
    zIndex: z.nav,
    backgroundColor: color.surface,
    borderRightWidth: 1,
    borderRightColor: color.line,
    overflow: 'hidden',
  },
  brand: { height: size.header, justifyContent: 'center', paddingHorizontal: 24, marginBottom: 8 },
  rows: { marginHorizontal: 12, gap: ROW_GAP },
  row: {
    height: ROW,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    borderRadius: radius.md,
  },
  rowOn: { backgroundColor: color.sunk },
  rowLabel: { flex: 1, fontFamily: font.medium, fontSize: 16, lineHeight: 20 },
  soon: { fontSize: 11 },
  rowBar: {
    position: 'absolute',
    pointerEvents: 'none',
    top: 0,
    left: 0,
    width: 3,
    height: ROW_BAR,
    borderTopRightRadius: 2,
    borderBottomRightRadius: 2,
    backgroundColor: color.accent,
  },
});
