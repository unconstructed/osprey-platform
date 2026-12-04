import { capReached, minPassed, settle, startPull } from '../pull';

describe('pull to refresh', () => {
  it('keeps a quick answer on screen for the minimum, then ends', () => {
    let p = startPull(1);
    p = settle(p, false); // the answer came back at once
    expect(p).not.toBeNull();
    p = settle(minPassed(p, 1), false);
    expect(p).toBeNull();
  });

  it('waits for a slow answer past the minimum', () => {
    let p = settle(minPassed(startPull(1), 1), true);
    expect(p).not.toBeNull();
    p = settle(p, false);
    expect(p).toBeNull();
  });

  it('gives up at the cap, even while loading', () => {
    const p = capReached(settle(minPassed(startPull(1), 1), true), 1);
    expect(p).toBeNull();
  });

  it("never lets an earlier pull's timers end a later one", () => {
    let p = startPull(2);
    p = minPassed(p, 1);
    p = capReached(p, 1);
    expect(p).toEqual({ n: 2, held: true });
  });
});
