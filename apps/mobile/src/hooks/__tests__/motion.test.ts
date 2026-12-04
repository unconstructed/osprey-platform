import { haptics } from '../../lib/haptics';
import { staggerDelay } from '../motion';

describe('staggerDelay', () => {
  it('spaces list items 25 ms apart', () => {
    expect(staggerDelay(0)).toBe(0);
    expect(staggerDelay(1)).toBe(25);
    expect(staggerDelay(4)).toBe(100);
  });

  it('never waits more than 250 ms, however long the list', () => {
    expect(staggerDelay(10)).toBe(250);
    expect(staggerDelay(200)).toBe(250);
    expect(staggerDelay(-3)).toBe(0);
  });
});

describe('haptics', () => {
  it('never throws, even with no haptics engine', () => {
    expect(() => {
      haptics.select();
      haptics.success();
      haptics.warn();
    }).not.toThrow();
  });
});
