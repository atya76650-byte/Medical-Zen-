import test from 'node:test';
import assert from 'node:assert/strict';
import { en } from './en.ts';
import { hi } from './hi.ts';
import {
  formatCurrencyINR,
  formatDateIST,
  formatDateTimeIST,
  formatIndianNumber,
  getAllLocaleDictionaries,
  interpolate,
  resolveLocale,
  translate,
} from './formatters.ts';

test('en and hi dictionaries share identical keys with non-empty strings', () => {
  const enKeys = Object.keys(en).sort();
  const hiKeys = Object.keys(hi).sort();
  assert.deepEqual(hiKeys, enKeys);

  for (const key of enKeys) {
    const k = key as keyof typeof en;
    assert.ok(en[k].trim().length > 0, `English key ${key} must be non-empty`);
    assert.ok(hi[k].trim().length > 0, `Hindi key ${key} must be non-empty`);
  }

  const dicts = getAllLocaleDictionaries();
  assert.ok(dicts.en && dicts.hi);
});

test('interpolate substitutes template variables and handles missing vars cleanly', () => {
  assert.equal(interpolate('Invoice {number} total {amt}', { number: 'MZ/1', amt: '₹50' }), 'Invoice MZ/1 total ₹50');
  assert.equal(interpolate('Held ({count})', { count: 0 }), 'Held (0)');
  assert.equal(interpolate('Hi {name}', { name: null }), 'Hi ');
});

test('translate resolves localized text in both English and Hindi', () => {
  assert.equal(translate('en', 'nav.pos'), 'Billing POS');
  assert.equal(translate('hi', 'nav.pos'), 'बिलिंग पीओएस');
  assert.equal(translate('hi', 'pos.completeSale', { amount: '₹240.00' }), 'बिल पूरा करें · ₹240.00');
  assert.equal(resolveLocale('unknown'), 'en');
  assert.equal(resolveLocale('hi'), 'hi');
});

test('Indian number and INR currency formatting uses lakh/crore grouping', () => {
  assert.equal(formatIndianNumber(1234567), '12,34,567');
  assert.equal(formatCurrencyINR(12345675, { locale: 'en' }), '₹1,23,456.75');
  assert.equal(formatCurrencyINR(12345675, { locale: 'hi' }), '₹1,23,456.75');
  assert.equal(formatCurrencyINR(-5000, { includeSymbol: false }), '-50.00');
});

test('IST date and datetime formatting handles Asia/Kolkata timezone boundaries', () => {
  // 2026-04-01T20:00:00Z is 2026-04-02T01:30:00+05:30 in IST
  const iso = '2026-04-01T20:00:00.000Z';
  const enDate = formatDateIST(iso, 'en');
  const hiDate = formatDateIST(iso, 'hi');
  const enDateTime = formatDateTimeIST(iso, 'en');
  assert.match(enDate, /0?2.*2026/);
  assert.match(hiDate, /0?2.*2026/);
  assert.ok(enDateTime.includes('2026'));
  assert.equal(formatDateIST(null), '—');
});
