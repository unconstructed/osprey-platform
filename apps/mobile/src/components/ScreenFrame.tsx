import type { ReactNode } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useNav } from '../nav/nav';
import { ScreenHeader } from '../nav/ScreenHeader';
import { AppBar } from './AppBar';
import { Footer } from './Footer';
import { OfflineNote } from './OfflineNote';
import { TAB_BAR_HEIGHT } from './TabBar';

/**
 * A plain screen that scrolls: the app bar on a tab's first screen, a back arrow and `title` on a pushed one,
 * then its sections and the footer. Home has its own frame, with the orrery.
 */
export function ScreenFrame({
  title,
  children,
  headerRight,
  footer = true,
}: {
  title: string;
  children: ReactNode;
  /** Something on the right of a pushed screen's header. */
  headerRight?: ReactNode;
  footer?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const { canGoBack } = useNav();
  return (
    <ScrollView
      style={styles.fill}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 8, paddingBottom: TAB_BAR_HEIGHT + insets.bottom + 16 }]}
    >
      {canGoBack ? <ScreenHeader title={title} right={headerRight} /> : <AppBar />}
      <OfflineNote />
      {children}
      {footer ? <Footer screen={title} /> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: 16 },
});
