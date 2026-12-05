import { balanceOfData, fromUnits } from '../chain';

describe('Base Sepolia balance reads', () => {
  it('turns hex amounts into coins', () => {
    expect(fromUnits('0xde0b6b3a7640000', 18)).toBe(1); // 1 ETH
    expect(fromUnits('0x1e8480', 6)).toBe(2); // 2 USDC
    expect(fromUnits('0x0', 18)).toBe(0);
    expect(fromUnits('0x', 6)).toBe(0);
    expect(fromUnits('0x7a120', 6)).toBe(0.5);
  });

  it('builds balanceOf call data for an address', () => {
    const data = balanceOfData('0xAbCdEf0000000000000000000000000000001234');
    expect(data).toBe('0x70a08231000000000000000000000000abcdef0000000000000000000000000000001234');
    expect(data).toHaveLength(2 + 8 + 64);
  });
});
