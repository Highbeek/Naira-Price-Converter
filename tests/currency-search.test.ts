import { describe, expect, it } from 'vitest';
import { parseAmountInput, searchCurrencies, symbolOf } from '../src/popup/currency-search';

const CODES = ['USD', 'GBP', 'EUR', 'CNY', 'GHS', 'INR', 'AED', 'JPY', 'KES', 'ZAR', 'XOF', 'XAF'];
const top = (q: string) => searchCurrencies(q, CODES)[0]?.code;

describe('searchCurrencies', () => {
  it.each([
    ['ghs', 'GHS'],
    ['GHS', 'GHS'],
    ['cedi', 'GHS'],
    ['ghana', 'GHS'],
    ['india', 'INR'],
    ['rupee', 'INR'],
    ['china', 'CNY'],
    ['yuan', 'CNY'],
    ['dubai', 'AED'],
    ['uk', 'GBP'],
    ['japan', 'JPY'],
    ['south africa', 'ZAR'],
    ['kenya', 'KES'],
  ])('%s → %s', (q, code) => {
    expect(top(q)).toBe(code);
  });

  it('returns nothing for an empty or unknown query', () => {
    expect(searchCurrencies('  ', CODES)).toEqual([]);
    expect(searchCurrencies('zzzz', CODES)).toEqual([]);
  });

  it('lists every match for a shared word', () => {
    expect(searchCurrencies('cfa', CODES).map((e) => e.code).sort()).toEqual(['XAF', 'XOF']);
  });

  it('only searches the codes it is given', () => {
    expect(searchCurrencies('ghana', ['USD'])).toEqual([]);
  });
});

describe('symbolOf', () => {
  it('uses the narrow symbol when there is one', () => {
    expect(symbolOf('USD')).toBe('$');
    expect(symbolOf('GBP')).toBe('£');
  });
});

describe('parseAmountInput', () => {
  it.each([
    ['1', 1],
    ['1,500.50', 1500.5],
    [' 250 ', 250],
    ['.5', 0.5],
  ])('%s → %d', (raw, n) => expect(parseAmountInput(raw)).toBe(n));

  it.each(['', '.', 'abc', '1.2.3', '-5'])('rejects %j', (raw) => expect(parseAmountInput(raw)).toBeNull());
});
