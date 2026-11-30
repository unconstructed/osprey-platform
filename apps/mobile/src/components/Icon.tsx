import Svg, { Path } from 'react-native-svg';

// Line icons from the design: 24 x 24, 1.5 pt round strokes.

const circle = (cx: number, cy: number, r: number) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

const PATHS = {
  bell: ['M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z', 'M10 20.5a2 2 0 0 0 4 0'],
  clock: [circle(12, 12, 8.5), 'M12 7.5V12l3 2'],
  approve: [
    'M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2',
    'M9 9.5v1M15 9.5v1M12 9.5v3.5h-1M9.5 15.5c1.4 1 3.6 1 5 0',
  ],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  dash: ['M6 12h12'],
  pause: ['M9 6v12M15 6v12'],
  play: ['M8 5.5v13l10-6.5z'],
  home: ['M3.5 11 12 4l8.5 7', 'M6 9.5V20h12V9.5', 'M10 20v-5h4v5'],
  strategies: [circle(12, 13, 7), 'M12 13l3.5-3.5M12 2.5v1.5M3.8 7.4l1.3.8M20.2 7.4l-1.3.8'],
  trade: ['M7 7h11l-3-3M17 17H6l3 3'],
  activity: ['M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01'],
  account: [circle(12, 8, 4), 'M4 20c1.6-3.8 4.6-5.8 8-5.8s6.4 2 8 5.8'],
  back: ['M14.5 5.5 8 12l6.5 6.5'],
  chevron: ['M9.5 5.5 16 12l-6.5 6.5'],
  close: ['M6.5 6.5l11 11M17.5 6.5l-11 11'],
} satisfies Record<string, string[]>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, color, size = 20, strokeWidth = 1.5 }: { name: IconName; color: string; size?: number; strokeWidth?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      {PATHS[name].map((d) => (
        <Path key={d} d={d} stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </Svg>
  );
}
