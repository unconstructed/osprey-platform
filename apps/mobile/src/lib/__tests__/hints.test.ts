import { HINTS } from '../../hints';

describe('the hints', () => {
  it('each have a title and a few sentences, short enough to read at a glance', () => {
    for (const [id, h] of Object.entries(HINTS)) {
      expect([id, h.title.trim().length > 0]).toEqual([id, true]);
      expect([id, h.body.length >= 40 && h.body.length <= 240]).toEqual([id, true]);
      expect([id, /[.!?]$/.test(h.body)]).toEqual([id, true]);
    }
  });
});
