import { keepDraft, readDraft } from '../../state/draft';
import { lacking, placeFor, placeLine, placeProblem, stockPlaceName } from '../places';

const there = { real: ['BTC', 'ETH'], coinbase: ['BTC', 'ETH', 'SOL'] };

describe('the account something runs in', () => {
  it('is the one shown when its coins trade there, else the other', () => {
    expect(placeFor(['BTC'], 'real', there)).toBe('real');
    expect(placeFor(['BTC'], 'coinbase', there)).toBe('coinbase');
    expect(placeFor(['BTC', 'SOL'], 'real', there)).toBe('coinbase');
    expect(placeFor(['DOGE'], 'real', there)).toBeNull();
    expect(placeFor(['BTC'], 'real', {})).toBeNull(); // no list read yet
  });

  it('says its free cash, or why it can’t run there', () => {
    const p = { free: 480, on: true, lacks: [], failed: false };
    expect(placeLine(p)).toBe('$480.00 free');
    expect(placeLine({ ...p, on: false })).toBe('Crypto is off here. Turn it on in Account first.');
    expect(placeLine({ ...p, lacks: ['SOL'] })).toBe("Doesn't trade SOL");
    expect(placeLine({ ...p, lacks: ['SOL', 'XRP', 'ADA'] })).toBe("Doesn't trade SOL, XRP and 1 more");
    expect(placeLine({ ...p, free: undefined })).toBe('Checking its cash…');
    expect(placeLine({ ...p, free: undefined, failed: true })).toBe("Can't check its cash right now");
  });

  it('blocks a start only for coins its list lacks, once that list is read', () => {
    expect(lacking(['BTC', 'SOL'], there.real)).toEqual(['SOL']);
    expect(lacking(['SOL'], undefined)).toEqual([]);
    expect(placeProblem('Osprey wallet', { on: true, lacks: ['SOL'] })).toBe("Osprey wallet doesn't trade SOL. Pick another account or other coins.");
    expect(placeProblem('Osprey wallet', { on: false, lacks: [] })).toBe('Crypto is off in Osprey wallet. Turn it on in Account first, or pick another account.');
    expect(placeProblem('Osprey wallet', { on: true, lacks: [] })).toBeNull();
    expect(placeProblem('Osprey wallet', { on: undefined, lacks: [] })).toBeNull(); // not read yet: the server decides
  });

  it('names the stock account Osprey’s or by its broker, never as the crypto in Coinbase', () => {
    expect(stockPlaceName('Alpaca')).toBe('Osprey stocks');
    expect(stockPlaceName('Webull US')).toBe('Webull US');
    expect(stockPlaceName('Coinbase')).toBe('Coinbase stocks');
    expect(stockPlaceName(undefined)).toBe('Stocks');
  });
});

describe('a form’s draft', () => {
  it('is only for the same form', () => {
    keepDraft('strategy:a', { amount: '25' });
    expect(readDraft('strategy:b')).toBeUndefined();
    expect(readDraft('strategy:a')).toEqual({ amount: '25' });
  });
});
