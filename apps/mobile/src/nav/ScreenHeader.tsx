import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Icon } from '../components/Icon';
import { color, text } from '../theme';
import { useNav } from './nav';

/** The top of a pushed screen: a back arrow and the screen's title, with an optional thing on the right. */
export function ScreenHeader({ title, right }: { title: string; right?: ReactNode }) {
  const { back } = useNav();
  return (
    <View style={styles.bar}>
      <Pressable onPress={back} style={styles.back} accessibilityRole="button" accessibilityLabel="Back">
        <Icon name="back" color={color.ink} />
      </Pressable>
      <Text style={[text.heading, styles.title]} numberOfLines={1} accessibilityRole="header">
        {title}
      </Text>
      {right}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { height: 48, flexDirection: 'row', alignItems: 'center', gap: 12 },
  back: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { flex: 1 },
});
