import { describe, expect, it } from 'vitest';
import { findPrices, parseAmount, parseWholePrice } from '../src/lib/parser';

const one = (text: string) => {
  const m = findPrices(text);
  expect(m, `expected exactly one price in ${JSON.stringify(text)}`).toHaveLength(1);
  return m[0]!;
};

describe('findPrices: real-world formats', () => {
  it.each([
    // [text, currency, amount]
    ['$1,299.99', 'USD', 1299.99],
    ['$20', 'USD', 20],
    ['$0.99', 'USD', 0.99],
    ['$.99', 'USD', 0.99],
    ['$ 20', 'USD', 20],
    ['US$ 20', 'USD', 20],
    ['US$20.50', 'USD', 20.5],
    ['US $12.34', 'USD', 12.34], // AliExpress
    ['USD 20', 'USD', 20],
    ['USD20', 'USD', 20],
    ['USD$5', 'USD', 5],
    ['20 USD', 'USD', 20],
    ['20.00 USD', 'USD', 20],
    ['$1,000,000', 'USD', 1_000_000],
    ['$1299', 'USD', 1299],
    ['$5k', 'USD', 5000],
    ['$1.2M', 'USD', 1_200_000],
    ['$3 billion', 'USD', 3e9],
    ['£9.99', 'GBP', 9.99],
    ['£1,049', 'GBP', 1049],
    ['GBP 15', 'GBP', 15],
    ['15 GBP', 'GBP', 15],
    ['9.99£', 'GBP', 9.99],
    ['€12', 'EUR', 12],
    ['€12,50', 'EUR', 12.5],
    ['€1.299,99', 'EUR', 1299.99],
    ['€1.299', 'EUR', 1299],
    ['12,99 €', 'EUR', 12.99],
    ['12,99€', 'EUR', 12.99],
    ['1.299,00 €', 'EUR', 1299],
    ['1 299,99 €', 'EUR', 1299.99], // French typography, nbsp
    ['1 299,99 €', 'EUR', 1299.99], // narrow nbsp
    ['EUR 49', 'EUR', 49],
    ['C$15', 'CAD', 15],
    ['CA$15.99', 'CAD', 15.99],
    ['A$30', 'AUD', 30],
    ['AU$ 30', 'AUD', 30],
  ])('%s → %s %d', (text, currency, amount) => {
    const m = one(text);
    expect(m.currency).toBe(currency);
    expect(m.amount).toBeCloseTo(amount, 6);
    expect(m.raw.trim()).toBe(text.trim());
  });

  it('captures billing periods', () => {
    expect(one('£9.99/mo').period).toBe('/mo');
    expect(one('$12 / month').period).toBe('/mo');
    expect(one('$99/yr').period).toBe('/yr');
    expect(one('$99 per year').period).toBe('/yr');
    expect(one('$8/user/month').period).toBe('/user/mo');
    expect(one('$20 a month').period).toBe('/mo');
    expect(one('€5/week').period).toBe('/wk');
    expect(one('12,99 €/mo').period).toBe('/mo');
    expect(one('£9.99/mo').raw).toBe('£9.99/mo');
  });

  it('finds prices inside sentences', () => {
    const m = findPrices('Was $49.99, now $29.99 — save 40%!');
    expect(m.map((x) => x.amount)).toEqual([49.99, 29.99]);
  });

  it('finds several currencies in one string', () => {
    const m = findPrices('Pro: $10/mo, £8/mo or €9/mo');
    expect(m.map((x) => [x.currency, x.amount, x.period])).toEqual([
      ['USD', 10, '/mo'],
      ['GBP', 8, '/mo'],
      ['EUR', 9, '/mo'],
    ]);
  });

  it('handles ranges and negative prices', () => {
    expect(findPrices('$10 - $20').map((x) => x.amount)).toEqual([10, 20]);
    expect(findPrices('$10–$20').map((x) => x.amount)).toEqual([10, 20]);
    expect(one('-$5.00').amount).toBe(5);
  });

  it('takes "$12 USD" once, not twice', () => {
    const m = one('$12 USD');
    expect(m.amount).toBe(12);
  });

  it('reads Steam/Udemy/Amazon-style strings', () => {
    expect(one('Price: US$59.99').amount).toBe(59.99);
    expect(one('₦ … Current price$11.99').amount).toBe(11.99);
    expect(findPrices('$84.99 $13.99 86% off').map((x) => x.amount)).toEqual([84.99, 13.99]);
    expect(one('List Price: $1,499.00').amount).toBe(1499);
  });
});

describe('findPrices: things that are NOT prices', () => {
  it.each([
    'Version 2.0.1',
    '100% cotton',
    'Call 0803 123 4567',
    '$variable = 5',
    'echo $HOME',
    'Price: $',
    '₦5,000', // already naira
    'NGN 5000',
    'R$ 50', // Brazilian real
    'HK$100',
    'NZ$45',
    'S$20',
    'MX$300',
    'Z$100', // unknown prefix
    'USDT 50', // a crypto ticker, not USD
    'EURO2024',
    '$0',
    'ABC$20',
  ])('%s', (text) => {
    expect(findPrices(text)).toEqual([]);
  });

  it('does not glue numbers separated by a plain space', () => {
    expect(one('$20 100 items').amount).toBe(20);
  });

  it('does not read "SAVE" or "NOW" as a dollar prefix', () => {
    expect(one('SAVE $20').amount).toBe(20);
    expect(one('NOW $15').currency).toBe('USD');
  });

  it('does not treat a following word as a magnitude', () => {
    expect(one('$5 Bonus').amount).toBe(5);
    expect(one('$5 Kindle credit').amount).toBe(5);
  });
});

describe('parseAmount', () => {
  it.each([
    ['1,299.99', 'USD', 1299.99],
    ['1.299,99', 'EUR', 1299.99],
    ['1,299', 'USD', 1299],
    ['1.299', 'EUR', 1299],
    ['1.299', 'USD', 1.299],
    ['12,5', 'EUR', 12.5],
    ['12,50', 'USD', 12.5],
    ['1,000,000', 'USD', 1_000_000],
    ['1.000.000', 'EUR', 1_000_000],
    ['.99', 'USD', 0.99],
    ['1 299', 'EUR', 1299],
    ["1'299.50", 'USD', 1299.5],
  ] as const)('%s (%s) → %d', (digits, currency, expected) => {
    expect(parseAmount(digits, currency)).toBeCloseTo(expected, 6);
  });
});

describe('parseWholePrice', () => {
  it('accepts a string that is exactly one price', () => {
    expect(parseWholePrice(' $12.99 ')?.amount).toBe(12.99);
    expect(parseWholePrice('US $ 4.50')?.amount).toBe(4.5);
    expect(parseWholePrice('US $4.50')?.amount).toBe(4.5);
    expect(parseWholePrice('£9.99/mo')?.period).toBe('/mo');
  });

  it('rejects text with anything else in it', () => {
    expect(parseWholePrice('$12.99 $12.99')).toBeNull();
    expect(parseWholePrice('From $12.99')).toBeNull();
    expect(parseWholePrice('$')).toBeNull();
    expect(parseWholePrice('a'.repeat(50) + ' $5')).toBeNull();
  });
});

describe('Chinese yuan', () => {
  it.each([
    ['CN¥99', 99],
    ['CN￥1,280', 1280],
    ['RMB 50', 50],
    ['RMB¥50', 50],
    ['CNY 12.5', 12.5],
    ['300 CNY', 300],
    ['88 RMB', 88],
  ])('%s is always yuan', (text, amount) => {
    const m = one(text);
    expect(m.currency).toBe('CNY');
    expect(m.amount).toBeCloseTo(amount, 6);
  });

  it('leaves a bare ¥ alone unless the page says it is yuan', () => {
    expect(findPrices('Only ¥1,500 today')).toEqual([]);
    expect(findPrices('￥59.90')).toEqual([]);
    const m = findPrices('Only ¥1,500 today', { bareYen: 'CNY' });
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ currency: 'CNY', amount: 1500 });
    expect(parseWholePrice('￥59.90', { bareYen: 'CNY' })).toMatchObject({ currency: 'CNY', amount: 59.9 });
  });

  it('never reads JP¥ as yuan', () => {
    expect(findPrices('JP¥1,500', { bareYen: 'CNY' })).toEqual([]);
  });
});
