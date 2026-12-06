import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';

// The hints (the ⓘ buttons): on until the customer turns them off in Account. Kept on this device.

const KEY = 'osprey.hints';
let on = true;
let loaded = false;
let changed = false;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

function subscribe(listener: () => void) {
  if (!loaded) {
    loaded = true;
    AsyncStorage.getItem(KEY)
      .then((v) => {
        // A switch flipped while this was read wins.
        if (v === 'off' && !changed) {
          on = false;
          tell();
        }
      })
      .catch(() => undefined);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useHintsOn = () => useSyncExternalStore(subscribe, () => on, () => on);

export function setHintsOn(next: boolean) {
  changed = true;
  on = next;
  tell();
  AsyncStorage.setItem(KEY, next ? 'on' : 'off').catch(() => undefined);
}
