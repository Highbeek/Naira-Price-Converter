import { describe, expect, it, vi } from 'vitest';
import type { NgnRates } from '../src/lib/converter';
import {
  DEFAULT_SETTINGS,
  OFFICIAL_PROVIDERS,
  RATE_TTL_MS,
  type RateState,
  activeTable,
  allFromUsd,
  assertSane,
  crossFromUsd,
  fetchOfficial,
  isStale,
  rateFor,
  resolveParallel,
  shouldFetch,
} from '../src/lib/rates';

const perUsd = { USD: 1, NGN: 1500, GBP: 0.75, EUR: 0.9, CAD: 1.4, AUD: 1.5, CNY: 7.2 };
const official: NgnRates = crossFromUsd(perUsd);

const erApiBody = {
  result: 'success',
  time_last_update_unix: 1_795_564_951,
  rates: perUsd,
};

function fakeFetch(responses: Record<string, unknown>): typeof fetch {
  return vi.fn(async (url: string | URL | Request) => {
    const body = responses[String(url)];
    if (body === undefined) return new Response('nope', { status: 503 });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
}

describe('crossFromUsd', () => {
  it('derives naira per unit from a USD-based table', () => {
    expect(official.USD).toBe(1500);
    expect(official.GBP).toBeCloseTo(2000, 6);
    expect(official.EUR).toBeCloseTo(1666.6667, 3);
  });

  it('throws when NGN or a currency is missing', () => {
    expect(() => crossFromUsd({ USD: 1, GBP: 0.75 })).toThrow(/NGN/);
    expect(() => crossFromUsd({ NGN: 1500, GBP: 0.75 })).toThrow(/EUR/);
  });
});

describe('assertSane', () => {
  it('rejects implausible rates', () => {
    expect(() => assertSane({ ...official, USD: 1.2 })).toThrow(/USD/);
    expect(assertSane(official)).toBe(official);
  });
});

describe('fetchOfficial', () => {
  it('parses open.er-api.com', async () => {
    const q = await fetchOfficial(fakeFetch({ [OFFICIAL_PROVIDERS[0]!.url]: erApiBody }), undefined, 123);
    expect(q.source).toBe('open.er-api.com');
    expect(q.ngnPer.USD).toBe(1500);
    expect(q.fetchedAt).toBe(123);
    expect(q.providerUpdatedAt).toBe(1_795_564_951_000);
  });

  it('falls back to the second provider', async () => {
    const lower = Object.fromEntries(Object.entries(perUsd).map(([k, v]) => [k.toLowerCase(), v]));
    const q = await fetchOfficial(fakeFetch({ [OFFICIAL_PROVIDERS[1]!.url]: { date: '2026-11-26', usd: lower } }));
    expect(q.source).toMatch(/currency-api/);
    expect(q.ngnPer.GBP).toBeCloseTo(2000, 6);
    expect(q.providerUpdatedAt).toBe(Date.parse('2026-11-26T00:00:00Z'));
  });

  it('throws with every error when all providers fail', async () => {
    await expect(fetchOfficial(fakeFetch({}))).rejects.toThrow(/HTTP 503.*HTTP 503/);
  });

  it('rejects garbage data instead of storing it', async () => {
    const bad = { ...erApiBody, rates: { ...perUsd, NGN: 0.5 } };
    await expect(fetchOfficial(fakeFetch({ [OFFICIAL_PROVIDERS[0]!.url]: bad }), [OFFICIAL_PROVIDERS[0]!])).rejects.toThrow(
      /Implausible/,
    );
  });
});

describe('parallel adapters', () => {
  it('premium: scales every currency by the premium', async () => {
    const t = await resolveParallel(official, { ...DEFAULT_SETTINGS, parallelPremiumPct: 10 });
    expect(t.isEstimate).toBe(true);
    expect(t.ngnPer.USD).toBeCloseTo(1650, 6);
    expect(t.ngnPer.GBP).toBeCloseTo(2200, 6);
    expect(t.detail).toMatch(/Estimate.*10%/);
  });

  it('manual: uses the entered USD rate and official cross rates', async () => {
    const t = await resolveParallel(official, { ...DEFAULT_SETTINGS, parallelSource: 'manual', parallelManualUsd: 1800 });
    expect(t.ngnPer.USD).toBe(1800);
    expect(t.ngnPer.GBP).toBeCloseTo(2400, 6);
    expect(t.label).toMatch(/estimate/i);
  });

  it('manual without a value falls back to the premium estimate', async () => {
    const t = await resolveParallel(official, { ...DEFAULT_SETTINGS, parallelSource: 'manual', parallelManualUsd: null });
    expect(t.ngnPer.USD).toBeCloseTo(1500 * 1.02, 6);
  });

  it('accepts a custom adapter', async () => {
    const t = await resolveParallel(official, { ...DEFAULT_SETTINGS, parallelSource: 'mine' }, fetch, [
      { id: 'mine', label: 'Mine', getRates: ({ official: o }) => ({ ngnPer: { ...o, USD: 1700 }, detail: 'custom' }) },
    ]);
    expect(t.ngnPer.USD).toBe(1700);
    expect(t.detail).toBe('custom');
  });
});

describe('cache & mode selection', () => {
  const now = 10_000_000;
  const state: RateState = {
    official: { ngnPer: official, all: allFromUsd({ ...perUsd, GHS: 15 }), fetchedAt: now - 1000, providerUpdatedAt: null, source: 'x' },
    parallel: { ngnPer: { ...official, USD: 1600 }, label: 'Parallel (estimate)', detail: '', isEstimate: true },
    lastAttemptAt: now - 1000,
    lastError: null,
  };

  it('is fresh within the TTL and stale after', () => {
    expect(isStale(state, now)).toBe(false);
    expect(isStale(state, now + RATE_TTL_MS)).toBe(true);
    expect(isStale(null, now)).toBe(true);
  });

  it('backs off after a failed attempt', () => {
    const failed: RateState = { ...state, official: null, lastAttemptAt: now - 1000 };
    expect(shouldFetch(failed, now)).toBe(false);
    expect(shouldFetch(failed, now + 10 * 60 * 1000)).toBe(true);
    expect(shouldFetch(null, now)).toBe(true);
  });

  it('picks the table for the selected mode', () => {
    expect(activeTable(state, DEFAULT_SETTINGS)?.ngnPer.USD).toBe(1500);
    expect(activeTable(state, { ...DEFAULT_SETTINGS, mode: 'parallel' })?.ngnPer.USD).toBe(1600);
    expect(activeTable({ ...state, official: null }, DEFAULT_SETTINGS)).toBeNull();
  });
});

describe('all-currency rates', () => {
  it('keeps every ISO code from the provider, in naira', () => {
    const all = allFromUsd({ USD: 1, NGN: 1500, GHS: 15, btc: 0.00001, BAD: 0 });
    expect(all).toEqual({ USD: 1500, GHS: 100 });
  });

  it('fetchOfficial returns the full list alongside the page currencies', async () => {
    const res = { ok: true, status: 200, json: async () => ({ result: 'success', rates: { ...perUsd, GHS: 15 } }) };
    const q = await fetchOfficial(vi.fn(async () => res as unknown as Response), OFFICIAL_PROVIDERS.slice(0, 1), 1);
    expect(q.all?.GHS).toBeCloseTo(100, 6);
  });

  it('treats rates saved without the full list as stale', () => {
    const now = 10_000_000;
    const old: RateState = {
      official: { ngnPer: official, fetchedAt: now - 1000, providerUpdatedAt: null, source: 'x' },
      parallel: null,
      lastAttemptAt: now - 1000,
      lastError: null,
    };
    expect(isStale(old, now)).toBe(true);
  });

  it('rateFor follows the active mode for any currency', () => {
    const state: RateState = {
      official: { ngnPer: official, all: allFromUsd({ ...perUsd, GHS: 15 }), fetchedAt: 1, providerUpdatedAt: null, source: 'x' },
      parallel: { ngnPer: { ...official, USD: 1650 }, label: 'Parallel', detail: '', isEstimate: true },
      lastAttemptAt: 1,
      lastError: null,
    };
    expect(rateFor('GHS', state, DEFAULT_SETTINGS)).toBeCloseTo(100, 6);
    expect(rateFor('GBP', state, DEFAULT_SETTINGS)).toBeCloseTo(2000, 6);
    // Parallel is 10% above official on USD, so GHS moves by the same 10%.
    expect(rateFor('GHS', state, { ...DEFAULT_SETTINGS, mode: 'parallel' })).toBeCloseTo(110, 6);
    expect(rateFor('XYZ', state, DEFAULT_SETTINGS)).toBeNull();
    expect(rateFor('USD', null, DEFAULT_SETTINGS)).toBeNull();
  });
});
