import { layoutFor } from '../layout';

const none = { top: 0, bottom: 0 };

describe('layoutFor', () => {
  it.each([
    // width, height, kind, navWidth, gutter, contentWidth, cols, short
    [375, 667, 'phone', 0, 16, 343, 1, true],
    [390, 844, 'phone', 0, 16, 358, 1, false],
    [820, 1180, 'tablet', 72, 24, 700, 2, false],
    [1023, 768, 'tablet', 72, 24, 903, 2, false],
    [1024, 768, 'desktop', 240, 32, 720, 3, false],
    [1280, 800, 'desktop', 240, 32, 976, 3, false],
    [1920, 1080, 'desktop', 240, 32, 1216, 4, false],
  ] as const)('%ix%i is a %s layout', (w, h, kind, navWidth, gutter, contentWidth, cols, short) => {
    const l = layoutFor(w, h, none);
    expect(l.kind).toBe(kind);
    expect(l.navWidth).toBe(navWidth);
    expect(l.gutter).toBe(gutter);
    expect(l.contentWidth).toBe(contentWidth);
    expect(l.cols).toBe(cols);
    expect(l.short).toBe(short);
  });

  it('leaves room for the tab bar and home indicator on phones only', () => {
    expect(layoutFor(390, 844, { top: 47, bottom: 34 }).bottomPad).toBe(60 + 34);
    expect(layoutFor(820, 1180, { top: 24, bottom: 20 }).bottomPad).toBe(20);
  });

  it('pads cards and spaces sections more on wider screens', () => {
    expect(layoutFor(390, 844, none)).toMatchObject({ cardPad: 16, cardGap: 12, sectionGap: 32, headerHeight: 48 });
    expect(layoutFor(820, 1180, none)).toMatchObject({ cardPad: 24, cardGap: 16, sectionGap: 40, headerHeight: 64 });
    expect(layoutFor(1280, 800, none)).toMatchObject({ cardPad: 24, cardGap: 24, sectionGap: 40, headerHeight: 64 });
  });
});
