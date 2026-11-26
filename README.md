# Naira Price Converter

A Chrome / Edge extension (Manifest V3) that shows the **naira equivalent next to every USD, GBP and EUR price** on any web page: Amazon, AliExpress, Steam, Udemy, SaaS pricing pages, and anywhere else.

```
$49.99 ≈ ₦68,328        £9.99/mo ≈ ₦17,889/mo        16,99€ ≈ ₦25,451
```

- **Inline and small.** A green badge sits right after each price. Hover it to see the breakdown: amount, rate used, the other rate for comparison, and how fresh the rate is.
- **Official or parallel.** Switch between the official market rate and a clearly labelled *parallel-market estimate* from the toolbar popup.
- **Per-site switch.** Turn it off for any site with one click.
- **Private.** Prices are read and converted inside your browser. The only network request is the exchange-rate fetch (see [Privacy](#privacy)).
- **Light.** About 13 KB of content script, no frameworks, work done in idle time slices.

Supported currencies: USD (`$`, `US$`, `USD`), GBP (`£`, `GBP`), EUR (`€`, `EUR`), plus CAD (`C$`, `CA$`) and AUD (`A$`, `AU$`). Other dollars (`R$`, `HK$`, `NZ$`, `S$`, `MX$`...) are deliberately left alone so they are never mistaken for US dollars.

---

## Install (developer mode)

Requirements: Node 20+.

```bash
npm install
```

```bash
npm run build
```

Then:

1. Open `chrome://extensions` (Edge: `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose the `dist/` folder.
4. Pin the ₦ icon to the toolbar. Visit any page with dollar/pound/euro prices.

After code changes, run `npm run build` again and press the reload icon on the extension card. `npm run watch` rebuilds the scripts on save (HTML/CSS are copied once at start).

### Scripts

| Command | What it does |
| --- | --- |
| `npm run build` | Bundle `src/` into `dist/` (esbuild) and copy `public/`, HTML and CSS |
| `npm test` | Unit tests (Vitest): parser, converter, rates, DOM scanner |
| `npm run typecheck` | `tsc --noEmit` in strict mode |
| `npm run icons` | Regenerate `public/icons/icon-{16,32,48,128}.png` |
| `npm run zip` | Build and pack `dist/` into `naira-price-converter-<version>.zip` for store upload |

Why esbuild and not Vite: an MV3 extension here is three tiny bundles (a classic IIFE content script, an ES-module service worker, a popup script) with no dev server or HMR needed. esbuild does that in ~20 ms with a 40-line script and no plugins.

### Previewing without installing

`demo/` has a sample store page and the popup wired to a stubbed `chrome.*` API with fixed rates. Serve the project folder (for example `python3 -m http.server 5179`) and open `http://127.0.0.1:5179/demo/index.html` or `/demo/popup.html` after a build. These pages are also handy for store screenshots. `demo/` is not part of the extension.

---

## How rates work

### Official rate

Fetched by the background service worker from **[ExchangeRate-API's Open Access endpoint](https://www.exchangerate-api.com/docs/free)**:

```
GET https://open.er-api.com/v6/latest/USD
```

- Free, no API key, CORS-enabled, updated once a day. Attribution to ExchangeRate-API is required and is shown in the popup footer.
- One request returns NGN, GBP, EUR, CAD and AUD per US dollar; naira rates for the other currencies are cross rates (`NGN per GBP = NGN per USD ÷ GBP per USD`).
- **Fallback:** if it fails, [fawazahmed0/exchange-api](https://github.com/fawazahmed0/exchange-api) via jsDelivr (`https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json`), also free and key-less.
- Responses are sanity-checked (each rate must be between ₦50 and ₦1,000,000) before being stored, so a broken feed can't put wild numbers on pages.

What "official" means here: these feeds report the interbank / official-market mid rate. Since the 2023–24 unification of Nigeria's FX windows this tracks the CBN-published NFEM rate closely, but it is **not** pulled from the CBN itself (the CBN has no free, stable, machine-readable API). Treat badges as a good guide, not a quote from your bank.

### Caching

- Stored in `chrome.storage.local` under `npc:rates`, with a **1 hour TTL** (`RATE_TTL_MS` in `src/lib/rates.ts`).
- Refreshed on install, on browser start, by a 60-minute `chrome.alarms` alarm, and when a page or the popup finds the cache stale.
- After a failed fetch it waits 5 minutes before retrying, and keeps showing the last good rates; the popup shows the error and how old the rates are.
- "Refresh" in the popup forces a fetch.

### Parallel-market rate (estimate)

There is **no official or free machine-readable source** for the Nigerian parallel ("street"/BDC) rate, so the extension does not pretend to have one and does not scrape any site. Every parallel figure is labelled **estimate** in the popup and the tooltip. Two built-in sources:

| Source | How it works |
| --- | --- |
| **Official + premium %** (default) | Official rate × (1 + premium). Default premium is **2%**: a placeholder assumption, not market data. Set your own in the popup. |
| **My own rate** | Enter what you're actually paying (₦ per $1). GBP/EUR/CAD/AUD are scaled by the same ratio using official cross rates. |

#### Adding a real parallel source

Parallel sources are adapters (`src/lib/rates.ts`):

```ts
export interface ParallelRateAdapter {
  id: string;          // stored in settings.parallelSource
  label: string;       // shown in UI
  getRates(ctx: {
    official: NgnRates;  // current official ₦ per unit, all currencies
    settings: Settings;
    fetch: typeof fetch;
  }): Promise<{ ngnPer: NgnRates; detail: string }> | { ngnPer: NgnRates; detail: string };
}
```

To plug one in (for example your own backend or a licensed feed):

1. Implement the interface and add it to `PARALLEL_ADAPTERS`.
2. Add a radio option for it in `src/popup/popup.html`.
3. If it calls a server without CORS headers, add that origin to `host_permissions` in `public/manifest.json`.
4. Update the [Privacy](#privacy) section and the store listing's privacy answers.

Adapters run in the service worker, results are sanity-checked, and if an adapter throws the premium estimate is used instead. There is a test showing a custom adapter in `tests/rates.test.ts`.

---

## How price detection works

- `src/lib/parser.ts` finds prices in text: `$1,299.99`, `US$ 20`, `US $12.34`, `USD 20`, `20 USD`, `£9.99/mo`, `$8/user/month`, `$99 per year`, `€1.299,99`, `12,99 €`, `1 299,99 €` (non-breaking spaces), `$5k`, `$1.2M`, `$3 billion`, ranges, and more. It decides whether `,`/`.` are thousands or decimal separators from context (`€1.299` = 1299, `$1.299` = 1.299, `12,99` = 12.99).
- It rejects things that look like prices but aren't: `$HOME`, `R$ 50`, `HK$100`, `USDT 50`, `EURO2024`, version numbers, phone numbers, and prices already in naira.
- `src/content/scanner.ts` walks the page's text nodes and:
  - **never modifies or splits page text.** The badge is a sibling element inserted after the text node, so React/Vue pages keep working;
  - remembers each processed node in a `WeakMap` with the text it had, and only looks again if that text changes (badges update in place when a price changes, e.g. picking a different size on Amazon);
  - handles **prices split across elements** (Amazon's `$` `49` `.` `99`, AliExpress's `US $` `12` `.` `34`, `$12<sup>99</sup>`) by putting one badge on the smallest element holding the whole price;
  - skips `script`, `style`, inputs, `textarea`, `code`/`pre`, `contenteditable`, SVG, and screen-reader-only copies (`.a-offscreen`, `.sr-only`, `.visually-hidden`...);
  - watches for new content with one `MutationObserver` (infinite scroll, lazy-loaded results), batches mutations, and processes them in ≤8 ms idle-time slices;
  - ignores its own badges, so it never reacts to its own changes.
- Badges are a custom element (`<naira-price>`) styled with `all: initial` and `display: inline-block`, so site CSS doesn't restyle them and a parent's strikethrough doesn't run through them. One shared tooltip is created on first hover and built with `textContent` only.
- The content script runs in the top frame only, at `document_idle`.

---

## Privacy

- **No data leaves your browser except the exchange-rate request.** The service worker fetches `https://open.er-api.com/v6/latest/USD` (or the jsDelivr fallback). That request carries no page content, URL, cookies (`credentials: 'omit'`) or identifiers, only what any browser request carries (IP address, user agent).
- Page text is read locally to find prices and is never stored or sent anywhere.
- Stored locally in `chrome.storage.local`: your settings (rate mode, premium %, manual rate, list of sites you switched off) and the cached rates. Nothing is synced or sent.
- No analytics, no tracking, no ads, no remote code.
- Permissions: `storage` (settings and cache), `alarms` (hourly refresh). The content script needs to run on all `http`/`https` pages because prices can appear anywhere; it only reads text and inserts badges.

---

## Chrome Web Store listing checklist

Publishing and the developer account are yours to do. Everything here is prepared or listed.

**Package**
- [ ] Bump `version` in `public/manifest.json` (and `package.json`).
- [ ] `npm test && npm run typecheck && npm run zip` → upload `naira-price-converter-<version>.zip`.
- [ ] Load the zip's contents unpacked once more and check a few real sites (Amazon, AliExpress, Udemy, a SaaS pricing page, Steam).

**Icons** (in `public/icons/`, generated by `npm run icons`)
- [x] 16×16 (toolbar), 32×32, 48×48 (extensions page), 128×128 (store and install dialog).
- [ ] Optional: replace with a designer-made icon; keep ~16 px transparent padding on the 128 px version per store guidelines.

**Store graphics** (not in the repo; make these)
- [ ] At least 1, up to 5 **screenshots**, 1280×800 or 640×400 PNG/JPEG. Suggested: (1) an Amazon product page with badges, (2) the hover tooltip, (3) the popup in Official mode, (4) the popup in Parallel mode with the estimate settings, (5) a SaaS pricing page with `/mo` prices. The `demo/` pages work for (2)–(4).
- [ ] **Small promo tile** 440×280 (required for featuring).
- [ ] Optional marquee 1400×560.

**Listing text**
- [ ] Name: *Naira Price Converter* (≤75 chars).
- [ ] Summary (≤132 chars), e.g.: *See the naira price next to every dollar, pound and euro price on the web. Official or parallel rate. Private and fast.*
- [ ] Description, e.g.:

  > Shopping on Amazon, AliExpress or Steam, or checking SaaS and course prices? Naira Price Converter shows the naira equivalent right next to every USD, GBP and EUR price, so you stop converting in your head at the wrong rate.
  >
  > • Small badge next to each price; hover for the full breakdown
  > • Switch between the official rate and a parallel-market estimate (set your own premium or your exact rate)
  > • Turn it off for any site with one click
  > • Rates refresh hourly; works on dynamic pages and infinite scroll
  > • Private: prices never leave your browser. The only network request is the daily exchange-rate fetch. No tracking, no ads.
  >
  > Parallel-market figures are estimates; there is no official source for them.

- [ ] Category: *Shopping* (or *Tools*). Language: English.

**Privacy tab**
- [ ] Single purpose: "Show naira equivalents of foreign-currency prices on web pages."
- [ ] Permission justifications: `storage`: save settings and cached rates; `alarms`: refresh rates hourly; host access (content script on all sites): prices can appear on any site, the script only reads page text locally to find prices and inserts badges.
- [ ] Remote code: **No**.
- [ ] Data usage: collects **no** user data. Tick the three certifications (not sold, not used for unrelated purposes, not used for creditworthiness).
- [ ] Privacy policy URL: host the [Privacy](#privacy) section somewhere public (e.g. your portfolio site or a GitHub Pages page) and link it.

**Edge Add-ons** (optional): the same zip works. Submit at Partner Center with the same listing text and screenshots.

---

## Project layout

```
public/            manifest.json, icons (copied to dist/)
src/lib/           parser, converter, rates & adapters, currencies (pure, unit-tested)
src/content/       content script: scanner (DOM), tooltip, styles
src/background/    service worker: fetch + cache rates
src/popup/         toolbar popup
tests/             Vitest: parser, converter, rates, scanner (jsdom)
scripts/           build, icons, zip
demo/              local preview pages with a chrome.* stub (not shipped)
```

## License

MIT
