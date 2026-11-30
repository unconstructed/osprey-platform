import { syncWebHistory, type HistoryWindow } from '../webHistory';

/** A browser history: entries, a position, and popstate events after each move (moves by go() wait for settle()). */
function fakeBrowser() {
  const entries: unknown[] = [{ page: 'before' }];
  let index = 0;
  const queued: number[] = [];
  const listeners = new Set<(e: PopStateEvent) => void>();
  const move = (n: number) => {
    index = Math.max(0, Math.min(entries.length - 1, index + n));
    listeners.forEach((fn) => fn({ state: entries[index] } as PopStateEvent));
  };
  const win = {
    history: {
      get state() {
        return entries[index];
      },
      replaceState: (s: unknown) => void (entries[index] = s),
      pushState: (s: unknown) => {
        entries.splice(index + 1);
        entries.push(s);
        index++;
      },
      go: (n: number) => void queued.push(n),
    },
    addEventListener: (_: string, fn: (e: PopStateEvent) => void) => void listeners.add(fn),
    removeEventListener: (_: string, fn: (e: PopStateEvent) => void) => void listeners.delete(fn),
  } as unknown as HistoryWindow;
  return {
    win,
    /** The person presses Back (or Forward with +1). */
    press: (n = -1) => move(n),
    settle: () => {
      while (queued.length) move(queued.shift() as number);
    },
    at: () => index,
    size: () => entries.length,
  };
}

describe('the browser history on the web', () => {
  it('adds an entry per pushed screen, and the browser Back goes back one screen', () => {
    const b = fakeBrowser();
    const onBack = jest.fn();
    const h = syncWebHistory(b.win, onBack);
    h.follow(1);
    h.follow(2);
    expect(b.size()).toBe(3);
    b.press();
    expect(onBack).toHaveBeenCalledTimes(1);
    h.follow(1); // the app went back: nothing more to do
    b.settle();
    expect(b.at()).toBe(1);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("removes entries when the app goes back on its own, without calling back again", () => {
    const b = fakeBrowser();
    const onBack = jest.fn();
    const h = syncWebHistory(b.win, onBack);
    h.follow(2);
    h.follow(0); // the back arrow twice, or the tab's first screen again
    b.settle();
    expect(b.at()).toBe(0);
    expect(onBack).not.toHaveBeenCalled();
    b.press(); // now Back leaves Osprey, as on any first screen
    expect(onBack).not.toHaveBeenCalled();
  });

  it('undoes Forward to a screen that was closed, and stops listening when stopped', () => {
    const b = fakeBrowser();
    const onBack = jest.fn();
    const h = syncWebHistory(b.win, onBack);
    h.follow(1);
    b.press();
    expect(onBack).toHaveBeenCalledTimes(1);
    h.follow(0);
    b.press(+1);
    b.settle();
    expect(b.at()).toBe(0);
    expect(onBack).toHaveBeenCalledTimes(1);
    h.stop();
    h.follow(1);
    b.press();
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
