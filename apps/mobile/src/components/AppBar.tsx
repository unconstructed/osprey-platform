import { StyleSheet, Text, View } from 'react-native';

import type { CryptoBook } from '../api/client';
import { useInbox, useRealBookWaiting } from '../api/hooks';
import { PAPER_BAR, paperBarDetail, realBarDetail, realWaitingText, REAL_BAR, SIDES } from '../lib/realMoney';
import { landOn, useNav } from '../nav/nav';
import type { Route } from '../nav/routes';
import { useSession, type Side } from '../state/session';
import { color, font, radius, size } from '../theme';
import { Icon } from './Icon';
import { Segmented, Tap } from './ui';

/** The orange mark: a dot in a thin ink ring (the logo, the one decorative orange). */
export function Mark({ size: d = 12 }: { size?: number }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={[styles.mark, { width: d, height: d, borderRadius: d / 2 }]}
    />
  );
}

/** The mark and "osprey". */
export function Wordmark() {
  return (
    <View style={styles.wordmark} accessibilityRole="header" accessibilityLabel="Osprey">
      <Mark />
      <Text style={styles.wordmarkText}>osprey</Text>
    </View>
  );
}

/** Opens a page on the side it is about, switching the app to that side first. The server may refuse it (a toast says
 * why), and then nothing opens. `at`: which crypto book, when the page is about one. `keep`: Back returns to this page,
 * which both sides have. The paper account has one book for both sides, so there it just opens. */
export function useOpenOnSide(): (route: Route, on: Side, at?: CryptoBook, keep?: boolean) => Promise<void> {
  const { side, setSide, cryptoBook, paper } = useSession();
  const { push, tab, route: here } = useNav();
  return async (route, on, at = cryptoBook, keep = false) => {
    if (paper || (on === side && (on === 'stocks' || at === cryptoBook))) return push(route);
    landOn({ tab, route, under: keep ? here : undefined });
    if (!(await setSide(on, at))) landOn(null);
  };
}

const PLACES = [
  { value: 'real', label: 'Osprey wallet' },
  { value: 'coinbase', label: 'Coinbase' },
] as const;
/** Three on a phone: "Osprey wallet" doesn't fit. */
const THREE = [{ value: 'real', label: 'Wallet' }, PLACES[1], { value: 'stocks', label: 'Stocks' }] as const;

/** On a page whose setting or messages each side has its own of: whose they are, and the other side's. Nothing where
 * there is one for both (the paper account) or only one side. Crypto in your own Coinbase has its own too.
 * `cryptoOnly`: the page isn't about stocks. */
export function SidePicker({ cryptoOnly = false }: { cryptoOnly?: boolean }) {
  const { side, realCrypto, paper, coinbase, cryptoBook } = useSession();
  const { route } = useNav();
  const openOnSide = useOpenOnSide();
  if (!realCrypto || paper) return null;
  if (coinbase) {
    return (
      <Segmented
        options={cryptoOnly ? PLACES : THREE}
        value={side === 'stocks' ? 'stocks' : cryptoBook}
        onChange={(v) => void (v === 'stocks' ? openOnSide(route, 'stocks') : openOnSide(route, 'crypto', v))}
        accessibilityLabel={cryptoOnly ? 'Osprey wallet or Coinbase' : 'Osprey wallet, Coinbase or stocks'}
        shape="pill"
        style={styles.picker}
      />
    );
  }
  if (cryptoOnly) return null;
  return <Segmented options={SIDES} value={side} onChange={(s) => void openOnSide(route, s)} accessibilityLabel="Crypto or stocks" shape="pill" style={styles.picker} />;
}

/** Crypto or Stocks, for whoever may trade real crypto and for everyone in the paper account: an ink thumb that slides,
 * with a tick you can feel. While Stocks shows, a red dot on Crypto says something waits there (an unread message or a trade to approve). */
export function SideSwitch() {
  const { side, setSide, realCrypto, paper } = useSession();
  const waiting = realWaitingText(useRealBookWaiting(realCrypto && !paper && side !== 'crypto'));
  if (!realCrypto && !paper) return null;
  return (
    <View>
      <Segmented
        options={SIDES}
        value={side}
        onChange={(s) => void setSide(s)}
        accessibilityLabel={waiting ? `Crypto or stocks. Crypto needs you: ${waiting}` : 'Crypto or stocks'}
        shape="pill"
        style={styles.side}
      />
      {waiting ? <View testID="real-waiting-dot" style={styles.realDot} /> : null}
    </View>
  );
}

/** The money bar's height with the gap above it: the offline pill (App.tsx) sits below it, never on it. */
export const MONEY_BAR_HEIGHT = 36;

/** Under the top bar of every screen: a red bar that says this is real money and where it is, or a mustard one in the
 * paper account, with the way back to real money. `bothSides`: the page is about both, whichever side shows. */
export function MoneyBar({ bothSides = false }: { bothSides?: boolean }) {
  const { side, setSide, cryptoBook, coinbase, realCrypto, paper, setPaper } = useSession();
  if (paper) {
    return (
      <View style={[styles.real, styles.paper]}>
        <Text style={[styles.realText, styles.paperText]} accessibilityRole="header" accessibilityLabel={`${PAPER_BAR}: ${paperBarDetail(side)}`}>
          {PAPER_BAR}
        </Text>
        <Tap onPress={() => void setPaper(false)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Go to real money" style={styles.back}>
          <Text style={[styles.realDetail, styles.paperText, styles.backText]}>Go to real money</Text>
        </Tap>
      </View>
    );
  }
  const detail = bothSides && realCrypto ? 'Crypto and stocks' : realBarDetail(side, cryptoBook);
  const other = cryptoBook === 'coinbase' ? 'real' : 'coinbase';
  return (
    <View style={styles.real} accessibilityRole="header" accessibilityLabel={`Real money: ${detail}`}>
      <Text style={styles.realText}>{REAL_BAR}</Text>
      <Text style={styles.realDetail} numberOfLines={1}>
        {detail}
      </Text>
      {!bothSides && side === 'crypto' && (coinbase || cryptoBook === 'coinbase') ? (
        <Tap onPress={() => void setSide('crypto', other)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Go to ${realBarDetail('crypto', other)}`} style={styles.back}>
          <Text style={[styles.realDetail, styles.backText]}>Switch</Text>
        </Tap>
      ) : null}
    </View>
  );
}

/** The inbox bell. Its ink dot shows while something is unread (a notice, so ink, not orange). */
export function Bell() {
  const { push } = useNav();
  const inbox = useInbox();
  const unread = inbox.data?.filter((m) => !m.read).length ?? 0;
  return (
    <Tap
      onPress={() => push({ name: 'inbox' })}
      hitSlop={2}
      accessibilityRole="button"
      accessibilityLabel={unread > 0 ? `Inbox, ${unread} unread` : 'Inbox'}
      hoverOverlay={color.hoverWash}
      style={styles.bell}
    >
      <Icon name="bell" color={color.ink} />
      {unread > 0 ? <View style={styles.badge} /> : null}
    </Tap>
  );
}

/** The top bar of every first screen: wordmark, Crypto/Stocks (where there are both, and not on a page about both), and
 * the inbox bell with its unread dot. */
export function AppBar({ bothSides = false }: { bothSides?: boolean }) {
  return (
    <View style={styles.bar}>
      <Wordmark />
      <View style={styles.right}>
        {bothSides ? null : <SideSwitch />}
        <Bell />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { height: size.appBar, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  wordmark: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  mark: { backgroundColor: color.accent, boxShadow: `0 0 0 1.5px ${color.ink}` },
  wordmarkText: { fontFamily: font.monoMedium, fontSize: 16, lineHeight: 20, letterSpacing: -0.32, color: color.ink },
  right: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  side: { width: 152 },
  picker: { marginTop: 16 },
  real: {
    marginTop: 4,
    minHeight: 32,
    paddingHorizontal: 12,
    borderRadius: radius.sm,
    backgroundColor: color.danger,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  paper: { backgroundColor: color.mustard },
  paperText: { color: color.ink },
  back: { minHeight: 32, justifyContent: 'center' },
  backText: { textDecorationLine: 'underline' },
  realText: { fontFamily: font.monoMedium, fontSize: 12, lineHeight: 16, letterSpacing: 0.96, textTransform: 'uppercase', color: color.onDanger },
  realDetail: { flexShrink: 1, fontFamily: font.mono, fontSize: 11, lineHeight: 16, color: color.onDanger },
  bell: {
    width: 44,
    height: 44,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
    // Keeps the hover wash inside the circle.
    overflow: 'hidden',
  },
  realDot: {
    position: 'absolute',
    top: 2,
    left: 10,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: color.danger,
    boxShadow: `0 0 0 2px ${color.surface}`,
  },
  badge: {
    position: 'absolute',
    top: 12,
    right: 12,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: color.ink,
    boxShadow: `0 0 0 2px ${color.surface}`,
  },
});
