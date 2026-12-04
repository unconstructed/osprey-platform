import { bp, size } from '../theme';

// One set of measurements per window size, so phone, tablet and desktop share code.
// Phone: bottom tab bar. Tablet (768+): a 72 icon rail. Desktop (1024+): a 240 sidebar.

export type LayoutKind = 'phone' | 'tablet' | 'desktop';

export type Layout = {
  kind: LayoutKind;
  width: number;
  height: number;
  /** A short window (under 700): keep the most important things higher up. */
  short: boolean;
  /** Width of the left rail or sidebar; 0 on phones, where the tab bar is at the bottom. */
  navWidth: number;
  /** Space between the screen edge and the content. */
  gutter: number;
  cardPad: number;
  cardGap: number;
  sectionGap: number;
  /** Room for content beside the navigation, inside the gutters, at most 1280 wide. */
  contentWidth: number;
  /** Columns for card grids. */
  cols: 1 | 2 | 3 | 4;
  /** Space to leave under scrolling content: the tab bar on phones, the home indicator elsewhere. */
  bottomPad: number;
  headerHeight: number;
};

export function layoutFor(width: number, height: number, insets: { top: number; bottom: number }): Layout {
  const kind: LayoutKind = width >= bp.desktop ? 'desktop' : width >= bp.tablet ? 'tablet' : 'phone';
  const phone = kind === 'phone';
  const navWidth = phone ? 0 : kind === 'tablet' ? size.rail : size.sidebar;
  const gutter = phone ? 16 : kind === 'tablet' ? 24 : 32;
  const contentWidth = Math.max(0, Math.min(size.container, width - navWidth) - 2 * gutter);
  // Desktop always gets 3 or 4 columns, tablet 2, phones 1 (2 on a wide phone in landscape).
  const cols = kind === 'desktop' ? (contentWidth >= 1200 ? 4 : 3) : contentWidth >= 600 ? 2 : 1;
  return {
    kind,
    width,
    height,
    short: height < 700,
    navWidth,
    gutter,
    cardPad: phone ? 16 : 24,
    cardGap: phone ? 12 : kind === 'tablet' ? 16 : 24,
    sectionGap: phone ? 32 : 40,
    contentWidth,
    cols,
    bottomPad: phone ? size.tabBar + insets.bottom : insets.bottom,
    headerHeight: phone ? size.appBar : size.header,
  };
}
