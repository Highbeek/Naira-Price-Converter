/**
 * Background service worker. The only part of the extension that touches the
 * network: it fetches official FX rates (at most once per RATE_TTL_MS), works
 * out the parallel estimate, and stores both in chrome.storage.local. Content
 * scripts and the popup only read storage.
 */
import {
  type RateState,
  type Settings,
  STORAGE_KEYS,
  fetchOfficial,
  resolveParallel,
  shouldFetch,
  withDefaults,
} from '../lib/rates';
import type { Message } from '../lib/messages';

const ALARM = 'npc:refresh-rates';

async function readState(): Promise<{ state: RateState | null; settings: Settings }> {
  const got = await chrome.storage.local.get([STORAGE_KEYS.rates, STORAGE_KEYS.settings]);
  return {
    state: (got[STORAGE_KEYS.rates] as RateState | undefined) ?? null,
    settings: withDefaults(got[STORAGE_KEYS.settings] as Partial<Settings> | undefined),
  };
}

let inflight: Promise<RateState | null> | null = null;

/** Refresh official rates if stale (or `force`), then recompute the parallel table. */
function refresh(force = false): Promise<RateState | null> {
  inflight ??= (async () => {
    const { state, settings } = await readState();
    if (!force && !shouldFetch(state)) return state;
    const now = Date.now();
    let next: RateState;
    try {
      const official = await fetchOfficial(fetch, undefined, now);
      const parallel = await resolveParallel(official.ngnPer, settings);
      next = { official, parallel, lastAttemptAt: now, lastError: null };
    } catch (e) {
      // Keep serving the last good rates; the popup shows the error and age.
      next = {
        official: state?.official ?? null,
        parallel: state?.parallel ?? null,
        lastAttemptAt: now,
        lastError: e instanceof Error ? e.message : String(e),
      };
    }
    await chrome.storage.local.set({ [STORAGE_KEYS.rates]: next });
    return next;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/** Settings changed (e.g. new premium or manual rate): recompute parallel only, no fetch. */
async function recomputeParallel(): Promise<void> {
  const { state, settings } = await readState();
  if (!state?.official) return;
  try {
    const parallel = await resolveParallel(state.official.ngnPer, settings);
    await chrome.storage.local.set({ [STORAGE_KEYS.rates]: { ...state, parallel } });
  } catch {
    /* keep previous parallel table */
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void chrome.alarms.create(ALARM, { periodInMinutes: 60 });
  void refresh();
});

chrome.runtime.onStartup.addListener(() => {
  void refresh();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) void refresh();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[STORAGE_KEYS.settings]) return;
  const before = withDefaults(changes[STORAGE_KEYS.settings]!.oldValue as Partial<Settings> | undefined);
  const after = withDefaults(changes[STORAGE_KEYS.settings]!.newValue as Partial<Settings> | undefined);
  if (
    before.parallelSource !== after.parallelSource ||
    before.parallelPremiumPct !== after.parallelPremiumPct ||
    before.parallelManualUsd !== after.parallelManualUsd
  ) {
    void recomputeParallel();
  }
});

chrome.runtime.onMessage.addListener((msg: Message, _sender, sendResponse) => {
  if (msg?.type === 'npc:ensureRates' || msg?.type === 'npc:refreshRates') {
    refresh(msg.type === 'npc:refreshRates').then(
      (state) => sendResponse({ ok: true, state }),
      (e) => sendResponse({ ok: false, error: String(e) }),
    );
    return true; // async response
  }
  return false;
});
