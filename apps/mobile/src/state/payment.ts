import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useState } from 'react';

import { type Payment, readPayment } from '../lib/addMoney';

// The payment by bank or card being waited for, one for each wallet (and one in test mode), kept on this device: it is
// still there when the page is opened again.

const keyOf = (address: string, test: boolean) => `osprey.payment.${test ? 'test.' : ''}${address.toLowerCase()}`;

/** The payment kept for this wallet (undefined while it is read), and how to change it (null forgets it). */
export function usePayment(address: string | undefined, test: boolean): [Payment | null | undefined, (p: Payment | null) => void] {
  const key = address && keyOf(address, test);
  const [read, setRead] = useState<{ key: string; payment: Payment | null } | null>(null);
  useEffect(() => {
    if (!key) return;
    let gone = false;
    void AsyncStorage.getItem(key)
      .catch(() => null)
      .then((kept) => {
        // A payment begun while this was read wins.
        if (!gone) setRead((now) => (now?.key === key ? now : { key, payment: readPayment(kept) }));
      });
    return () => {
      gone = true;
    };
  }, [key]);
  const keep = useCallback(
    (payment: Payment | null) => {
      if (!key) return;
      setRead({ key, payment });
      const saved = payment ? AsyncStorage.setItem(key, JSON.stringify(payment)) : AsyncStorage.removeItem(key);
      saved.catch(() => undefined);
    },
    [key],
  );
  return [read && read.key === key ? read.payment : undefined, keep];
}
