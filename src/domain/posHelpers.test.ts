import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampCartPackQuantity,
  filterAndRankCustomers,
  getDiscountPermissionState,
  isPhoneLikeQuery,
  nextSearchHighlightIndex,
  stepCartPackQuantity,
} from './posHelpers.ts';

test('stepCartPackQuantity clamps between 1 and maximum affordable pack count', () => {
  // 25 tablets available, 10 per strip => max 2 strips
  assert.deepEqual(stepCartPackQuantity(1, 1, 10, 25), {
    packQty: 2,
    baseUnits: 20,
    maxPackQty: 2,
  });
  // Trying to step above max stays at 2
  assert.deepEqual(stepCartPackQuantity(2, 1, 10, 25), {
    packQty: 2,
    baseUnits: 20,
    maxPackQty: 2,
  });
  // Stepping below 1 stays at 1
  assert.deepEqual(stepCartPackQuantity(1, -1, 10, 25), {
    packQty: 1,
    baseUnits: 10,
    maxPackQty: 2,
  });
  // Clamp explicit input
  assert.deepEqual(clampCartPackQuantity(9, 10, 25), {
    packQty: 2,
    baseUnits: 20,
    maxPackQty: 2,
  });
});

test('nextSearchHighlightIndex cycles keyboard arrows cleanly', () => {
  assert.equal(nextSearchHighlightIndex(-1, 'down', 3), 0);
  assert.equal(nextSearchHighlightIndex(0, 'down', 3), 1);
  assert.equal(nextSearchHighlightIndex(2, 'down', 3), 0);
  assert.equal(nextSearchHighlightIndex(0, 'up', 3), 2);
  assert.equal(nextSearchHighlightIndex(1, 'reset', 3), -1);
  assert.equal(nextSearchHighlightIndex(-1, 'down', 0), -1);
});

test('getDiscountPermissionState restricts bill discount editing to owners only', () => {
  assert.deepEqual(getDiscountPermissionState('owner'), {
    allowed: true,
    reasonKey: 'pos.discountHint',
  });
  assert.deepEqual(getDiscountPermissionState('pharmacist'), {
    allowed: false,
    reasonKey: 'pos.discountLocked',
  });
  assert.deepEqual(getDiscountPermissionState('cashier'), {
    allowed: false,
    reasonKey: 'pos.discountLocked',
  });
});

test('isPhoneLikeQuery distinguishes numeric phone inputs from names', () => {
  assert.equal(isPhoneLikeQuery('98765'), true);
  assert.equal(isPhoneLikeQuery('+91 98765-43210'), true);
  assert.equal(isPhoneLikeQuery('98'), false);
  assert.equal(isPhoneLikeQuery('Rohan 123'), false);
  assert.equal(isPhoneLikeQuery('   '), false);
});

test('filterAndRankCustomers ranks prefix/exact matches, supports phone digits/GSTIN, and skips archived', () => {
  const list = [
    { customerId: 'c1', name: 'Amit Sharma', phone: '+919876543210', status: 'active', creditBalancePaise: 50000 },
    { customerId: 'c2', name: 'Rohan Mehta', phone: '+919911223344', gstin: '27AABCU9603R1ZM', status: 'active' },
    { customerId: 'c3', name: 'Mehta Clinic', phone: '+919123456789', status: 'active' },
    { customerId: 'c4', name: 'Archived Mehta', phone: '+919000000000', status: 'archived' },
    { customerId: 'c5', name: 'Rohan', phone: '+918888888888', status: 'active' },
  ];

  // Empty query returns sorted active customers only
  const all = filterAndRankCustomers(list, '');
  assert.equal(all.totalMatches, 4);
  assert.deepEqual(all.matches.map((c) => c.customerId), ['c1', 'c3', 'c5', 'c2']);

  // Exact match ranks above prefix match
  const rohan = filterAndRankCustomers(list, 'rohan');
  assert.deepEqual(rohan.matches.map((c) => c.customerId), ['c5', 'c2']);

  // Word-prefix match ("Mehta Clinic" starts with Mehta, "Rohan Mehta" word-prefix matches Mehta)
  const mehta = filterAndRankCustomers(list, 'mehta');
  assert.deepEqual(mehta.matches.map((c) => c.customerId), ['c3', 'c2']);

  // Formatted phone digits match +91 numbers
  const byPhone = filterAndRankCustomers(list, '98765-43210');
  assert.deepEqual(byPhone.matches.map((c) => c.customerId), ['c1']);

  // GSTIN match
  const byGstin = filterAndRankCustomers(list, 'aabcu9603');
  assert.deepEqual(byGstin.matches.map((c) => c.customerId), ['c2']);

  // Limit capping still reports totalMatches
  const capped = filterAndRankCustomers(list, '', 2);
  assert.equal(capped.matches.length, 2);
  assert.equal(capped.totalMatches, 4);
});

