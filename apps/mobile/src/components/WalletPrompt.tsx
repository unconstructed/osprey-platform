import { useCallback, useEffect, useState } from 'react';
import { Animated, Platform, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useLoop } from '../hooks/motion';
import { useSession } from '../state/session';
import { color, size, text } from '../theme';
import type { Wallet } from '../wallet/types';
import { ProgressRing, SuccessMark } from './Celebrate';
import { Icon } from './Icon';
import { Button, Card, FoldAway, Skeleton, TextButton } from './ui';

// What shows in place of the wallet until the person is logged in and it exists:
// checking the login, the invitation to log in, the wallet being made, and a short
// "Wallet ready" once it is. Keep it mounted through the login (it draws nothing once
// the wallet is in), or that moment never shows.

// Only a backstop, for a login window that never shows: it normally ends sooner.
const OPENING_MS = 8000;
const SLOW_MS = 10_000;
const READY_MS = 1500;

/**
 * Log in, and whether the login window is opening: true from the press until the
 * window shows (or the status leaves 'out'). Once it shows, the press is done, so
 * closing the window without logging in leaves the button ready at once.
 */
export function useLogin(wallet: Wallet): { login: () => void; opening: boolean } {
  const [pressedAt, setPressedAt] = useState<number | null>(null);
  const shown = wallet.status === 'out' && wallet.windowOpen;
  if (pressedAt !== null && shown) setPressedAt(null);
  useEffect(() => {
    if (pressedAt === null) return;
    const id = setTimeout(() => setPressedAt(null), OPENING_MS);
    return () => clearTimeout(id);
  }, [pressedAt]);
  return {
    login: () => {
      if (wallet.status !== 'out') return;
      if (!wallet.windowOpen) setPressedAt(Date.now());
      wallet.login();
    },
    opening: wallet.status === 'out' && pressedAt !== null && !shown,
  };
}

/**
 * When the current login check started, for the whole app: not for each screen, so
 * opening another tab never starts the wait again. Null while nothing is being checked.
 */
let checkingSince: number | null = null;

function loginCheckStart(checking: boolean): number | null {
  if (!checking) checkingSince = null;
  else if (checkingSince === null) checkingSince = Date.now();
  return checkingSince;
}

/**
 * True once the login check has been running longer than usual (10 s), timed from when
 * it started, not from when this screen opened. So the balance (which says "Login is
 * slow") and the prompt (which offers a way forward) agree on every screen.
 */
export function useSlowLogin(wallet: Wallet): boolean {
  const since = loginCheckStart(wallet.status === 'loading');
  // The check this screen knows has been slow. Already slow on arrival: no wait at all.
  const [slowFor, setSlowFor] = useState<number | null>(() => (since !== null && Date.now() - since >= SLOW_MS ? since : null));
  useEffect(() => {
    if (since === null) return;
    const id = setTimeout(() => setSlowFor(since), Math.max(0, since + SLOW_MS - Date.now()));
    return () => clearTimeout(id);
  }, [since]);
  return since !== null && slowFor === since;
}

export function WalletPrompt({
  wallet,
  onUseDemo,
  showAction = true,
  style,
}: {
  wallet: Wallet;
  /** Switch to Demo, offered in Live when login can't happen here or is slow. Default: the session's switch. */
  onUseDemo?: () => void;
  /** False when the screen already has its own Log in button. */
  showAction?: boolean;
  /** On the card (put its margin here), so nothing is left behind once it's gone. */
  style?: StyleProp<ViewStyle>;
}) {
  const { login, opening } = useLogin(wallet);
  const slow = useSlowLogin(wallet);
  const { mode, setMode } = useSession();
  // Only a way forward while in Live: in Demo there's nothing to switch to.
  const toDemo = mode === 'live' ? (onUseDemo ?? (() => setMode('demo'))) : undefined;

  // A moment of "Wallet ready" when a login finishes here (not when one is restored).
  const [last, setLast] = useState(wallet.status);
  const [ready, setReady] = useState(false);
  if (last !== wallet.status) {
    setLast(wallet.status);
    setReady(wallet.status === 'in' && (last === 'out' || last === 'creating'));
  }
  const readyDone = useCallback(() => setReady(false), []);

  if (wallet.status === 'in') {
    if (!ready) return null;
    return (
      <FoldAway after={READY_MS} onDone={readyDone}>
        <Card padded style={style}>
          <View style={styles.row} aria-live="polite" accessibilityLiveRegion="polite">
            <SuccessMark size={40} />
            <Text style={[text.heading, styles.flex]}>Wallet ready on Base Sepolia</Text>
          </View>
        </Card>
      </FoldAway>
    );
  }

  return (
    <Card padded style={style}>
      {wallet.status === 'loading' ? (
        <Checking slow={slow} onUseDemo={toDemo} />
      ) : wallet.status === 'out' ? (
        <>
          <View style={styles.icon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
            <Icon name="account" size={48} strokeWidth={1} color={color.ink2} />
          </View>
          <Text style={[text.heading, styles.gap16]} accessibilityRole="header">
            Your own test wallet, made from your email
          </Text>
          <Text style={[text.body, styles.gap8, styles.prose]}>Log in with email. We make you a test wallet on Base Sepolia.</Text>
          {showAction ? (
            <Button label="Log in with email" variant="primary" onPress={login} loading={opening} fit style={styles.gap16} />
          ) : null}
        </>
      ) : wallet.status === 'creating' ? (
        <>
          <View style={styles.row}>
            <Turning />
            <Text style={[text.heading, styles.flex]}>Making your wallet</Text>
          </View>
          <Text style={[text.body, styles.gap8]}>This takes a few seconds.</Text>
          <Button label="Log out" variant="ghost" onPress={wallet.logout} fit style={styles.gap16} />
        </>
      ) : (
        <>
          <Text style={[text.body, styles.prose]}>{wallet.reason}</Text>
          {toDemo ? <Button label="Switch to Demo" variant="secondary" onPress={toDemo} fit style={styles.gap16} /> : null}
        </>
      )}
    </Card>
  );
}

/** Checking the login: the logged-in card's outline, then a way forward if it's slow. */
function Checking({ slow, onUseDemo }: { slow: boolean; onUseDemo?: () => void }) {
  const { reload } = useSession();

  if (!slow) {
    return (
      <View accessibilityLabel="Checking your login" accessibilityRole="progressbar" aria-busy>
        <Skeleton width={160} height={12} />
        <Skeleton width={280} height={16} style={[styles.gap16, styles.fitWidth]} />
        <Skeleton width="100%" height={48} radius={8} style={styles.gap16} />
      </View>
    );
  }
  return (
    <View aria-live="polite" accessibilityLiveRegion="polite">
      <Text style={text.name}>Login is taking longer than usual.</Text>
      <Text style={[text.body, styles.gap8]}>Check your connection, then try again.</Text>
      <View style={styles.actions}>
        {Platform.OS === 'web' ? (
          // An exception to spec section 8 (row 4, "Try again refetches without a reload"):
          // Privy has no restart, and remounting its provider would remount the prices, Demo
          // and session inside it just the same. So this reloads, and the session brings the
          // person back to the same tab, in Live or Demo.
          <Button label="Try again" variant="ghost" onPress={reload} fit />
        ) : null}
        {onUseDemo ? <TextButton label="Use Demo" onPress={onUseDemo} style={styles.useDemo} /> : null}
      </View>
    </View>
  );
}

/** A quarter ring turning, while the wallet is made. Still under reduced motion. */
function Turning() {
  const t = useLoop(1200, true);
  const rotate = t.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  return (
    <Animated.View style={{ transform: [{ rotate }] }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      <ProgressRing value={0.25} size={24} stroke={2.5} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  gap8: { marginTop: 8 },
  gap16: { marginTop: 16 },
  prose: { maxWidth: size.prose },
  icon: { opacity: 0.6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  flex: { flex: 1 },
  actions: { marginTop: 16, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 16 },
  useDemo: { marginHorizontal: 0 },
  fitWidth: { maxWidth: '100%' },
});
