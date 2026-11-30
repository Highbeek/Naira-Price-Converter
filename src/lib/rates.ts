import { CURRENCIES, type Currency, isCurrency } from './currencies';
import type { NgnRates } from './converter';

/* ------------------------------------------------------------------ */
/* Settings & stored state                                             */
/* ------------------------------------------------------------------ */

export type RateMode = 'official' | 'parallel';

export interface Settings {
  mode: RateMode;
  /** Which parallel-market adapter to use (see PARALLEL_ADAPTERS). */
  parallelSource: string;
  /** Premium over the official rate used by the "premium" estimate, in percent. */
  parallelPremiumPct: number;
  /** Manual override: naira per 1 USD on the parallel market. */
  parallelManualUsd: number | null;
  /** Hostnames where conversion is switched off. */
  disabledSites: string[];
  /** Currency shown as the headline rate in the popup: any ISO code, e.g. "GHS". */
  popupCurrency: string;
}

export const DEFAULT_SETTINGS: Settings = {
  mode: 'official',
  parallelSource: 'premium',
  // Placeholder assumption, clearly labelled as an estimate in the UI. Since
  // the 2023–24 FX unification the gap has mostly been a few percent; users
  // are expected to set their own figure.
  parallelPremiumPct: 2,
  parallelManualUsd: null,
  disabledSites: [],
  popupCurrency: 'USD',
};

export interface OfficialQuote {
  /** The currencies converted on pages. */
  ngnPer: NgnRates;
  /** Naira per unit of every currency the provider listed, for popup lookups. */
  all?: Record<string, number>;
  /** When we fetched it (ms since epoch). */
  fetchedAt: number;
  /** When the provider says the data was last updated (ms), if known. */
  providerUpdatedAt: number | null;
  /** Provider id, e.g. "open.er-api.com". */
  source: string;
}

export interface RateTable {
  ngnPer: NgnRates;
  /** Short name shown in the UI. */
  label: string;
  /** One-line explanation of where the numbers come from. */
  detail: string;
  isEstimate: boolean;
}

export interface RateState {
  official: OfficialQuote | null;
  parallel: RateTable | null;
  lastAttemptAt: number;
  lastError: string | null;
}

export const STORAGE_KEYS = {
  settings: 'npc:settings',
  rates: 'npc:rates',
} as const;

/** Official rates are refreshed at most this often. */
export const RATE_TTL_MS = 60 * 60 * 1000;
/** After a failed fetch, wait at least this long before trying again. */
export const RETRY_AFTER_MS = 5 * 60 * 1000;

export function withDefaults(partial: Partial<Settings> | undefined): Settings {
  return { ...DEFAULT_SETTINGS, ...(partial ?? {}) };
}

export function isStale(state: RateState | null | undefined, now = Date.now()): boolean {
  if (!state?.official) return true;
  // Rates saved by an older version may lack a currency or the full list added since.
  if (CURRENCIES.some((c) => !(state.official!.ngnPer[c] > 0)) || !state.official.all) return true;
  return now - state.official.fetchedAt > RATE_TTL_MS;
}

export function shouldFetch(state: RateState | null | undefined, now = Date.now()): boolean {
  if (!isStale(state, now)) return false;
  return !state || now - state.lastAttemptAt > RETRY_AFTER_MS;
}

/** The rate table the content script should use for the current mode. */
export function activeTable(state: RateState | null | undefined, settings: Settings): RateTable | null {
  if (!state?.official) return null;
  if (settings.mode === 'parallel' && state.parallel) return state.parallel;
  return officialTable(state.official);
}

/**
 * Naira per 1 unit of any currency in the current mode. Currencies outside
 * the page list move with the active table's USD rate, the same way the
 * parallel estimates scale GBP and EUR.
 */
export function rateFor(code: string, state: RateState | null | undefined, settings: Settings): number | null {
  const table = activeTable(state, settings);
  if (!table || !state?.official) return null;
  if (isCurrency(code)) return table.ngnPer[code];
  const base = state.official.all?.[code];
  if (!base) return null;
  return base * (table.ngnPer.USD / state.official.ngnPer.USD);
}

export function officialTable(q: OfficialQuote): RateTable {
  return {
    ngnPer: q.ngnPer,
    label: 'Official',
    detail: `Official market rate via ${q.source}`,
    isEstimate: false,
  };
}

/* ------------------------------------------------------------------ */
/* Official rate providers (free, no API key)                          */
/* ------------------------------------------------------------------ */

export interface OfficialRateProvider {
  id: string;
  url: string;
  parse(json: unknown): { ngnPer: NgnRates; all: Record<string, number>; updatedAt: number | null };
}

/** Build NGN-per-unit rates from a table of "units of X per 1 USD". */
export function crossFromUsd(perUsd: Record<string, number | undefined>): NgnRates {
  const ngn = perUsd.NGN;
  if (!ngn || !Number.isFinite(ngn)) throw new Error('No NGN rate in response');
  const out = {} as NgnRates;
  for (const c of CURRENCIES) {
    const v = c === 'USD' ? 1 : perUsd[c];
    if (!v || !Number.isFinite(v)) throw new Error(`No ${c} rate in response`);
    out[c] = ngn / v;
  }
  return out;
}

/** NGN per unit of every ISO-style code in a "units of X per 1 USD" table. */
export function allFromUsd(perUsd: Record<string, number | undefined>): Record<string, number> {
  const ngn = perUsd.NGN;
  const out: Record<string, number> = {};
  if (!ngn || !Number.isFinite(ngn)) return out;
  for (const [code, v] of Object.entries(perUsd)) {
    if (code === 'NGN' || !/^[A-Z]{3}$/.test(code) || !v || !Number.isFinite(v)) continue;
    out[code] = ngn / v;
  }
  out.USD = ngn;
  return out;
}

/** Reject obviously broken data instead of showing wildly wrong prices. */
export function assertSane(rates: NgnRates): NgnRates {
  for (const c of CURRENCIES) {
    const v = rates[c];
    if (!(v > 50 && v < 1_000_000)) throw new Error(`Implausible ${c}/NGN rate: ${v}`);
  }
  return rates;
}

export const OFFICIAL_PROVIDERS: OfficialRateProvider[] = [
  {
    // ExchangeRate-API "Open Access" endpoint: free, no key, updated daily,
    // CORS enabled. Attribution required: https://www.exchangerate-api.com
    id: 'open.er-api.com',
    url: 'https://open.er-api.com/v6/latest/USD',
    parse(json) {
      const j = json as { result?: string; rates?: Record<string, number>; time_last_update_unix?: number };
      if (j.result !== 'success' || !j.rates) throw new Error('open.er-api.com: bad response');
      return {
        ngnPer: crossFromUsd(j.rates),
        all: allFromUsd(j.rates),
        updatedAt: j.time_last_update_unix ? j.time_last_update_unix * 1000 : null,
      };
    },
  },
  {
    // Fallback: fawazahmed0/exchange-api, free, no key, served from jsDelivr.
    id: 'fawazahmed0 currency-api',
    url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json',
    parse(json) {
      const j = json as { date?: string; usd?: Record<string, number> };
      if (!j.usd) throw new Error('currency-api: bad response');
      const upper: Record<string, number> = {};
      for (const [k, v] of Object.entries(j.usd)) upper[k.toUpperCase()] = v;
      return {
        ngnPer: crossFromUsd(upper),
        all: allFromUsd(upper),
        updatedAt: j.date ? Date.parse(`${j.date}T00:00:00Z`) : null,
      };
    },
  },
];

export async function fetchOfficial(
  fetchImpl: typeof fetch = fetch,
  providers: OfficialRateProvider[] = OFFICIAL_PROVIDERS,
  now = Date.now(),
): Promise<OfficialQuote> {
  const errors: string[] = [];
  for (const p of providers) {
    try {
      const res = await fetchImpl(p.url, { cache: 'no-store', credentials: 'omit' });
      if (!res.ok) throw new Error(`${p.id}: HTTP ${res.status}`);
      const { ngnPer, all, updatedAt } = p.parse(await res.json());
      return { ngnPer: assertSane(ngnPer), all, fetchedAt: now, providerUpdatedAt: updatedAt, source: p.id };
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  throw new Error(errors.join('; '));
}

/* ------------------------------------------------------------------ */
/* Parallel-market adapters                                            */
/* ------------------------------------------------------------------ */

/**
 * There is no official, free, machine-readable source for the Nigerian
 * parallel ("black") market rate, so the extension never pretends to have one.
 * Every parallel figure is labelled an estimate.
 *
 * To plug in a real source later (your own backend, a licensed feed, ...),
 * implement this interface and add it to PARALLEL_ADAPTERS. Adapters run in
 * the background service worker; anything they fetch must be added to the
 * README's privacy section and, if needed, the manifest's host_permissions.
 */
export interface ParallelRateAdapter {
  id: string;
  /** Shown in the popup's source picker. */
  label: string;
  getRates(ctx: ParallelContext): Promise<ParallelResult> | ParallelResult;
}

export interface ParallelContext {
  /** Current official rates, NGN per unit. */
  official: NgnRates;
  settings: Settings;
  fetch: typeof fetch;
}

export interface ParallelResult {
  ngnPer: NgnRates;
  detail: string;
}

/** Scale every currency by the same ratio the USD rate moved by. */
export function scaleFromUsd(official: NgnRates, usdRate: number): NgnRates {
  const ratio = usdRate / official.USD;
  const out = {} as NgnRates;
  for (const c of CURRENCIES) out[c] = official[c] * ratio;
  return out;
}

export const premiumAdapter: ParallelRateAdapter = {
  id: 'premium',
  label: 'Estimate: official + premium %',
  getRates({ official, settings }) {
    const pct = Number.isFinite(settings.parallelPremiumPct) ? settings.parallelPremiumPct : 0;
    return {
      ngnPer: scaleFromUsd(official, official.USD * (1 + pct / 100)),
      detail: `Estimate: official rate + ${pct}%`,
    };
  },
};

export const manualAdapter: ParallelRateAdapter = {
  id: 'manual',
  label: 'My own rate (₦ per $1)',
  getRates({ official, settings }) {
    const usd = settings.parallelManualUsd;
    if (!usd || !(usd > 0)) throw new Error('No manual rate entered');
    return {
      ngnPer: scaleFromUsd(official, usd),
      detail: `Your rate: ₦${usd} per $1 (other currencies scaled via official cross rates)`,
    };
  },
};

export const PARALLEL_ADAPTERS: ParallelRateAdapter[] = [premiumAdapter, manualAdapter];

export async function resolveParallel(
  official: NgnRates,
  settings: Settings,
  fetchImpl: typeof fetch = fetch,
  adapters: ParallelRateAdapter[] = PARALLEL_ADAPTERS,
): Promise<RateTable> {
  const adapter = adapters.find((a) => a.id === settings.parallelSource) ?? premiumAdapter;
  let result: ParallelResult;
  try {
    result = await adapter.getRates({ official, settings, fetch: fetchImpl });
  } catch {
    // e.g. "manual" chosen but nothing entered yet: fall back to the premium estimate.
    result = await premiumAdapter.getRates({ official, settings, fetch: fetchImpl });
  }
  return { ngnPer: assertSane(result.ngnPer), label: 'Parallel (estimate)', detail: result.detail, isEstimate: true };
}
