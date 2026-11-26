/**
 * Content script entry. Reads settings and cached rates from chrome.storage
 * (never the network), and runs the Scanner while this site is enabled.
 */
import { type PageStatus, siteKey } from '../lib/messages';
import type { Message } from '../lib/messages';
import { type RateState, type Settings, STORAGE_KEYS, activeTable, isStale, officialTable, withDefaults } from '../lib/rates';
import { Scanner } from './scanner';
import { installTooltip } from './tooltip';

const host = siteKey(location.hostname);

/** Shops that price in yuan and write it as a bare "¥". */
const YUAN_SITES = ['taobao.com', 'tmall.com', '1688.com', 'jd.com', 'pinduoduo.com', 'yangkeduo.com'];

/**
 * A bare "¥" is yuan on Chinese-language pages and Chinese shops, and is left
 * alone everywhere else (it is more often Japanese yen, which we don't convert).
 */
function bareYenIsYuan(): boolean {
  const h = location.hostname;
  if (h.endsWith('.cn') || YUAN_SITES.some((s) => h === s || h.endsWith(`.${s}`))) return true;
  return /^zh\b/i.test(document.documentElement.lang || '');
}
let settings: Settings = withDefaults(undefined);
let state: RateState | null = null;
let scanner: Scanner | null = null;
let removeTooltip: (() => void) | null = null;

const isEnabled = () => !settings.disabledSites.includes(host);

function apply(): void {
  const table = activeTable(state, settings);
  if (!isEnabled() || !table) {
    scanner?.stop();
    scanner = null;
    removeTooltip?.();
    removeTooltip = null;
    return;
  }
  if (scanner) {
    scanner.refreshLabels();
    return;
  }
  const s = new Scanner(document, {
    getRates: () => activeTable(state, settings)?.ngnPer ?? null,
    parse: { bareYen: bareYenIsYuan() ? 'CNY' : null },
  });
  scanner = s;
  s.start();
  removeTooltip = installTooltip(
    document,
    (badge) => s.matchesFor(badge),
    () => {
      const active = activeTable(state, settings);
      if (!active || !state?.official) return null;
      const other =
        settings.mode === 'parallel' ? officialTable(state.official) : (state.parallel ?? null);
      return { active, other, updatedAt: state.official.providerUpdatedAt ?? state.official.fetchedAt };
    },
  );
}

async function init(): Promise<void> {
  if (!document.body || !(document instanceof HTMLDocument)) return;
  const got = await chrome.storage.local.get([STORAGE_KEYS.settings, STORAGE_KEYS.rates]);
  settings = withDefaults(got[STORAGE_KEYS.settings] as Partial<Settings> | undefined);
  state = (got[STORAGE_KEYS.rates] as RateState | undefined) ?? null;
  if (isStale(state)) {
    // Ask the service worker to refresh; the result arrives via storage.onChanged.
    chrome.runtime.sendMessage({ type: 'npc:ensureRates' } satisfies Message).catch(() => {});
  }
  apply();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  let touched = false;
  if (changes[STORAGE_KEYS.settings]) {
    settings = withDefaults(changes[STORAGE_KEYS.settings]!.newValue as Partial<Settings> | undefined);
    touched = true;
  }
  if (changes[STORAGE_KEYS.rates]) {
    state = (changes[STORAGE_KEYS.rates]!.newValue as RateState | undefined) ?? null;
    touched = true;
  }
  if (touched) apply();
});

chrome.runtime.onMessage.addListener((msg: Message, _sender, sendResponse) => {
  if (msg?.type === 'npc:status') {
    const status: PageStatus = { host, enabled: isEnabled(), converted: scanner?.count ?? 0 };
    sendResponse(status);
  }
  return false;
});

void init();
