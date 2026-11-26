/** Currencies the extension recognises on pages and converts to naira. */
export const CURRENCIES = ['USD', 'GBP', 'EUR', 'CAD', 'AUD', 'CNY'] as const;
export type Currency = (typeof CURRENCIES)[number];

export function isCurrency(value: string): value is Currency {
  return (CURRENCIES as readonly string[]).includes(value);
}

export const CURRENCY_SYMBOL: Record<Currency, string> = {
  USD: '$',
  GBP: '£',
  EUR: '€',
  CAD: 'C$',
  AUD: 'A$',
  CNY: '¥',
};

/**
 * Letters that can sit directly in front of a "$". A known prefix maps to a
 * currency; `null` means "a dollar we deliberately do not convert" (e.g. R$
 * is Brazilian real, HK$ Hong Kong dollar) so it is never mistaken for USD.
 */
export const DOLLAR_PREFIXES: Record<string, Currency | null> = {
  '': 'USD',
  US: 'USD',
  USD: 'USD',
  U: 'USD',
  C: 'CAD',
  CA: 'CAD',
  CAN: 'CAD',
  CAD: 'CAD',
  A: 'AUD',
  AU: 'AUD',
  AUD: 'AUD',
  NZ: null,
  HK: null,
  S: null,
  SG: null,
  R: null,
  MX: null,
  NT: null,
  TT: null,
  J: null,
};

/** Other codes people write for a currency ("RMB 50" is Chinese yuan). */
export const CODE_ALIASES: Record<string, Currency> = {
  RMB: 'CNY',
};

export const SYMBOL_CURRENCY: Record<string, Currency> = {
  '£': 'GBP',
  '€': 'EUR',
};
