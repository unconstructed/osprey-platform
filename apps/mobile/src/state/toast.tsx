import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { TAB_BAR_HEIGHT } from '../components/TabBar';
import { color, font } from '../theme';

// One short message at a time, just above the tab bar. Tap to dismiss; it also goes by itself.

export type ToastTone = 'info' | 'error';
type Toast = { id: number; message: string; tone: ToastTone };
export type ToastApi = { show: (message: string, tone?: ToastTone) => void };

const ToastContext = createContext<ToastApi>({ show: () => undefined });

export function ToastProvider({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<Toast | null>(null);
  const show = useCallback((message: string, tone: ToastTone = 'info') => setToast({ id: Date.now(), message, tone }), []);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), toast.tone === 'error' ? 6000 : 3500);
    return () => clearTimeout(id);
  }, [toast]);

  const api = useMemo(() => ({ show }), [show]);
  return (
    <ToastContext.Provider value={api}>
      {children}
      {toast ? (
        <Pressable
          key={toast.id}
          onPress={() => setToast(null)}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={[styles.toast, toast.tone === 'error' && styles.error, { bottom: TAB_BAR_HEIGHT + insets.bottom + 8 }]}
        >
          <Text style={styles.text}>{toast.message}</Text>
        </Pressable>
      ) : null}
    </ToastContext.Provider>
  );
}

/** `useToast().show('Saved')`, or `show(message, 'error')`. */
export const useToast = () => useContext(ToastContext);

const styles = StyleSheet.create({
  toast: {
    position: 'absolute',
    left: 16,
    right: 16,
    minHeight: 48,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 8,
    justifyContent: 'center',
    backgroundColor: color.ink,
    boxShadow: '0 4px 16px rgba(26,26,24,0.18)',
  },
  error: { backgroundColor: color.loss },
  text: { fontFamily: font.regular, fontSize: 16, lineHeight: 20, color: color.onDisplay },
});
