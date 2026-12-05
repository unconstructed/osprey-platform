import type { Coin } from '@osprey/shared';
import { Easing, StyleSheet } from 'react-native';

// The Orrery direction from docs/design/orrery-home-directions.html: printed
// paper with vellum cards, an 8-pt grid, a x1.25 type scale
// (10 13 16 20 25 31 39 49), nested radius (outer = inner + padding),
// 48 pt touch targets, and orange only for "act" or "live".

const palette = {
  page: '#DCD9D2', // around the app's phone column on wide web screens
  paper: '#ECEAE4',
  surface: '#F6F5F1',
  sunk: '#E3E0D9',
  line: '#D6D3CB',
  ink: '#1A1A18',
  ink2: '#5E5C56',
  display: '#1C1C1A',
  onDisplay: '#EDEBE5',
  onDisplay2: '#9C998F',
  accent: '#F4581C',
  accentInk: '#1A1A18',
  sage: '#8DA7A1',
  mustard: '#E2AE36',
  graphite: '#2E2E2B',
  loss: '#B5410F',
  gain: '#1A1A18',
  vellum: 'rgba(246,245,241,0.82)',
  cardBorder: 'rgba(214,211,203,0.9)',
  tabBar: 'rgba(246,245,241,0.95)', // the design's 0.86 relies on a backdrop blur phones don't get
  chartDim: '#9C998F',
  chartLit: '#CFCBC1',
  chartLine: '#EDEBE5',
} as const;

/**
 * The palette plus semantic names (canvas, surface, elevated, borders, text, accent,
 * status), all filled from the Orrery colours. New screens use the semantic names;
 * the original keys keep working. Washes are tints of existing colours, not new hues.
 */
export const color = {
  ...palette,
  canvas: palette.paper,
  elevated: palette.sunk,
  borderSubtle: palette.line,
  /** 3:1 or better on paper and surface, for borders people act on. */
  borderStrong: palette.ink2,
  textPrimary: palette.ink,
  textSecondary: palette.ink2,
  textMuted: palette.ink2,
  onAccent: palette.accentInk,
  /** The accent at about 90% brightness. */
  accentPressed: '#DC4F19',
  success: palette.ink,
  warning: palette.mustard,
  danger: palette.loss,
  onDanger: palette.onDisplay,
  /** Behind sheets and modals: ink at 50%, not black. */
  scrim: 'rgba(26,26,24,0.5)',
  skeleton: '#D6D3CB',
  skeletonDark: 'rgba(156,153,143,0.25)',
  inkWash: 'rgba(26,26,24,0.06)',
  lossWash: 'rgba(181,65,15,0.12)',
  /** Mustard at 16%: behind an "above your level" warning, with ink words on it. */
  mustardWash: 'rgba(226,174,54,0.16)',
  /** Sunk at 60%: the hover tint for rows and text buttons. */
  hoverWash: 'rgba(227,224,217,0.6)',
  /** Sunk at 0%, so a highlight can fade in from nothing. */
  sunkClear: 'rgba(227,224,217,0)',
  onDisplayWash: 'rgba(237,235,229,0.12)',
  /** A stronger light wash, so pressing on a dark surface looks different from hovering. */
  onDisplayPress: 'rgba(237,235,229,0.2)',
  onDisplayClear: 'rgba(237,235,229,0)',
  /** Surface at 98%: bars on phones, which get no backdrop blur. */
  tabBarSolid: 'rgba(246,245,241,0.98)',
  /** Surface at 86%: the frosted bars where there is a real backdrop blur (iOS, web). */
  glass: 'rgba(246,245,241,0.86)',
} as const;

const FIXED_TINT: Partial<Record<Coin, string>> = { BTC: color.accent, ETH: color.sage, USDC: color.graphite };
// The two greys keep the paper's warm undertone (OKLCH hue 85-110, chroma 0.015 or less).
const EXTRA_TINTS = [color.mustard, color.ink2, color.chartDim, '#B6B3AA', '#747169'];

/**
 * Each coin's colour in the allocation bar, the legend and the orrery. BTC, ETH and
 * cash keep theirs; other coins take the next free tint, in the order given.
 */
export function coinTints(coins: readonly Coin[]): Partial<Record<Coin, string>> {
  const out: Partial<Record<Coin, string>> = {};
  let next = 0;
  for (const c of coins) out[c] = FIXED_TINT[c] ?? EXTRA_TINTS[next++ % EXTRA_TINTS.length];
  return out;
}

export const radius = { card: 24, inner: 8, key: 12, sm: 8, md: 12, lg: 20, full: 999 } as const;

/** Layers, lowest first. */
export const z = { canvas: 0, card: 10, sticky: 10, nav: 20, popover: 30, overlay: 40, toast: 50 } as const;

/** Curves: things arrive fast and settle (outExpo), leave quickly (inSnappy), or pop a little (overshoot). */
export const ease = {
  outExpo: Easing.bezier(0.22, 1, 0.36, 1),
  inSnappy: Easing.bezier(0.4, 0, 1, 1),
  overshoot: Easing.bezier(0.34, 1.56, 0.64, 1),
  inOut: Easing.inOut(Easing.ease),
};

/** Milliseconds. Exits run about 30% faster than entrances. */
export const duration = {
  press: 60,
  release: 150,
  hover: 150,
  toggle: 150,
  in: 250,
  out: 180,
  check: 300,
  tween: 600,
  flash: 700,
  pulse: 1500,
  staggerStep: 25,
  staggerMax: 250,
  reduced: 100,
  toast: 3500,
  toastError: 6000,
} as const;

/** Window widths where the tablet rail and the desktop sidebar take over. */
export const bp = { tablet: 768, desktop: 1024 } as const;

export const size = {
  /** The app's column on wide web screens (desktop is on hold). */
  appColumn: 480,
  tabBar: 60,
  rail: 72,
  sidebar: 240,
  appBar: 48,
  /** The glass top bar under the status bar: 8 above the app bar, the bar, 8 below. */
  glassTop: 64,
  /** The soft "focus" bands just inside the glass bars, where content goes soft and pale. */
  focusTop: 64,
  focusBottom: 80,
  header: 64,
  drawer: 480,
  modal: 440,
  container: 1280,
  prose: 560,
  target: 48,
  minTarget: 44,
} as const;

/** The keyboard focus ring on the web: 2 px, 2 px clear of the edge. */
export const focusRing = { width: 2, offset: 2, color: palette.ink, onDark: palette.onDisplay } as const;

export const shadow = {
  /** The design's hairline inside sunk tracks. */
  inset: 'inset 0 0 0 1px rgba(26,26,24,0.06)',
  key: '0 1px 0 rgba(26,26,24,0.08)',
  drawer: '0 0 48px rgba(26,26,24,0.16)',
  modal: '0 16px 48px rgba(26,26,24,0.2)',
  toast: '0 8px 24px rgba(26,26,24,0.24)',
  /** The dark display card's lit top edge: onDisplay at 8%, never pure white. */
  displayEdge: 'inset 0 1px 0 rgba(237,235,229,0.08)',
} as const;

/** Soft glow for live status lights (75% of the colour). */
export const glow = (hex: string) => `0 0 8px ${hex}BF`;

export const font = {
  light: 'InterTight_300Light',
  regular: 'InterTight_400Regular',
  medium: 'InterTight_500Medium',
  mono: 'DMMono_400Regular',
  monoMedium: 'DMMono_500Medium',
} as const;

// Letter spacing is in em in the design; React Native wants points (size x em).
// Nothing goes below 11 pt except the tab labels (10).
export const text = StyleSheet.create({
  label: { fontFamily: font.mono, fontSize: 11, lineHeight: 16, letterSpacing: 0.88, textTransform: 'uppercase', color: color.ink2 },
  labelStrong: { fontFamily: font.monoMedium, color: color.ink },
  body: { fontFamily: font.regular, fontSize: 16, lineHeight: 24, color: color.ink2 },
  title: { fontFamily: font.medium, fontSize: 25, lineHeight: 32, letterSpacing: -0.375, color: color.ink },
  heading: { fontFamily: font.medium, fontSize: 20, lineHeight: 28, letterSpacing: -0.2, color: color.ink },
  name: { fontFamily: font.medium, fontSize: 16, lineHeight: 20, color: color.ink },
  number: { fontFamily: font.medium, fontSize: 16, lineHeight: 20, color: color.gain, fontVariant: ['tabular-nums'] },
  readout: { fontFamily: font.mono, fontSize: 13, lineHeight: 16, color: color.ink2, fontVariant: ['tabular-nums'] },
  small: { fontFamily: font.mono, fontSize: 11, lineHeight: 16, letterSpacing: 0.66, textTransform: 'uppercase', color: color.ink2 },
  /** Helper sentences under a control. */
  fine: { fontFamily: font.mono, fontSize: 13, lineHeight: 20, letterSpacing: 0.2, color: color.ink2 },
  /** Interactive labels: Live/Demo, Buy/Sell, text buttons, links. */
  action: { fontFamily: font.monoMedium, fontSize: 13, lineHeight: 16, letterSpacing: 0.52, textTransform: 'uppercase', color: color.ink },
  /** The balance. */
  hero: { fontFamily: font.light, fontSize: 49, lineHeight: 56, letterSpacing: -1.47, fontVariant: ['tabular-nums'], color: color.onDisplay },
  /** Big money on paper: cash to spend, a coin's value. */
  cash: { fontFamily: font.light, fontSize: 31, lineHeight: 40, letterSpacing: -0.6, fontVariant: ['tabular-nums'], color: color.ink },
});

export const card = StyleSheet.create({
  base: { backgroundColor: color.vellum, borderWidth: 1, borderColor: color.cardBorder, borderRadius: radius.card },
  padded: { padding: 16 },
});
