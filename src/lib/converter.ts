import type { Currency } from './currencies';
import type { PriceMatch } from './parser';

/** Naira per one unit of each foreign currency, e.g. { USD: 1366.83, ... }. */
export type NgnRates = Record<Currency, number>;

export function convertToNaira(amount: number, currency: Currency, rates: NgnRates): number | null {
  const rate = rates[currency];
  if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(amount)) return null;
  return amount * rate;
}

const whole = new Intl.NumberFormat('en-NG', { maximumFractionDigits: 0 });
const cents = new Intl.NumberFormat('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Format a naira amount for display. Amounts of ₦100 and above are rounded to
 * whole naira (kobo is noise at that size); smaller amounts keep 2 decimals.
 */
export function formatNaira(value: number): string {
  if (!Number.isFinite(value)) return '₦—';
  const abs = Math.abs(value);
  return `₦${abs >= 100 ? whole.format(value) : cents.format(value)}`;
}

/** Compact form for very large amounts: ₦1.37m, ₦2.4bn. Used in the inline badge. */
export function formatNairaShort(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e9) return `₦${trim(value / 1e9)}bn`;
  if (abs >= 1e7) return `₦${trim(value / 1e6)}m`;
  return formatNaira(value);
}

function trim(n: number): string {
  return n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1).replace(/\.0$/, '') : n.toFixed(2).replace(/\.?0+$/, '');
}

export function formatRate(rate: number): string {
  return `₦${cents.format(rate)}`;
}

const foreign = new Map<string, Intl.NumberFormat>();
/** "$1,299.99", "£9.99", "€12" (no ".00" on whole amounts). */
export function formatForeign(amount: number, currency: Currency): string {
  const whole = Number.isInteger(amount);
  const key = `${currency}:${whole}`;
  let f = foreign.get(key);
  if (!f) {
    f = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      currencyDisplay: currency === 'CAD' || currency === 'AUD' ? 'symbol' : 'narrowSymbol',
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: 2,
    });
    foreign.set(key, f);
  }
  return f.format(amount);
}

/** Label for the inline badge next to a price, e.g. "≈ ₦13,655/mo". */
export function badgeLabel(matches: PriceMatch[], rates: NgnRates): string | null {
  const parts: string[] = [];
  for (const m of matches) {
    const ngn = convertToNaira(m.amount, m.currency, rates);
    if (ngn !== null) parts.push(formatNairaShort(ngn) + (m.period ?? ''));
  }
  if (parts.length === 0) return null;
  return `≈ ${parts.join(' · ')}`;
}
