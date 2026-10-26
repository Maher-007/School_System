import { describe, expect, it } from 'vitest';
import { balanceText, formatMoney, moneyInput, parseMoney } from './money';

describe('formatMoney', () => {
  it('writes pesewas as cedis with thousands marked', () => {
    expect(formatMoney(150000)).toBe('GH₵ 1,500.00');
    expect(formatMoney(5)).toBe('GH₵ 0.05');
    expect(formatMoney(123456789)).toBe('GH₵ 1,234,567.89');
    expect(formatMoney(0)).toBe('GH₵ 0.00');
  });

  it('keeps the sign of a negative amount', () => {
    expect(formatMoney(-50000)).toBe('−GH₵ 500.00');
  });
});

describe('balanceText', () => {
  it('says owing, in credit or settled', () => {
    expect(balanceText(100000)).toBe('GH₵ 1,000.00 owing');
    expect(balanceText(-2500)).toBe('GH₵ 25.00 in credit');
    expect(balanceText(0)).toBe('Nothing owing');
  });
});

describe('parseMoney', () => {
  it('reads what people type', () => {
    expect(parseMoney('1500')).toBe(150000);
    expect(parseMoney('1,500')).toBe(150000);
    expect(parseMoney('1 500.5')).toBe(150050);
    expect(parseMoney('GH₵ 20.05')).toBe(2005);
    expect(parseMoney(' 0.50 ')).toBe(50);
  });

  it('refuses rather than rounds', () => {
    expect(parseMoney('')).toBeNull();
    expect(parseMoney('0')).toBeNull();
    expect(parseMoney('-20')).toBeNull();
    expect(parseMoney('12.345')).toBeNull();
    expect(parseMoney('1e5')).toBeNull();
    expect(parseMoney('twenty')).toBeNull();
  });

  it('round-trips with moneyInput', () => {
    expect(moneyInput(150050)).toBe('1500.50');
    expect(parseMoney(moneyInput(7))).toBe(7);
  });
});
