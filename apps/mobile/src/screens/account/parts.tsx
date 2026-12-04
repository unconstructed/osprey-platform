import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { SuccessMark } from '../../components/Celebrate';
import { useReducedMotion } from '../../hooks/motion';
import { text } from '../../theme';

// Shared bits of the Account forms: the drawn check that stands in for Save for a moment after it worked.

/** How long the check shows in the pinned bar before Save comes back. */
const SAVED_MS = 1800;

/** `saved` is true for a moment after `flash()`, then false again. */
export function useSavedFlash(): [boolean, () => void] {
  const reduced = useReducedMotion();
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(false), reduced ? SAVED_MS / 2 : SAVED_MS);
    return () => clearTimeout(t);
  }, [saved, reduced]);
  return [saved, useCallback(() => setSaved(true), [])];
}

/** In the pinned bar, in place of Save: the check draws itself in (with a light haptic) beside what was saved. */
export function SavedBar({ label }: { label: string }) {
  return (
    <View style={styles.saved} accessibilityLiveRegion="polite" aria-live="polite">
      <SuccessMark size={32} />
      <Text style={text.name}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  saved: { height: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12 },
});
