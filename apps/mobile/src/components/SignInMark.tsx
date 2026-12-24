import Svg, { Path } from 'react-native-svg';

import type { SignInWay } from '../lib/signIn';
import { color } from '../theme';

// The companies' own logos on their sign-in buttons. Their brand rules fix the shapes and colours, so these are the
// one place with colours from outside theme.ts.

const GOOGLE = [
  ['#4285F4', 'M45.12 24.5c0-1.56-.14-3.06-.4-4.5H24v8.51h11.84c-.51 2.75-2.06 5.08-4.39 6.64v5.52h7.11c4.16-3.83 6.56-9.47 6.56-16.17z'],
  ['#34A853', 'M24 46c5.94 0 10.92-1.97 14.56-5.33l-7.11-5.52c-1.97 1.32-4.49 2.1-7.45 2.1-5.73 0-10.58-3.87-12.31-9.07H4.34v5.7C7.96 41.07 15.4 46 24 46z'],
  ['#FBBC05', 'M11.69 28.18C11.25 26.86 11 25.45 11 24s.25-2.86.69-4.18v-5.7H4.34A21.991 21.991 0 0 0 2 24c0 3.55.85 6.91 2.34 9.88l7.35-5.7z'],
  ['#EA4335', 'M24 10.75c3.23 0 6.13 1.11 8.41 3.29l6.31-6.31C34.91 4.18 29.93 2 24 2 15.4 2 7.96 6.93 4.34 14.12l7.35 5.7c1.73-5.2 6.58-9.07 12.31-9.07z'],
];
const MICROSOFT = [
  ['#F25022', 'M0 0h10v10H0z'],
  ['#7FBA00', 'M11 0h10v10H11z'],
  ['#00A4EF', 'M0 11h10v10H0z'],
  ['#FFB900', 'M11 11h10v10H11z'],
];
const APPLE = [
  [
    color.ink,
    'M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701',
  ],
];

/** The logo on a sign-in button; nothing for a provider we have no logo for. */
export function SignInMark({ way }: { way: SignInWay }) {
  const [box, paths] =
    way.id === 'google' ? ['0 0 48 48', GOOGLE] : way.id === 'apple' ? ['0 0 24 24', APPLE] : way.name === 'Microsoft' ? ['0 0 21 21', MICROSOFT] : ['', []];
  if (!paths.length) return null;
  return (
    <Svg width={18} height={18} viewBox={box}>
      {paths.map(([fill, d]) => (
        <Path key={d} d={d} fill={fill} />
      ))}
    </Svg>
  );
}
