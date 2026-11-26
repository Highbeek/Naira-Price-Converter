import { describe, expect, it } from 'vitest';
import {
  badgeLabel,
  convertToNaira,
  formatForeign,
  formatNaira,
  formatNairaShort,
  type NgnRates,
} from '../src/lib/converter';
import { findPrices } from '../src/lib/parser';

const rates: NgnRates = { USD: 1500, GBP: 1900, EUR: 1650, CAD: 1080, AUD: 980, CNY: 208 };

describe('convertToNaira', () => {
  it('multiplies by the naira-per-unit rate', () => {
    expect(convertToNaira(10, 'USD', rates)).toBe(15000);
    expect(convertToNaira(9.99, 'GBP', rates)).toBeCloseTo(18981, 6);
    expect(convertToNaira(1299.99, 'EUR', rates)).toBeCloseTo(2144983.5, 6);
  });

  it('returns null for missing or broken rates', () => {
    expect(convertToNaira(10, 'USD', { ...rates, USD: NaN })).toBeNull();
    expect(convertToNaira(10, 'USD', { ...rates, USD: 0 })).toBeNull();
    expect(convertToNaira(NaN, 'USD', rates)).toBeNull();
  });
});

describe('formatting', () => {
  it('rounds to whole naira from ₦100 up', () => {
    expect(formatNaira(15000)).toBe('₦15,000');
    expect(formatNaira(18981.49)).toBe('₦18,981');
    expect(formatNaira(1234567.8)).toBe('₦1,234,568');
  });

  it('keeps kobo for small amounts', () => {
    expect(formatNaira(45.5)).toBe('₦45.50');
    expect(formatNaira(0.3)).toBe('₦0.30');
  });

  it('shortens very large amounts for badges', () => {
    expect(formatNairaShort(9_999_999)).toBe('₦9,999,999');
    expect(formatNairaShort(15_000_000)).toBe('₦15m');
    expect(formatNairaShort(1_826_000_000)).toBe('₦1.83bn');
    expect(formatNairaShort(250_000_000_000)).toBe('₦250bn');
  });

  it('formats the foreign amount', () => {
    expect(formatForeign(1299.99, 'USD')).toBe('$1,299.99');
    expect(formatForeign(9.99, 'GBP')).toBe('£9.99');
    expect(formatForeign(12, 'EUR')).toBe('€12');
  });
});

describe('badgeLabel', () => {
  it('converts one price and keeps the period', () => {
    expect(badgeLabel(findPrices('£9.99/mo'), rates)).toBe('≈ ₦18,981/mo');
  });

  it('joins several prices in one text node', () => {
    expect(badgeLabel(findPrices('from $10 to $20'), rates)).toBe('≈ ₦15,000 · ₦30,000');
  });

  it('returns null when nothing converts', () => {
    expect(badgeLabel([], rates)).toBeNull();
  });
});
