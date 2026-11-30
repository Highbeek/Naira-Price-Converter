import { CURRENCIES } from '../lib/currencies';
import { formatNaira, formatRate } from '../lib/converter';
import { type Message, type PageStatus, siteKey } from '../lib/messages';
import {
  type RateMode,
  type RateState,
  type Settings,
  STORAGE_KEYS,
  activeTable,
  isStale,
  rateFor,
  withDefaults,
} from '../lib/rates';
import { timeAgo } from '../lib/time';
import { type CurrencyEntry, describe, parseAmountInput, searchCurrencies } from './currency-search';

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
  renderChips();
  renderAmount();
  $('hero-tag').hidden = !table?.isEstimate;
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

/** The six page currencies, plus the selected one if it came from search. */
function renderChips(): void {
  const cur = settings.popupCurrency;
  const codes: string[] = [...CURRENCIES];
  if (!codes.includes(cur)) codes.push(cur);
  $('currencies').replaceChildren(
    ...codes.map((c) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(c === cur));
      b.title = describe(c).name;
      b.textContent = c;
      b.addEventListener('click', () => void save({ popupCurrency: c }));
      return b;
    }),
  );
}

/** Headline: the typed amount of the selected currency, in naira. */
function renderAmount(): void {
  const cur = describe(settings.popupCurrency);
  $('amount-symbol').textContent = cur.symbol === cur.code ? '' : cur.symbol;
  $('amount-code').textContent = cur.code;
  const rate = rateFor(cur.code, state, settings);
  const amount = parseAmountInput($<HTMLInputElement>('amount').value);
  $('hero-rate').textContent = rate && amount !== null ? formatNaira(amount * rate) : '—';
  $('hero-sub').textContent = rate
    ? `${cur.name} · 1 ${cur.code} = ${formatRate(rate)}`
    : state?.official
      ? `No rate for ${cur.code} yet. Try Refresh.`
      : '';
}

/* ------------------------------- search ------------------------------- */

let results: CurrencyEntry[] = [];
let activeIndex = 0;

function availableCodes(): string[] {
  const all = state?.official?.all;
  return all ? Object.keys(all) : [...CURRENCIES];
}

function renderResults(): void {
  const input = $<HTMLInputElement>('search');
  const list = $('results');
  const open = results.length > 0 || input.value.trim() !== '';
  list.hidden = !open;
  input.setAttribute('aria-expanded', String(open));
  if (!results.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'No matching currency';
    list.replaceChildren(li);
    input.removeAttribute('aria-activedescendant');
    return;
  }
  list.replaceChildren(
    ...results.map((r, i) => {
      const li = document.createElement('li');
      li.id = `result-${i}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === activeIndex));
      const code = document.createElement('span');
      code.className = 'r-code';
      code.textContent = r.code;
      const name = document.createElement('span');
      name.className = 'r-name';
      name.textContent = r.name;
      const rate = rateFor(r.code, state, settings);
      const val = document.createElement('span');
      val.className = 'r-rate';
      val.textContent = rate ? formatNaira(rate) : '';
      li.append(code, name, val);
      li.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the input
      li.addEventListener('click', () => pick(r.code));
      return li;
    }),
  );
  input.setAttribute('aria-activedescendant', `result-${activeIndex}`);
}

function pick(code: string): void {
  const input = $<HTMLInputElement>('search');
  input.value = '';
  results = [];
  $('results').hidden = true;
  input.setAttribute('aria-expanded', 'false');
  void save({ popupCurrency: code });
  $<HTMLInputElement>('amount').focus();
}

function bindSearch(): void {
  const input = $<HTMLInputElement>('search');
  input.addEventListener('input', () => {
    results = searchCurrencies(input.value, availableCodes());
    activeIndex = 0;
    if (input.value.trim()) renderResults();
    else {
      $('results').hidden = true;
      input.setAttribute('aria-expanded', 'false');
    }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!results.length) return;
      e.preventDefault();
      activeIndex = (activeIndex + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      renderResults();
    } else if (e.key === 'Enter' && results[activeIndex]) {
      e.preventDefault();
      pick(results[activeIndex]!.code);
    } else if (e.key === 'Escape' && input.value) {
      e.preventDefault(); // clear the search instead of closing the popup
      input.value = '';
      input.dispatchEvent(new Event('input'));
    }
  });
  input.addEventListener('blur', () => {
    $('results').hidden = true;
    input.setAttribute('aria-expanded', 'false');
  });
  input.addEventListener('focus', () => {
    if (input.value.trim()) renderResults();
  });
}

function bind(): void {
  bindSearch();
  $<HTMLInputElement>('amount').addEventListener('input', renderAmount);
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
