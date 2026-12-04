import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Platform, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useLayout } from '../hooks/layout';
import { NATIVE_DRIVER, useReducedMotion } from '../hooks/motion';
import { color, duration, ease, font, radius, shadow, z } from '../theme';
import { Icon } from './Icon';
import { Tap, TextButton } from './ui';

// One short message at a time: top centre on phones (clear of the tab bar and pinned
// buttons, and below the shell's prices pill while it shows), bottom right on wider
// screens. A new toast replaces the current one.
// A toast can't show above an open Sheet (it is its own window on phones), so while
// one is open toasts wait, and the latest shows, with its full time, once it has gone.

export type ToastSpec = {
  text: string;
  tone?: 'success' | 'error' | 'info';
  action?: { label: string; onPress: () => void };
};

export type ToastTone = NonNullable<ToastSpec['tone']>;

type ToastApi = {
  /** `show('Saved', 'success')`, or a spec with an action. Errors stay 6 s, the rest 3.5 s. */
  show: (t: ToastSpec | string, tone?: ToastTone) => void;
  hide: () => void;
  /** Toasts wait until this is let go (a Sheet holds them while it is on screen). Returns the release. */
  hold: () => () => void;
  /** Phones: the lowest point of what the shell shows at the top (the prices pill), so a toast sits under it. 0: nothing there. */
  setTopClear: (y: number) => void;
};

// Without a provider (tests, previews) toasts do nothing rather than crash.
const ToastContext = createContext<ToastApi>({
  show: () => undefined,
  hide: () => undefined,
  hold: () => () => undefined,
  setTopClear: () => undefined,
});

type Shown = ToastSpec & { id: number };

let nextId = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Shown | null>(null);
  // Open sheets. A toast waits while there are any: its timer starts when it shows.
  const [holds, setHolds] = useState(0);
  const [topClear, setTopClear] = useState(0);
  const api = useMemo<ToastApi>(
    () => ({
      show: (t, tone) => setToast({ ...(typeof t === 'string' ? { text: t, tone: tone ?? 'info' } : t), id: nextId++ }),
      hide: () => setToast(null),
      hold: () => {
        setHolds((n) => n + 1);
        let held = true;
        return () => {
          if (!held) return;
          held = false;
          setHolds((n) => n - 1);
        };
      },
      setTopClear,
    }),
    [],
  );
  return (
    <ToastContext.Provider value={api}>
      {children}
      <ToastHost toast={holds > 0 ? null : toast} onHide={api.hide} topClear={topClear} />
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);

function ToastHost({ toast, onHide, topClear }: { toast: Shown | null; onHide: () => void; topClear: number }) {
  const layout = useLayout();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const phone = layout.kind === 'phone';

  // The last toast stays on screen while it animates out. The current one always wins,
  // so a late clean-up can never hide a toast that was just shown.
  const [last, setLast] = useState<Shown | null>(toast);
  if (toast && toast !== last) setLast(toast);
  const shown = toast ?? last;

  const [t] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (toast) {
      t.setValue(0);
      const a = Animated.timing(t, { toValue: 1, duration: reduced ? duration.reduced : duration.in, easing: ease.outExpo, useNativeDriver: NATIVE_DRIVER });
      a.start();
      // VoiceOver has no live regions; TalkBack and the web read the live region below.
      if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(toast.text);
      const ms = toast.tone === 'error' ? duration.toastError : duration.toast;
      const id = setTimeout(onHide, ms);
      return () => {
        a.stop();
        clearTimeout(id);
      };
    }
    const a = Animated.timing(t, { toValue: 0, duration: reduced ? duration.reduced : duration.out, easing: ease.inSnappy, useNativeDriver: NATIVE_DRIVER });
    a.start(({ finished }) => {
      if (finished) setLast(null);
    });
    return () => a.stop();
  }, [toast, reduced, t, onHide]);

  if (!shown) return null;
  const error = shown.tone === 'error';
  // On narrow phones an action beside the text leaves it too little room: put it underneath.
  const stack = !!shown.action && layout.width < 360;
  const from = phone ? -12 : 12;
  const motion = reduced ? { opacity: t } : { opacity: t, transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [from, 0] }) }] };
  const place = phone
    ? // 8 under the prices pill while it shows, so two messages never touch.
      { top: Math.max(insets.top + 12, topClear > 0 ? topClear + 8 : 0), alignSelf: 'center' as const, width: Math.min(398, layout.width - 32) }
    : { bottom: 24 + insets.bottom, right: 24, width: 360 };

  return (
    <View pointerEvents="box-none" style={styles.host}>
      <Animated.View
        role={error ? 'alert' : 'status'}
        aria-live={error ? 'assertive' : 'polite'}
        accessibilityLiveRegion={error ? 'assertive' : 'polite'}
        style={[styles.toast, stack && styles.toastStack, place, motion]}
      >
        <Tap
          feedback="highlight"
          onPress={onHide}
          accessibilityRole="button"
          accessibilityHint="Dismisses the message"
          dark
          style={[styles.body, stack ? styles.bodyStack : styles.bodyRow]}
        >
          {shown.tone === 'success' ? <Icon name="check" color={color.onDisplay} /> : null}
          {error ? <Icon name="alert" color={color.onDisplay} /> : null}
          {/* An error is the one message people need whole, so it never gets cut off. */}
          <Text style={styles.text} numberOfLines={error ? undefined : 2}>
            {shown.text}
          </Text>
        </Tap>
        {shown.action ? (
          <TextButton
            label={shown.action.label}
            tone="onDisplay"
            onPress={() => {
              // Hide first, so a toast the action shows (a retry that fails again) stays up.
              onHide();
              shown.action?.onPress();
            }}
            style={[styles.action, stack && styles.actionStack]}
          />
        ) : null}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: z.toast },
  toast: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: radius.md,
    backgroundColor: color.ink,
    boxShadow: shadow.toast,
  },
  toastStack: { flexDirection: 'column', alignItems: 'stretch' },
  // Covers the toast's whole height (a 48 pt target on a one-line toast) and reaches 8
  // into its side padding, so the pressed wash has room around the text.
  body: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginVertical: -12,
    marginLeft: -8,
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderRadius: radius.sm,
  },
  bodyRow: { flex: 1 },
  // Stops at its own padding, so 8 stays clear above the action underneath.
  bodyStack: { marginBottom: 0 },
  text: { flex: 1, fontFamily: font.regular, fontSize: 16, lineHeight: 24, color: color.onDisplay },
  action: { marginRight: -8, marginLeft: 0 },
  actionStack: { alignSelf: 'flex-end', marginBottom: -8 },
});
