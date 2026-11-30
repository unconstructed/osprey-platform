import { StyleSheet, Text, View } from 'react-native';

import { useNav } from '../nav/nav';
import { color, text } from '../theme';
import { Button, Led } from './ui';

/** Said under a list when something set to Auto-trade can't trade for want of the auto-trading permission. */
export function PermissionWarning({ style }: { style?: object }) {
  const { push } = useNav();
  return (
    <View style={[styles.box, style]} accessibilityRole="alert">
      <View style={styles.warn}>
        <Led on tint={color.mustard} still />
        <Text style={[text.body, styles.text]}>
          Something here is set to Auto-trade, and the auto-trading permission doesn&apos;t cover it, so its trades are
          blocked. Turn the permission on, or switch it to Approve each trade.
        </Text>
      </View>
      <Button label="Turn on the auto-trading permission" variant="ghost" onPress={() => push({ name: 'permission' })} style={styles.gap8} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { marginTop: 8 },
  // The same note as "above your level" on a strategy.
  warn: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, padding: 12, borderRadius: 8, backgroundColor: 'rgba(226,174,54,0.16)', borderWidth: 1, borderColor: color.mustard },
  text: { flex: 1, color: color.ink, fontSize: 14, lineHeight: 20 },
  gap8: { marginTop: 8 },
});
