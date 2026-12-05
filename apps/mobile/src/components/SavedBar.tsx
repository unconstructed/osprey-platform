import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { useReducedMotion } from '../hooks/motion';
import { text } from '../theme';
import { SuccessMark } from './Celebrate';
import { Appear, Button } from './ui';

// The drawn check that stands in for a pinned Save for a moment after it worked. Forms that stay on screen after a
// save use this, not a toast; forms that go back after a save use the toast.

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

/** Narrower than this, Undo and Save stack, so "Undo changes" is never cut off. */
const STACK_BELOW = 380;

/**
 * Pinned Undo and Save for a form that stays on screen: side by side (Save the wider, 1 : 1.618), stacked full
 * width on narrow phones with Save nearest the thumb. Under them, why Save is off.
 */
export function UndoSaveBar({ onUndo, onSave, busy, problem }: { onUndo: () => void; onSave: () => void; busy: boolean; problem: string | null }) {
  const { width } = useWindowDimensions();
  const stack = width < STACK_BELOW;
  return (
    <Appear>
      <View style={stack ? styles.stack : styles.row}>
        <Button label="Undo changes" variant="secondary" onPress={onUndo} style={stack ? undefined : styles.undo} />
        <Button
          label="Save changes"
          variant="primary"
          onPress={onSave}
          loading={busy}
          disabled={problem !== null}
          accessibilityLabel={problem ? `Save changes. ${problem}` : undefined}
          style={stack ? undefined : styles.save}
        />
      </View>
      {problem ? <Text style={[text.fine, styles.reason]}>{problem}</Text> : null}
    </Appear>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8 },
  stack: { gap: 8 },
  undo: { flex: 1 },
  save: { flex: 1.618 },
  reason: { marginTop: 8 },
  saved: { height: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12 },
});
