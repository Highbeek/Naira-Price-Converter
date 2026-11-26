import { CURRENCIES, CURRENCY_SYMBOL } from '../lib/currencies';
import { formatNaira } from '../lib/converter';
import { type Message, type PageStatus, siteKey } from '../lib/messages';
import {
  type RateMode,
  type RateState,
  type Settings,
  STORAGE_KEYS,
  activeTable,
  isStale,
  withDefaults,
} from '../lib/rates';
import { timeAgo } from '../lib/time';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let settings: Settings = withDefaults(undefined);
let state: RateState | null = null;
let host: string | null = null;

async function load(): Promise<void> {
  const got = await chrome.storage.local.get([STORAGE_KEYS.settings, STORAGE_KEYS.rates]);
  settings = withDefaults(got[STORAGE_KEYS.settings] as Partial<Settings> | undefined);
  state = (got[STORAGE_KEYS.rates] as RateState | undefined) ?? null;
}

async function save(patch: Partial<Settings>): Promise<void> {
  settings = { ...settings, ...patch };
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: settings });
  render();
}

async function detectSite(): Promise<PageStatus | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return null;
  try {
    return (await chrome.tabs.sendMessage(tab.id, { type: 'npc:status' } satisfies Message)) as PageStatus;
  } catch {
    return null; // chrome:// pages, the Web Store, PDFs, or a tab opened before install
  }
}

function render(): void {
  // Site switch
  const toggle = $<HTMLInputElement>('site-toggle');
  if (host) {
    $('site-host').textContent = host;
    toggle.disabled = false;
    toggle.checked = !settings.disabledSites.includes(host);
  } else {
    $('site-host').textContent = 'Not available on this page';
    toggle.disabled = true;
    toggle.checked = false;
  }

  // Mode
  for (const b of document.querySelectorAll<HTMLButtonElement>('.seg button')) {
    b.setAttribute('aria-checked', String(b.dataset.mode === settings.mode));
  }

  // Rates
  const table = activeTable(state, settings);
  const cur = settings.popupCurrency;
  $('hero-label').textContent = `${CURRENCY_SYMBOL[cur]}1 =`;
  $('hero-rate').textContent = table ? formatNaira(table.ngnPer[cur]) : '—';
  $('hero-tag').hidden = !table?.isEstimate;
  for (const b of document.querySelectorAll<HTMLButtonElement>('#currencies button')) {
    b.setAttribute('aria-checked', String(b.dataset.currency === cur));
  }
  $('rate-detail').textContent = table?.detail ?? '';

  const official = state?.official;
  $('updated').textContent = official
    ? `Updated ${timeAgo(official.providerUpdatedAt ?? official.fetchedAt)}`
    : 'No rates yet';
  const err = $('error');
  err.hidden = !state?.lastError;
  err.textContent = state?.lastError
    ? `Couldn't refresh rates${official ? ', showing the last good ones' : ''}. ${state.lastError}`
    : '';

  // Parallel settings
  $('parallel-card').hidden = settings.mode !== 'parallel';
  for (const r of document.querySelectorAll<HTMLInputElement>('input[name=psource]')) {
    r.checked = r.value === settings.parallelSource;
  }
  const premium = $<HTMLInputElement>('premium');
  if (document.activeElement !== premium) premium.value = String(settings.parallelPremiumPct);
  const manual = $<HTMLInputElement>('manual');
  if (document.activeElement !== manual) manual.value = settings.parallelManualUsd ? String(settings.parallelManualUsd) : '';
}

async function refresh(force: boolean): Promise<void> {
  const btn = $<HTMLButtonElement>('refresh');
  btn.disabled = true;
  btn.textContent = 'Refreshing…';
  try {
    await chrome.runtime.sendMessage({ type: force ? 'npc:refreshRates' : 'npc:ensureRates' } satisfies Message);
  } finally {
    await load();
    btn.disabled = false;
    btn.textContent = 'Refresh';
    render();
  }
}

function buildCurrencyChips(): void {
  $('currencies').replaceChildren(
    ...CURRENCIES.map((c) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.dataset.currency = c;
      b.textContent = c;
      b.addEventListener('click', () => void save({ popupCurrency: c }));
      return b;
    }),
  );
}

function bind(): void {
  buildCurrencyChips();
  $<HTMLInputElement>('site-toggle').addEventListener('change', (e) => {
    if (!host) return;
    const on = (e.target as HTMLInputElement).checked;
    const others = settings.disabledSites.filter((h) => h !== host);
    void save({ disabledSites: on ? others : [...others, host] });
  });

  for (const b of document.querySelectorAll<HTMLButtonElement>('.seg button')) {
    b.addEventListener('click', () => void save({ mode: b.dataset.mode as RateMode }));
  }

  for (const r of document.querySelectorAll<HTMLInputElement>('input[name=psource]')) {
    r.addEventListener('change', () => void save({ parallelSource: r.value }));
  }

  $<HTMLInputElement>('premium').addEventListener('change', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    if (Number.isFinite(v) && v >= 0 && v <= 200) void save({ parallelPremiumPct: v, parallelSource: 'premium' });
  });

  $<HTMLInputElement>('manual').addEventListener('change', (e) => {
    const raw = (e.target as HTMLInputElement).value.trim();
    const v = Number(raw);
    if (raw === '') void save({ parallelManualUsd: null, parallelSource: 'premium' });
    else if (Number.isFinite(v) && v > 0) void save({ parallelManualUsd: v, parallelSource: 'manual' });
  });

  $('refresh').addEventListener('click', () => void refresh(true));

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[STORAGE_KEYS.rates]) state = (changes[STORAGE_KEYS.rates]!.newValue as RateState) ?? null;
    if (changes[STORAGE_KEYS.settings]) settings = withDefaults(changes[STORAGE_KEYS.settings]!.newValue as Partial<Settings>);
    render();
  });
}

async function main(): Promise<void> {
  bind();
  await load();
  const status = await detectSite();
  host = status ? siteKey(status.host) : null;
  render();
  if (status) {
    $('site-status').textContent = status.enabled
      ? `${status.converted} price${status.converted === 1 ? '' : 's'} converted on this page`
      : 'Off for this site';
  }
  if (isStale(state)) void refresh(false);
}

void main();
