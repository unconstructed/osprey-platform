import { Pressable, StyleSheet, Text, View } from 'react-native';

import { TABS as ALL_TABS, type Tab } from '../nav/stack';
import { color, font } from '../theme';
import { Icon, type IconName } from './Icon';

export const TAB_BAR_HEIGHT = 56;

export type { Tab };

const TABS: { tab: Tab; label: string; icon: IconName }[] = [
  { tab: 'home', label: 'Home', icon: 'home' },
  { tab: 'strategies', label: 'Strategies', icon: 'strategies' },
  { tab: 'trade', label: 'Trade', icon: 'trade' },
  { tab: 'activity', label: 'Activity', icon: 'activity' },
  { tab: 'account', label: 'Account', icon: 'account' },
];

/** Bottom tab bar. Tabs not in `ready` are dimmed and can't be tapped (all are ready by default). */
export function TabBar({
  bottomInset,
  current,
  ready = ALL_TABS,
  onSelect,
}: {
  bottomInset: number;
  current: Tab;
  ready?: readonly Tab[];
  onSelect: (tab: Tab) => void;
}) {
  return (
    <View accessibilityRole="tablist" style={[styles.bar, { height: TAB_BAR_HEIGHT + bottomInset, paddingBottom: bottomInset }]}>
      {TABS.map(({ tab, label, icon }) => {
        const selected = tab === current;
        const enabled = ready.includes(tab);
        const tint = selected ? color.ink : color.ink2;
        return (
          <Pressable
            key={tab}
            onPress={() => onSelect(tab)}
            disabled={!enabled}
            accessibilityRole="tab"
            accessibilityState={{ selected, disabled: !enabled }}
            style={[styles.tab, !enabled && styles.later]}
          >
            {selected ? <View style={styles.dot} /> : null}
            <Icon name={icon} size={24} color={tint} />
            <Text style={[styles.label, { color: tint }]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    paddingHorizontal: 4,
    backgroundColor: color.tabBar,
    borderTopWidth: 1,
    borderTopColor: color.line,
  },
  tab: { flex: 1, height: TAB_BAR_HEIGHT, alignItems: 'center', justifyContent: 'center', gap: 4 },
  later: { opacity: 0.35 },
  dot: { position: 'absolute', top: 2, width: 4, height: 4, borderRadius: 2, backgroundColor: color.accent },
  label: { fontFamily: font.mono, fontSize: 10, lineHeight: 12, letterSpacing: 0.6, textTransform: 'uppercase' },
});
