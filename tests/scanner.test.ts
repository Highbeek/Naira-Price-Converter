// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { Scanner, composeText } from '../src/content/scanner';
import type { NgnRates } from '../src/lib/converter';

let rates: NgnRates = { USD: 1500, GBP: 1900, EUR: 1650, CAD: 1080, AUD: 980, CNY: 208 };
const immediate = (cb: () => void) => queueMicrotask(cb);
let scanner: Scanner | null = null;

function setup(html: string): Scanner {
  document.body.innerHTML = html;
  scanner = new Scanner(document, { getRates: () => rates, idle: immediate, sliceMs: 1000 });
  return scanner;
}
const badges = () => [...document.querySelectorAll('naira-price')].map((b) => b.textContent);
const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  scanner?.stop();
  scanner = null;
  rates = { USD: 1500, GBP: 1900, EUR: 1650, CAD: 1080, AUD: 980, CNY: 208 };
});

describe('Scanner', () => {
  it('adds a badge after a simple price without touching page text', () => {
    const s = setup('<p id="p">Only $10 today</p>');
    s.scanNow();
    const p = document.getElementById('p')!;
    expect(badges()).toEqual(['≈ ₦15,000']);
    expect(p.firstChild?.nodeValue).toBe('Only $10 today'); // text node intact
    expect(p.lastElementChild?.localName).toBe('naira-price');
  });

  it('keeps the billing period', () => {
    setup('<span>£9.99/mo</span>').scanNow();
    expect(badges()).toEqual(['≈ ₦18,981/mo']);
  });

  it('skips scripts, inputs, code, editable areas and screen-reader copies', () => {
    setup(`
      <script>var x = "$10";</script>
      <textarea>$10</textarea>
      <code>$10</code>
      <div contenteditable="true">$10</div>
      <span class="a-offscreen">$10</span>
      <span class="sr-only">$10</span>
      <span>$20</span>`).scanNow();
    expect(badges()).toEqual(['≈ ₦30,000']);
  });

  it('handles Amazon-style split prices once', () => {
    setup(`
      <span class="a-price">
        <span class="a-offscreen">$12.99</span>
        <span aria-hidden="true" id="vis"><span class="a-price-symbol">$</span><span class="a-price-whole">12<span class="a-price-decimal">.</span></span><span class="a-price-fraction">99</span></span>
      </span>`).scanNow();
    expect(badges()).toEqual(['≈ ₦19,485']);
    expect(document.querySelector('#vis > naira-price')).not.toBeNull();
  });

  it('handles superscript cents', () => {
    setup('<div class="price"><span>$12<sup>99</sup></span></div>').scanNow();
    expect(badges()).toEqual(['≈ ₦19,485']);
  });

  it('handles AliExpress-style "US $" + number spans', () => {
    setup('<div class="price"><span>US $</span><span>4</span><span>.</span><span>50</span></div>').scanNow();
    expect(badges()).toEqual(['≈ ₦6,750']);
  });

  it('is idempotent: scanning again adds nothing', () => {
    const s = setup('<p>$10</p><p>£1</p>');
    s.scanNow();
    s.scanNow();
    s.scanNow();
    expect(badges()).toHaveLength(2);
    expect(s.count).toBe(2);
  });

  it('picks up prices added later (MutationObserver)', async () => {
    const s = setup('<div id="list"></div>');
    s.start();
    await flush();
    const item = document.createElement('div');
    item.textContent = '€100';
    document.getElementById('list')!.appendChild(item);
    await flush();
    await flush();
    expect(badges()).toEqual(['≈ ₦165,000']);
  });

  it('updates the badge when the price text changes', async () => {
    const s = setup('<span id="p">$10</span>');
    s.start();
    await flush();
    document.getElementById('p')!.firstChild!.nodeValue = '$20';
    await flush();
    await flush();
    expect(badges()).toEqual(['≈ ₦30,000']);
  });

  it('updates a split price when its digits change', async () => {
    const s = setup('<span id="w"><span>$</span><span id="whole">12</span><span>.</span><span>00</span></span>');
    s.start();
    await flush();
    expect(badges()).toEqual(['≈ ₦18,000']);
    document.getElementById('whole')!.firstChild!.nodeValue = '20';
    await flush();
    await flush();
    expect(badges()).toEqual(['≈ ₦30,000']);
  });

  it('relabels when rates change, and removes everything on stop', () => {
    const s = setup('<p>$10</p>');
    s.scanNow();
    rates = { ...rates, USD: 2000 };
    s.refreshLabels();
    expect(badges()).toEqual(['≈ ₦20,000']);
    s.stop();
    expect(badges()).toEqual([]);
    expect(document.body.textContent?.trim()).toBe('$10');
  });
});

describe('composeText', () => {
  it('ignores our badges and hidden copies', () => {
    document.body.innerHTML =
      '<span id="x"><span class="sr-only">$1</span>$<b>5</b><naira-price>≈ ₦1</naira-price></span>';
    expect(composeText(document.getElementById('x')!)).toBe('$5');
  });
});

describe('badge theme', () => {
  const theme = () => document.querySelector('naira-price')?.getAttribute('data-npc');

  it('uses the light badge on ordinary dark-on-light text', () => {
    setup('<p style="color: #222">Only $10 today</p>').scanNow();
    expect(theme()).toBe('light');
  });

  it('uses the dark badge when the surrounding text is light', () => {
    setup('<p style="color: rgb(240, 240, 240)">Only $10 today</p>').scanNow();
    expect(theme()).toBe('dark');
  });
});
