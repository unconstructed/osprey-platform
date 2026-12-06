import { placeTile } from '../place';

const phone = { width: 390, height: 844 };
const insets = { top: 47, bottom: 34 };
const button = (x: number, y: number) => ({ x, y, width: 24, height: 24 });

describe("a hint's tile", () => {
  it('sits under the button, centred on it, when it fits', () => {
    expect(placeTile(button(183, 200), 150, phone, insets)).toEqual({ left: 25, top: 232, width: 340, under: true });
  });

  it('stays inside the screen next to an edge', () => {
    expect(placeTile(button(10, 200), 150, phone, insets).left).toBe(16);
    expect(placeTile(button(360, 200), 150, phone, insets).left).toBe(34);
  });

  it('goes over the button when the bottom has no room, but never past the top', () => {
    expect(placeTile(button(183, 700), 150, phone, insets)).toMatchObject({ top: 542, under: false });
    // Too tall for either side: under it, from where it can scroll the eye down.
    expect(placeTile(button(183, 150), 700, phone, insets).under).toBe(true);
  });

  it('narrows to the screen on a small phone', () => {
    expect(placeTile(button(150, 200), 100, { width: 320, height: 568 }, { top: 20, bottom: 0 }).width).toBe(288);
  });
});
