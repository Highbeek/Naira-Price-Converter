import { CODE_ALIASES, type Currency, DOLLAR_PREFIXES, SYMBOL_CURRENCY, isCurrency } from './currencies';

export interface PriceMatch {
  /** Index of the first character of the price in the scanned string. */
  start: number;
  /** Index just past the last character (including any "/mo" suffix). */
  end: number;
  /** The exact text that was matched, e.g. "£9.99/mo". */
  raw: string;
  currency: Currency;
  /** Numeric amount in the foreign currency, magnitude applied ($5k → 5000). */
  amount: number;
  /** Billing period suffix normalised to "/mo", "/yr", "/user/mo"... if any. */
  period?: string;
}

export interface ParseOptions {
  /**
   * What a bare "¥" means on this page. It is both the Chinese yuan and the
   * Japanese yen, so it is only converted when the page context says yuan
   * (null: leave it alone). "CN¥", "RMB" and "CNY" are always yuan.
   */
  bareYen?: Currency | null;
}

// A number as it appears in a price. Group separators may be "," "." or the
// non-breaking / thin spaces typography uses in "1 299,99 €". Plain spaces are
// deliberately NOT accepted as separators: "$20 100 items" must stay $20.
const SEP = "[,.\\u00A0\\u202F\\u2009']";
const NUM =
  `(?:\\d{1,3}(?:${SEP}\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?|[.,]\\d{1,2})(?![\\d])`;
const MAG = `(?:(?<magX>k|K|M|bn|B)(?![A-Za-z])|\\s(?<magW>thousand|million|billion)\\b)?`;
const PERIOD_WORD = 'mo|mth|month|yr|year|annum|wk|week|day|hr|hour|user|seat|person';
const PERIOD =
  `(?<period>(?:\\s?\\/\\s?|\\s+per\\s+|\\s+a\\s+)(?:(?:user|seat)\\s?\\/\\s?)?(?:${PERIOD_WORD})\\b)?`;
const CODES = 'USD|GBP|EUR|CAD|AUD|CNY|RMB';

// Form A: symbol or code in front ("$1,299.99", "US$ 20", "£9.99/mo", "USD 20").
// Lowercase letters may touch the symbol ("Current price$11.99" is common in
// flattened text); uppercase may not, so unknown prefixes like "Z$" never read as USD.
const PREFIXED =
  `(?<![A-Z0-9$£€¥￥])` +
  `(?:(?<dp>[A-Z]{1,3})\\$|(?<dps>US|CA|AU|NZ|HK)\\s\\$|\\$|(?<sym>[£€])|(?<cn>CN)?(?<yen>[¥￥])|(?<code>${CODES})(?:\\s?[$¥￥])?)` +
  `\\s?(?<na>${NUM})`;
// Form B: symbol or code after ("12,99 €", "20 USD", "9.99£").
const POSTFIXED =
  `(?<![A-Za-z0-9.,$£€¥￥])(?<nb>${NUM})` +
  `\\s?(?:(?<symb>[£€])|(?<codeb>${CODES})(?![A-Za-z]))`;

// Both forms share the trailing magnitude/period groups, so they are composed
// as two full patterns rather than one alternation (JS forbids duplicate names).
const RE_A = new RegExp(`${PREFIXED}${MAG}${PERIOD}`, 'g');
const RE_B = new RegExp(`${POSTFIXED}${PERIOD}`, 'g');

/** Cheap pre-filter: can this string possibly contain a price? */
export const MAYBE_PRICE = /\d/;
export const HAS_CURRENCY_MARK = /[$£€¥￥]|USD|GBP|EUR|CAD|AUD|CNY|RMB/;

const MAGNITUDES: Record<string, number> = {
  k: 1e3,
  K: 1e3,
  thousand: 1e3,
  M: 1e6,
  million: 1e6,
  B: 1e9,
  bn: 1e9,
  billion: 1e9,
};

/**
 * Turn the digits of a price into a number, resolving whether "," and "." are
 * thousands or decimal separators.
 *  - Both present: the last one is the decimal separator ("1.299,99", "1,299.99").
 *  - One kind, repeated: thousands ("1,000,000").
 *  - One kind, once, followed by exactly 3 digits: thousands, except "." in a
 *    non-euro price ("$1.299" is read as 1.299; "€1.299" as 1299).
 *  - Otherwise decimal ("12,99", "9.5").
 */
export function parseAmount(digits: string, currency: Currency): number {
  let s = digits.replace(/[   ']/g, '');
  const hasComma = s.includes(',');
  const hasDot = s.includes('.');
  if (hasComma && hasDot) {
    const decimal = s.lastIndexOf(',') > s.lastIndexOf('.') ? ',' : '.';
    const group = decimal === ',' ? '.' : ',';
    s = s.split(group).join('').replace(decimal, '.');
  } else if (hasComma || hasDot) {
    const sep = hasComma ? ',' : '.';
    const parts = s.split(sep);
    if (parts.length > 2) {
      s = parts.join('');
    } else {
      const after = parts[1] ?? '';
      const isGroup = after.length === 3 && (sep === ',' || currency === 'EUR') && parts[0] !== '';
      s = isGroup ? parts.join('') : `${parts[0] || '0'}.${after}`;
    }
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

function normalisePeriod(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const p = raw
    .trim()
    .replace(/^(per|a)\s+/i, '/')
    .replace(/\s+/g, '')
    .replace(/^(?!\/)/, '/')
    .toLowerCase();
  return p
    .replace(/\/(month|mth)$/, '/mo')
    .replace(/\/(year|annum)$/, '/yr')
    .replace(/\/week$/, '/wk')
    .replace(/\/hour$/, '/hr');
}

function resolveCurrency(g: Record<string, string | undefined>, opts: ParseOptions): Currency | null {
  if (g.yen) return g.cn ? 'CNY' : (opts.bareYen ?? null);
  if (g.sym) return SYMBOL_CURRENCY[g.sym] ?? null;
  if (g.symb) return SYMBOL_CURRENCY[g.symb] ?? null;
  const code = g.code ?? g.codeb;
  if (code) return isCurrency(code) ? code : (CODE_ALIASES[code] ?? null);
  const prefix = g.dp ?? g.dps ?? '';
  return prefix in DOLLAR_PREFIXES ? (DOLLAR_PREFIXES[prefix] ?? null) : null;
}

function collect(re: RegExp, text: string, out: PriceMatch[], opts: ParseOptions): void {
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const g = (m.groups ?? {}) as Record<string, string | undefined>;
    const currency = resolveCurrency(g, opts);
    const digits = g.na ?? g.nb;
    if (!currency || !digits) continue;
    let amount = parseAmount(digits, currency);
    const mag = g.magX ?? g.magW;
    if (mag) amount *= MAGNITUDES[mag] ?? 1;
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const match: PriceMatch = {
      start: m.index,
      end: m.index + m[0].length,
      raw: m[0],
      currency,
      amount,
    };
    const period = normalisePeriod(g.period);
    if (period) match.period = period;
    out.push(match);
  }
}

/** Find every foreign-currency price in a string, in document order. */
export function findPrices(text: string, opts: ParseOptions = {}): PriceMatch[] {
  if (!MAYBE_PRICE.test(text) || !HAS_CURRENCY_MARK.test(text)) return [];
  const found: PriceMatch[] = [];
  collect(RE_A, text, found, opts);
  collect(RE_B, text, found, opts);
  found.sort((a, b) => a.start - b.start);
  // Drop overlaps (e.g. "$12 USD" would otherwise also yield "12 USD").
  const result: PriceMatch[] = [];
  let lastEnd = -1;
  for (const m of found) {
    if (m.start >= lastEnd) {
      result.push(m);
      lastEnd = m.end;
    }
  }
  return result;
}

/**
 * Parse a string that should be exactly one price and nothing else (used for
 * prices split across several elements, like Amazon's "$" "12" "." "99").
 */
export function parseWholePrice(text: string, opts: ParseOptions = {}): PriceMatch | null {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length === 0 || t.length > 40) return null;
  const matches = findPrices(t, opts);
  if (matches.length !== 1) return null;
  const m = matches[0]!;
  return m.start === 0 && m.end === t.length ? m : null;
}
