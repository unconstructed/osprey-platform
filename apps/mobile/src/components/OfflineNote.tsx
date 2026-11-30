import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { invalidateAll } from '../api/hooks';
import { usePrices } from '../state/prices';
import { color, text } from '../theme';
import { Button, Card, Led } from './ui';

// The API stopped answering while the app was open: screens keep their last answers, so say plainly that they may
// be out of date and offer Retry. The shared price poll (every 15 s) notices first.

export const STALE_NOTE = 'What you see may be out of date.';

export function OfflineNote() {
  const { error } = usePrices();
  const [busy, setBusy] = useState(false);
  if (!error || error.status !== 0) return null;
  const retry = async () => {
    setBusy(true);
    await invalidateAll().finally(() => setBusy(false));
  };
  return (
    <Card padded style={styles.box}>
      <View style={styles.head} accessibilityRole="alert">
        <Led on tint={color.loss} />
        <Text style={text.label}>Offline</Text>
      </View>
      <Text style={[text.body, styles.gap8]}>{`${error.message} ${STALE_NOTE}`}</Text>
      <Button label="Retry" variant="secondary" onPress={() => void retry()} loading={busy} style={styles.gap8} />
    </Card>
  );
}

const styles = StyleSheet.create({
  box: { marginTop: 16 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  gap8: { marginTop: 8 },
});
