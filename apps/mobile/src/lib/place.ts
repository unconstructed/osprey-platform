// Where a hint's tile goes on screen. Pure, for tests.

export type Rect = { x: number; y: number; width: number; height: number };

/** Space kept to the screen's edges, and between the button and the tile. */
const EDGE = 16;
const GAP = 8;
const MAX_WIDTH = 340;

/**
 * A tile `height` tall for a button at `anchor` (window coordinates): centred on the button and kept inside the
 * screen; under it when it fits above the bottom inset (the home indicator), else over it, unless that would cross
 * the top inset.
 */
export function placeTile(anchor: Rect, height: number, screen: { width: number; height: number }, insets: { top: number; bottom: number }) {
  const width = Math.min(MAX_WIDTH, screen.width - 2 * EDGE);
  const left = Math.max(EDGE, Math.min(screen.width - EDGE - width, anchor.x + anchor.width / 2 - width / 2));
  const below = anchor.y + anchor.height + GAP;
  const above = anchor.y - GAP - height;
  const under = below + height <= screen.height - insets.bottom - EDGE || above < insets.top + EDGE;
  return { left, top: under ? below : above, width, under };
}
