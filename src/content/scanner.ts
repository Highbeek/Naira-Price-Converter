/**
 * Finds prices in the page and puts a small naira badge next to each one.
 *
 * Rules that keep it light and layout-safe:
 *  - Page text is never modified or split. A badge is inserted as a sibling
 *    right after the text node (or appended inside a small price element), so
 *    frameworks like React that hold references to text nodes keep working.
 *  - Each text node / price element is remembered in a WeakMap with the text
 *    it had when processed; it is only looked at again if that text changes.
 *  - Work runs in small time slices (idle callbacks), and DOM mutations are
 *    batched, so long or infinitely-scrolling pages never block the main thread.
 */
import type { NgnRates } from '../lib/converter';
import { badgeLabel } from '../lib/converter';
import { HAS_CURRENCY_MARK, MAYBE_PRICE, type ParseOptions, type PriceMatch, findPrices, parseWholePrice } from '../lib/parser';

export const BADGE_TAG = 'naira-price';

const SKIP_TAGS = new Set([
  'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'CODE', 'PRE', 'KBD',
  'SAMP', 'VAR', 'TEMPLATE', 'IFRAME', 'CANVAS', 'HEAD', 'TITLE', 'svg', 'SVG', 'math', 'MATH',
  BADGE_TAG.toUpperCase(),
]);
/** Visually-hidden duplicates of prices (screen-reader copies); badges there would be invisible noise. */
const HIDDEN_CLASSES = ['a-offscreen', 'aok-offscreen', 'sr-only', 'visually-hidden', 'screen-reader-text', 'visuallyhidden'];
const SKIP_SELECTOR = [
  ...[...SKIP_TAGS].map((t) => t.toLowerCase()),
  '[contenteditable]',
  '[hidden]',
  ...HIDDEN_CLASSES.map((c) => `.${c}`),
].join(',');

/** A text node that is only a currency marker: "$", "US $", "£", "EUR". */
const LONE_SYMBOL = /^\s*(?:[A-Z]{0,3}\s?\$|£|€|(?:CN)?[¥￥]|USD|GBP|EUR|CAD|AUD|CNY|RMB)\s*$/;
/** Element text that starts with digits (a split-off fraction or whole part). */
const STARTS_WITH_DIGIT = /^\s*[.,]?\d/;
/** Classes sites use for the cents part of a split price. */
const FRACTION_HINT = /fraction|cents|decimal|minor/i;
/** How far up from a currency symbol we look for the element holding the whole price. */
const SPLIT_MAX_DEPTH = 3;

interface Processed {
  value: string;
  badge: HTMLElement | null;
}

type Idle = (cb: () => void) => void;
const defaultIdle: Idle =
  typeof requestIdleCallback === 'function'
    ? (cb) => requestIdleCallback(() => cb(), { timeout: 500 })
    : (cb) => setTimeout(cb, 16);

export interface ScannerOptions {
  getRates: () => NgnRates | null;
  /** Called after badges are added or removed. */
  onChange?: (count: number) => void;
  idle?: Idle;
  /** Max ms of work per slice. */
  sliceMs?: number;
  /** Page-dependent parsing choices, e.g. what a bare "¥" means. */
  parse?: ParseOptions;
}

export class Scanner {
  private texts = new WeakMap<Text, Processed>();
  private splits = new WeakMap<Element, Processed>();
  private data = new WeakMap<HTMLElement, PriceMatch[]>();
  private badges = new Set<HTMLElement>();

  private queue = new Set<Node>();
  private walker: TreeWalker | null = null;
  private scheduled = false;
  private observer: MutationObserver | null = null;
  private stopped = false;

  constructor(
    private doc: Document,
    private opts: ScannerOptions,
  ) {}

  get count(): number {
    return this.badges.size;
  }

  /** Start: queue the whole body and watch for changes. */
  start(): void {
    const body = this.doc.body;
    if (!body) return;
    this.stopped = false;
    this.enqueue(body);
    this.observer = new MutationObserver((records) => this.onMutations(records));
    this.observer.observe(body, { childList: true, subtree: true, characterData: true });
  }

  /** Stop watching and remove every badge we added. */
  stop(): void {
    this.stopped = true;
    this.observer?.disconnect();
    this.observer = null;
    this.queue.clear();
    this.walker = null;
    for (const b of this.badges) b.remove();
    this.badges.clear();
    this.texts = new WeakMap();
    this.splits = new WeakMap();
    this.opts.onChange?.(0);
  }

  /** Re-render every badge label (rates or mode changed). */
  refreshLabels(): void {
    const rates = this.opts.getRates();
    if (!rates) return;
    for (const b of this.badges) {
      const matches = this.data.get(b);
      const label = matches && badgeLabel(matches, rates);
      if (label && b.textContent !== label) b.textContent = label;
    }
  }

  matchesFor(badge: Element): PriceMatch[] | undefined {
    return this.data.get(badge as HTMLElement);
  }

  /** Synchronously process a subtree (used by tests and small updates). */
  scanNow(root: Node = this.doc.body): void {
    this.enqueue(root, false);
    while (this.step()) {
      /* drain */
    }
  }

  /* ---------------------------- scheduling ---------------------------- */

  private enqueue(node: Node, schedule = true): void {
    if (this.stopped) return;
    this.queue.add(node);
    if (schedule) this.schedule();
  }

  private schedule(): void {
    if (this.scheduled || this.stopped) return;
    this.scheduled = true;
    (this.opts.idle ?? defaultIdle)(() => {
      this.scheduled = false;
      const end = now() + (this.opts.sliceMs ?? 8);
      let more = true;
      const before = this.badges.size;
      while (more && now() < end) more = this.step();
      if (this.badges.size !== before) this.opts.onChange?.(this.badges.size);
      if (more) this.schedule();
    });
  }

  /** Process one text node. Returns false when there is no work left. */
  private step(): boolean {
    if (this.stopped) return false;
    if (!this.walker) {
      const next = this.queue.values().next();
      if (next.done) return false;
      const node = next.value;
      this.queue.delete(node);
      if (!node.isConnected) return true;
      if (node.nodeType === Node.TEXT_NODE) {
        const parent = node.parentElement;
        if (parent && !parent.closest(SKIP_SELECTOR)) this.processText(node as Text);
        this.recheckSplitAncestors(node);
        return true;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return true;
      const el = node as Element;
      if (el.parentElement?.closest(SKIP_SELECTOR) || isSkippedElement(el)) return true;
      this.recheckSplitAncestors(el);
      this.walker = this.doc.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode: filterNode,
      });
    }
    const t = this.walker.nextNode();
    if (!t) {
      this.walker = null;
      return true;
    }
    this.processText(t as Text);
    return true;
  }

  private onMutations(records: MutationRecord[]): void {
    for (const r of records) {
      if (r.type === 'characterData') {
        if (!inBadge(r.target)) this.enqueue(r.target);
        continue;
      }
      if (inBadge(r.target)) continue;
      let touched = false;
      r.addedNodes.forEach((n) => {
        if (n.nodeType === Node.ELEMENT_NODE && (n as Element).localName === BADGE_TAG) return;
        touched = true;
        this.enqueue(n);
      });
      if (!touched && r.removedNodes.length) {
        // Something inside a split price may have been removed: re-check it.
        let ownBadgeOnly = true;
        r.removedNodes.forEach((n) => {
          if (!(n.nodeType === Node.ELEMENT_NODE && (n as Element).localName === BADGE_TAG)) ownBadgeOnly = false;
        });
        if (!ownBadgeOnly) this.recheckSplitAncestors(r.target);
      }
    }
    this.pruneDisconnected();
  }

  private pruneDisconnected(): void {
    let changed = false;
    for (const b of this.badges) {
      if (!b.isConnected) {
        this.badges.delete(b);
        changed = true;
      }
    }
    if (changed) this.opts.onChange?.(this.badges.size);
  }

  /* ----------------------------- text nodes ---------------------------- */

  private processText(t: Text): void {
    const value = t.data;
    const prev = this.texts.get(t);
    if (prev && prev.value === value && (!prev.badge || prev.badge.isConnected)) return;

    let matches: PriceMatch[] = [];
    if (MAYBE_PRICE.test(value) && HAS_CURRENCY_MARK.test(value)) {
      matches = findPrices(value, this.opts.parse);
    }

    // "$12" followed by <sup>99</sup>: the full price spans elements.
    if (matches.length && endsAtTextEnd(value, matches[matches.length - 1]!) && nextStartsWithDigit(t)) {
      this.removeBadge(prev?.badge ?? null);
      this.texts.set(t, { value, badge: null });
      if (t.parentElement) this.processSplit(t.parentElement);
      return;
    }

    if (!matches.length) {
      this.removeBadge(prev?.badge ?? null);
      this.texts.set(t, { value, badge: null });
      if (LONE_SYMBOL.test(value) && t.parentElement) this.processSplit(t.parentElement);
      return;
    }

    const rates = this.opts.getRates();
    const label = rates && badgeLabel(matches, rates);
    if (!label || !t.parentNode) return;

    let badge = prev?.badge ?? null;
    if (!badge || !badge.isConnected) {
      badge = this.makeBadge();
      t.parentNode.insertBefore(badge, t.nextSibling);
    }
    this.setBadge(badge, matches, label);
    this.texts.set(t, { value, badge });
  }

  /* --------------------- prices split across elements --------------------- */

  private processSplit(start: Element): void {
    let el: Element | null = start;
    for (let depth = 0; el && depth <= SPLIT_MAX_DEPTH; depth++, el = el.parentElement) {
      if (el === this.doc.body || isSkippedElement(el)) return;
      const prev = this.splits.get(el);
      if (prev) {
        this.recheckSplit(el, prev);
        return;
      }
      const text = composeText(el);
      if (text.length > 40) return; // walked out of the price element
      const match = parseWholePrice(text, this.opts.parse);
      if (match) {
        const rates = this.opts.getRates();
        const label = rates && badgeLabel([match], rates);
        if (!label) return;
        const badge = this.makeBadge();
        el.appendChild(badge);
        this.setBadge(badge, [match], label);
        this.splits.set(el, { value: text, badge });
        return;
      }
    }
  }

  private recheckSplitAncestors(node: Node): void {
    let el: Element | null = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    for (let depth = 0; el && depth <= SPLIT_MAX_DEPTH + 1; depth++, el = el.parentElement) {
      const prev = this.splits.get(el);
      if (prev) {
        this.recheckSplit(el, prev);
        return;
      }
    }
  }

  private recheckSplit(el: Element, prev: Processed): void {
    const text = composeText(el);
    if (text === prev.value && prev.badge?.isConnected) return;
    const match = parseWholePrice(text, this.opts.parse);
    const rates = this.opts.getRates();
    const label = match && rates && badgeLabel([match], rates);
    if (!match || !label) {
      this.removeBadge(prev.badge);
      this.splits.delete(el);
      return;
    }
    let badge = prev.badge;
    if (!badge || !badge.isConnected) {
      badge = this.makeBadge();
      el.appendChild(badge);
    }
    this.setBadge(badge, [match], label);
    this.splits.set(el, { value: text, badge });
  }

  /* ------------------------------- badges ------------------------------ */

  private makeBadge(): HTMLElement {
    const b = this.doc.createElement(BADGE_TAG);
    b.setAttribute('data-npc', '');
    this.badges.add(b);
    return b;
  }

  private setBadge(badge: HTMLElement, matches: PriceMatch[], label: string): void {
    this.data.set(badge, matches);
    // Pick the badge theme once, when it is first placed, from the text around it.
    if (!badge.getAttribute('data-npc')) {
      badge.setAttribute('data-npc', hasLightText(badge.parentElement, this.doc) ? 'dark' : 'light');
    }
    if (badge.textContent !== label) badge.textContent = label;
  }

  private removeBadge(badge: HTMLElement | null): void {
    if (!badge) return;
    badge.remove();
    this.badges.delete(badge);
  }
}

/* ------------------------------- helpers ------------------------------- */

/**
 * True when the element's text is light, i.e. it sits on a dark background.
 * Reading the text colour is one style lookup; finding the real background
 * would mean walking ancestors past transparent layers and images.
 */
export function hasLightText(el: Element | null, doc: Document): boolean {
  const view = doc.defaultView;
  if (!el || !view) return false;
  const parts = view.getComputedStyle(el).color.match(/[\d.]+/g);
  if (!parts || parts.length < 3) return false;
  const [r, g, b] = parts.map(Number) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 150;
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function isSkippedElement(el: Element): boolean {
  if (SKIP_TAGS.has(el.tagName)) return true;
  if (el.hasAttribute('hidden') || el.hasAttribute('contenteditable')) return true;
  const cl = el.classList;
  for (const c of HIDDEN_CLASSES) if (cl.contains(c)) return true;
  return false;
}

function filterNode(node: Node): number {
  if (node.nodeType === Node.ELEMENT_NODE) {
    return isSkippedElement(node as Element) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
  }
  const v = (node as Text).data;
  // Keep digits-with-a-currency-mark and lone symbols (start of a split price).
  if (MAYBE_PRICE.test(v) ? HAS_CURRENCY_MARK.test(v) : LONE_SYMBOL.test(v)) return NodeFilter.FILTER_ACCEPT;
  return NodeFilter.FILTER_SKIP;
}

function inBadge(node: Node): boolean {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return !!el?.closest(BADGE_TAG);
}

function endsAtTextEnd(value: string, m: PriceMatch): boolean {
  return value.slice(m.end).trim() === '' && !m.period;
}

function nextStartsWithDigit(t: Text): boolean {
  let n = t.nextSibling;
  while (n && n.nodeType === Node.TEXT_NODE && (n as Text).data.trim() === '') n = n.nextSibling;
  if (!n || n.nodeType !== Node.ELEMENT_NODE || (n as Element).localName === BADGE_TAG) return false;
  return STARTS_WITH_DIGIT.test(n.textContent ?? '');
}

/**
 * Text of an element as a person reads it, skipping our badges and hidden
 * screen-reader copies, and inserting the decimal point that superscript cents
 * imply ("$12<sup>99</sup>" → "$12.99").
 */
export function composeText(root: Element): string {
  let out = '';
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (n.nodeType === Node.ELEMENT_NODE) {
        return isSkippedElement(n as Element) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const v = (n as Text).data;
    const parent = n.parentElement;
    const isFraction =
      parent && parent !== root && (parent.localName === 'sup' || FRACTION_HINT.test(parent.className));
    if (isFraction && /\d$/.test(out) && /^\d/.test(v.trim())) out += '.';
    out += isFraction ? v.trim() : v;
    if (out.length > 80) break;
  }
  return out.replace(/\s+/g, ' ').trim();
}
