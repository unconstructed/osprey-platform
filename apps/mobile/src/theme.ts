import type { Coin } from '@osprey/shared';
import { StyleSheet } from 'react-native';

// The Orrery direction from docs/design/orrery-home-directions.html: printed
// paper with vellum cards, an 8-pt grid, a x1.25 type scale
// (10 13 16 20 25 31 39 49), nested radius (outer = inner + padding),
// 48 pt touch targets, and orange only for "act" or "live".

export const color = {
  page: '#DCD9D2', // around the app on wide web screens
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

const FIXED_TINT: Partial<Record<Coin, string>> = { BTC: color.accent, ETH: color.sage, USDC: color.graphite };
const EXTRA_TINTS = [color.mustard, color.ink2, color.chartDim, '#B9B2A4', '#77706A'];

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

export const radius = { card: 24, inner: 8, key: 12 } as const;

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
export const text = StyleSheet.create({
  label: { fontFamily: font.mono, fontSize: 10, lineHeight: 16, letterSpacing: 0.8, textTransform: 'uppercase', color: color.ink2 },
  labelStrong: { fontFamily: font.monoMedium, color: color.ink },
  body: { fontFamily: font.regular, fontSize: 16, lineHeight: 24, color: color.ink2 },
  title: { fontFamily: font.medium, fontSize: 25, lineHeight: 32, letterSpacing: -0.375, color: color.ink },
  heading: { fontFamily: font.medium, fontSize: 20, lineHeight: 24, letterSpacing: -0.2, color: color.ink },
  name: { fontFamily: font.medium, fontSize: 16, lineHeight: 20, color: color.ink },
  number: { fontFamily: font.medium, fontSize: 16, lineHeight: 20, color: color.gain, fontVariant: ['tabular-nums'] },
  readout: { fontFamily: font.mono, fontSize: 13, lineHeight: 16, color: color.ink2 },
  small: { fontFamily: font.mono, fontSize: 10, lineHeight: 12, letterSpacing: 0.6, textTransform: 'uppercase', color: color.ink2 },
  fine: { fontFamily: font.mono, fontSize: 10, lineHeight: 16, letterSpacing: 0.4, color: color.ink2 },
});

export const card = StyleSheet.create({
  base: { backgroundColor: color.vellum, borderWidth: 1, borderColor: color.cardBorder, borderRadius: radius.card },
  padded: { padding: 16 },
});
