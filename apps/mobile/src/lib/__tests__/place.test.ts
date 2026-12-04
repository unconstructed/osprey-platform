import { parsePlace } from '../place';

const TABS = ['home', 'trade', 'account'] as const;

describe('parsePlace', () => {
  it('reads a kept tab and mode', () => {
    expect(parsePlace(JSON.stringify({ tab: 'account', mode: 'live' }), TABS)).toEqual({ tab: 'account', mode: 'live' });
  });

  it('ignores nothing stored, broken text and unknown values', () => {
    expect(parsePlace(null, TABS)).toBeNull();
    expect(parsePlace('{not json', TABS)).toBeNull();
    expect(parsePlace('null', TABS)).toBeNull();
    expect(parsePlace(JSON.stringify({ tab: 'strategies', mode: 'demo' }), TABS)).toBeNull();
    expect(parsePlace(JSON.stringify({ tab: 'home', mode: 'real' }), TABS)).toBeNull();
  });
});
