import { StyleSheet, Text, View } from 'react-native';

import { color, font } from '../theme';
import { Icon, type IconName } from './Icon';

export const TAB_BAR_HEIGHT = 56;

const TABS: { label: string; icon: IconName }[] = [
  { label: 'Home', icon: 'home' },
  { label: 'Strategies', icon: 'strategies' },
  { label: 'Trade', icon: 'trade' },
  { label: 'Activity', icon: 'activity' },
  { label: 'Account', icon: 'account' },
];

/** Bottom tab bar. Only Home exists so far; the other tabs arrive with their screens. */
export function TabBar({ bottomInset }: { bottomInset: number }) {
  return (
    <View accessibilityRole="tablist" style={[styles.bar, { height: TAB_BAR_HEIGHT + bottomInset, paddingBottom: bottomInset }]}>
      {TABS.map((tab, i) => {
        const current = i === 0;
        const tint = current ? color.ink : color.ink2;
        return (
          <View key={tab.label} accessibilityRole="tab" accessibilityState={{ selected: current }} style={styles.tab}>
            {current ? <View style={styles.dot} /> : null}
            <Icon name={tab.icon} size={24} color={tint} />
            <Text style={[styles.label, { color: tint }]}>{tab.label}</Text>
          </View>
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
  dot: { position: 'absolute', top: 2, width: 4, height: 4, borderRadius: 2, backgroundColor: color.accent },
  label: { fontFamily: font.mono, fontSize: 10, lineHeight: 12, letterSpacing: 0.6, textTransform: 'uppercase' },
});
