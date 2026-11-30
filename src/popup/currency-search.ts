/**
 * Currency lookup for the popup: names and symbols come from the browser's
 * built-in Intl data, so no currency list ships with the extension.
 */

export interface CurrencyEntry {
  code: string;
  /** "Ghanaian Cedi" */
  name: string;
  /** "GH₵", or the code when there is no distinct symbol. */
  symbol: string;
}

/** Words people type that don't appear in the currency's English name. */
const ALIASES: Record<string, string[]> = {
  USD: ['usa', 'us', 'america', 'united states', 'dollar'],
  GBP: ['uk', 'britain', 'england', 'united kingdom', 'pound', 'sterling'],
  EUR: ['europe', 'eurozone', 'germany', 'france', 'spain', 'italy', 'netherlands', 'ireland'],
  CNY: ['china', 'rmb', 'renminbi'],
  AED: ['uae', 'dubai', 'abu dhabi', 'emirates'],
  SAR: ['saudi', 'ksa'],
  JPY: ['japan'],
  INR: ['india'],
  KRW: ['korea'],
  CHF: ['switzerland'],
  TRY: ['turkey', 'türkiye'],
  XOF: ['cfa', 'senegal', 'ivory coast', "côte d'ivoire", 'benin', 'togo', 'mali', 'burkina faso', 'niger'],
  XAF: ['cfa', 'cameroon', 'gabon', 'chad', 'congo'],
};

let names: Intl.DisplayNames | null = null;
function nameOf(code: string): string {
  try {
    names ??= new Intl.DisplayNames(['en'], { type: 'currency' });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

export function symbolOf(code: string): string {
  try {
    const parts = new Intl.NumberFormat('en', {
      style: 'currency',
      currency: code,
      currencyDisplay: 'narrowSymbol',
    }).formatToParts(1);
    return parts.find((p) => p.type === 'currency')?.value ?? code;
  } catch {
    return code;
  }
}

export function describe(code: string): CurrencyEntry {
  return { code, name: nameOf(code), symbol: symbolOf(code) };
}

/** Lower score is a better match; null means no match. */
function score(entry: CurrencyEntry, q: string): number | null {
  const code = entry.code.toLowerCase();
  const name = entry.name.toLowerCase();
  if (code === q) return 0;
  if ((ALIASES[entry.code] ?? []).some((a) => a === q)) return 1;
  if (code.startsWith(q)) return 2;
  if (name.split(/[\s-]+/).some((w) => w.startsWith(q))) return 3;
  if ((ALIASES[entry.code] ?? []).some((a) => a.startsWith(q))) return 4;
  if (name.includes(q)) return 5;
  if (entry.symbol !== entry.code && entry.symbol.toLowerCase() === q) return 6;
  return null;
}

/** Best matches for a query, among the given currency codes. */
export function searchCurrencies(query: string, codes: Iterable<string>, limit = 8): CurrencyEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: { e: CurrencyEntry; s: number }[] = [];
  for (const code of codes) {
    const e = describe(code);
    const s = score(e, q);
    if (s !== null) hits.push({ e, s });
  }
  hits.sort((a, b) => a.s - b.s || a.e.name.localeCompare(b.e.name));
  return hits.slice(0, limit).map((h) => h.e);
}

/** "1,500.50" → 1500.5; empty or invalid → null. */
export function parseAmountInput(raw: string): number | null {
  const s = raw.replace(/[,\s]/g, '');
  if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
