import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AccountMode } from '@osprey/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Platform, type ScrollViewInstance } from 'react-native';

import type { Tab } from '../components/TabBar';
import type { Fill } from '../lib/paper';
import { parsePlace } from '../lib/place';
import type { RangeKey } from '../lib/ranges';
import type { EarnedStep } from '../lib/setup';
import { SIGNAL_CARD } from '../mock';
import { useWallet } from '../wallet/WalletProvider';
import { useDemo } from './demo';

// What the app shows, kept above the screens so switching tabs never loses it: the
// tab, Live or Demo, the chart range, the safety pause, the sample signal and its
// approval window, and Getting started. UI state only: no money moves here.

const SETUP_KEY = 'osprey.setup.v1';
const PLACE_KEY = 'osprey.place.v1';
const WINDOW_MS = SIGNAL_CARD.windowSecs * 1000;
const WEB = Platform.OS === 'web';

export type SignalState = 'waiting' | 'approved' | 'skipped' | 'expired';
export type SignalDecision = { state: SignalState; fill: Fill | null };
/** Where a screen should scroll to when it opens: Home's signal or its Getting started card. */
export type Focus = 'signal' | 'setup';

export type SetupState = {
  /** Steps done so far. They stay done, even after a Demo reset or a logout. */
  earned: EarnedStep[];
  /** The person has seen "You're set up" and the card is gone for good. */
  dismissed: boolean;
  /** False until the device has been read. */
  loaded: boolean;
  /** How many steps the card last showed as done, so it can animate the rest. Null until it first shows. */
  seen: number | null;
};

type Session = {
  mode: AccountMode;
  setMode: (mode: AccountMode) => void;

  tab: Tab;
  /** Open a tab, optionally scrolled to one of its sections. */
  navigate: (tab: Tab, focus?: Focus | null) => void;
  focus: Focus | null;
  clearFocus: () => void;
  /** The active screen's ScrollView attaches here, so tapping its tab again scrolls it to the top. */
  scrollRef: RefObject<ScrollViewInstance | null>;

  range: RangeKey;
  setRange: (range: RangeKey) => void;

  paused: boolean;
  togglePaused: () => void;

  /** The sample signal in the current mode. */
  signal: SignalDecision;
  /** Approve or skip in the current mode. Either one counts as reviewing a signal. */
  decide: (state: 'approved' | 'skipped', fill?: Fill | null) => void;
  /** Bring the signal back in the current mode, with a fresh approval window. */
  resetSignal: () => void;
  /** When the approval window ends (ms since 1970), or null while trading is paused. */
  expiresAt: number | null;
  /** Time left when the window was last paused or started (ms). See useSignalCountdown. */
  remainingMs: number;
  /** A signal is waiting in the current mode. */
  unread: boolean;

  setup: SetupState;
  earn: (step: EarnedStep) => void;
  dismissSetup: () => void;
  setSetupSeen: (n: number) => void;

  /** Demo trades counted when Activity was last open; null until the account loads. */
  seenFillCount: number | null;
  setSeenFillCount: (n: number) => void;

  /** Web: reload the page and come back to this tab, in Live or Demo. Does nothing on phones. */
  reload: () => void;
};

const SessionContext = createContext<Session | null>(null);

const WAITING: SignalDecision = { state: 'waiting', fill: null };
const STEPS: readonly EarnedStep[] = ['review', 'trade', 'login'];

type Clock = { paused: boolean; expiresAt: number | null; remainingMs: number };

/** A fresh approval window (still frozen if trading is paused). */
const restart = (c: Clock): Clock =>
  c.paused ? { paused: true, expiresAt: null, remainingMs: WINDOW_MS } : { paused: false, expiresAt: Date.now() + WINDOW_MS, remainingMs: WINDOW_MS };

/** Tabs a kept place may open (not the ones still to be built). */
const PLACE_TABS: readonly Tab[] = ['home', 'trade', 'activity', 'account'];

/** Web: the place kept by `reload`, read once and then forgotten, so a later reload starts fresh. */
function takePlace() {
  if (!WEB) return null;
  try {
    const raw = sessionStorage.getItem(PLACE_KEY);
    sessionStorage.removeItem(PLACE_KEY);
    return parsePlace(raw, PLACE_TABS);
  } catch {
    return null;
  }
}

function parseSetup(raw: string | null): { earned: EarnedStep[]; dismissed: boolean } {
  try {
    const v = raw ? (JSON.parse(raw) as { earned?: unknown; dismissed?: unknown }) : null;
    const earned = Array.isArray(v?.earned) ? STEPS.filter((s) => (v.earned as unknown[]).includes(s)) : [];
    return { earned, dismissed: v?.dismissed === true };
  } catch {
    return { earned: [], dismissed: false };
  }
}

const union = (a: readonly EarnedStep[], b: readonly EarnedStep[]) => STEPS.filter((s) => a.includes(s) || b.includes(s));

export function SessionProvider({ children }: { children: ReactNode }) {
  const [kept] = useState(takePlace);
  const [mode, setMode] = useState<AccountMode>(kept?.mode ?? 'demo');
  const [nav, setNav] = useState<{ tab: Tab; focus: Focus | null }>({ tab: kept?.tab ?? 'home', focus: null });
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const [range, setRange] = useState<RangeKey>('1D');
  const [seenFillCount, setSeenFillCount] = useState<number | null>(null);

  // --- The signal: one decision per mode, one shared approval window. ---
  const [decisions, setDecisions] = useState<Record<AccountMode, SignalDecision>>({ demo: WAITING, live: WAITING });
  const [clock, setClock] = useState<Clock>(() => ({ paused: false, expiresAt: Date.now() + WINDOW_MS, remainingMs: WINDOW_MS }));
  const anyWaiting = decisions.demo.state === 'waiting' || decisions.live.state === 'waiting';

  // When the window ends, whatever is still waiting expires.
  useEffect(() => {
    if (!anyWaiting || clock.expiresAt === null) return;
    const id = setTimeout(
      () =>
        setDecisions((d) => ({
          demo: d.demo.state === 'waiting' ? { state: 'expired', fill: null } : d.demo,
          live: d.live.state === 'waiting' ? { state: 'expired', fill: null } : d.live,
        })),
      Math.max(0, clock.expiresAt - Date.now()),
    );
    return () => clearTimeout(id);
  }, [anyWaiting, clock.expiresAt]);

  const togglePaused = useCallback(
    () =>
      setClock((c) =>
        c.paused
          ? { paused: false, expiresAt: Date.now() + c.remainingMs, remainingMs: c.remainingMs }
          : { paused: true, expiresAt: null, remainingMs: Math.max(0, (c.expiresAt ?? Date.now()) - Date.now()) },
      ),
    [],
  );

  // --- Getting started. ---
  const [earned, setEarned] = useState<EarnedStep[]>([]);
  const [dismissed, setDismissed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [seen, setSeen] = useState<number | null>(null);

  // The Demo decision belongs to one Demo account. When that account starts over (or
  // another stored one opens), its trade is gone, so the signal comes back with a fresh
  // window. The 'review' step stays earned.
  const { account } = useDemo();
  const demoId = account?.startedAt ?? null;
  const [decidedUnder, setDecidedUnder] = useState(demoId);
  if (demoId !== null && demoId !== decidedUnder) {
    setDecidedUnder(demoId);
    if (decidedUnder !== null) {
      setDecisions((d) => ({ ...d, demo: WAITING }));
      setClock(restart);
    }
  }

  // The first Demo trade and the first login count as soon as they happen.
  const wallet = useWallet();
  const traded = (account?.fills.length ?? 0) > 0;
  const loggedIn = wallet.status === 'in';
  if ((traded && !earned.includes('trade')) || (loggedIn && !earned.includes('login'))) {
    setEarned(union(earned, [...(traded ? (['trade'] as const) : []), ...(loggedIn ? (['login'] as const) : [])]));
  }

  const earn = useCallback((step: EarnedStep) => setEarned((e) => (e.includes(step) ? e : union(e, [step]))), []);

  // Read once. A device that can't be read starts from nothing; it's only progress.
  useEffect(() => {
    let alive = true;
    const done = (stored: { earned: EarnedStep[]; dismissed: boolean }) => {
      if (!alive) return;
      setEarned((e) => union(e, stored.earned));
      setDismissed((d) => d || stored.dismissed);
      setLoaded(true);
    };
    AsyncStorage.getItem(SETUP_KEY).then(
      (raw) => done(parseSetup(raw)),
      () => done({ earned: [], dismissed: false }),
    );
    return () => {
      alive = false;
    };
  }, []);

  // Save each change once the device has been read (never before: that could write
  // over progress it hasn't read yet). A save that fails is simply tried next time.
  const written = useRef<string | null>(null);
  useEffect(() => {
    if (!loaded) return;
    const raw = JSON.stringify({ earned, dismissed });
    if (raw === written.current) return;
    written.current = raw;
    AsyncStorage.setItem(SETUP_KEY, raw).catch(() => {
      written.current = null;
    });
  }, [earned, dismissed, loaded]);

  const decide = useCallback(
    (state: 'approved' | 'skipped', fill: Fill | null = null) => {
      setDecisions((d) => ({ ...d, [mode]: { state, fill } }));
      earn('review');
    },
    [mode, earn],
  );

  const resetSignal = useCallback(() => {
    setDecisions((d) => ({ ...d, [mode]: WAITING }));
    setClock(restart);
  }, [mode]);

  // Only the slow-login "Try again" reloads (see WalletPrompt). The tab and Live or Demo
  // survive it; a private window that can't store them just reloads.
  const reload = useCallback(() => {
    if (!WEB) return;
    try {
      sessionStorage.setItem(PLACE_KEY, JSON.stringify({ tab: nav.tab, mode }));
    } catch {
      // Nothing kept: the page opens on Home, in Demo.
    }
    window.location.reload();
  }, [nav.tab, mode]);

  const navigate = useCallback((tab: Tab, focus: Focus | null = null) => setNav({ tab, focus }), []);
  const clearFocus = useCallback(() => setNav((n) => (n.focus === null ? n : { ...n, focus: null })), []);
  const dismissSetup = useCallback(() => setDismissed(true), []);

  const signal = decisions[mode];
  const value = useMemo<Session>(
    () => ({
      mode,
      setMode,
      tab: nav.tab,
      navigate,
      focus: nav.focus,
      clearFocus,
      scrollRef,
      range,
      setRange,
      paused: clock.paused,
      togglePaused,
      signal,
      decide,
      resetSignal,
      expiresAt: clock.expiresAt,
      remainingMs: clock.remainingMs,
      unread: signal.state === 'waiting',
      setup: { earned, dismissed, loaded, seen },
      earn,
      dismissSetup,
      setSetupSeen: setSeen,
      seenFillCount,
      setSeenFillCount,
      reload,
    }),
    [mode, nav, navigate, clearFocus, range, clock, togglePaused, signal, decide, resetSignal, earned, dismissed, loaded, seen, earn, dismissSetup, seenFillCount, reload],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession needs a SessionProvider');
  return s;
}

/**
 * Seconds left to approve the signal in the current mode: frozen while trading is
 * paused, 0 once it's no longer waiting. Ticks once a second, only where it's used.
 */
export function useSignalCountdown(): number {
  const { signal, expiresAt, remainingMs } = useSession();
  const [now, setNow] = useState(() => Date.now());
  const running = signal.state === 'waiting' && expiresAt !== null;

  useEffect(() => {
    if (!running || expiresAt === null) return;
    // Wake just after each whole second of the time left, so the display never skips one.
    let id = setTimeout(function tick() {
      const t = Date.now();
      setNow(t);
      const left = expiresAt - t;
      if (left > 0) id = setTimeout(tick, (left % 1000 || 1000) + 4);
    }, 0);
    return () => clearTimeout(id);
  }, [running, expiresAt]);

  if (signal.state !== 'waiting') return 0;
  // remainingMs caps a stale clock (the first frame after a resume or a reset).
  const ms = expiresAt === null ? remainingMs : Math.min(remainingMs, expiresAt - now);
  return Math.max(0, Math.ceil(ms / 1000));
}
