import type { AccountMode } from '@osprey/shared';
import type { ReactNode } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppBar } from './AppBar';
import { Footer } from './Footer';
import { TAB_BAR_HEIGHT } from './TabBar';

/** A plain screen: the app bar, its sections, the footer. Home has its own, with the orrery. */
export function ScreenFrame({
  name,
  mode,
  onModeChange,
  children,
}: {
  name: string;
  mode: AccountMode;
  onModeChange: (mode: AccountMode) => void;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      style={styles.fill}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 8, paddingBottom: TAB_BAR_HEIGHT + insets.bottom }]}
    >
      <AppBar mode={mode} onModeChange={onModeChange} unread={false} />
      {children}
      <Footer screen={name} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: 16 },
});
