import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getMobilePrimaryTabs,
  getMoreSheetDestinations,
  getSidebarNavigationGroups,
} from './navigation.ts';

test('getMobilePrimaryTabs returns 4 core route tabs for Pharmacy Owner and empty for non-owners', () => {
  const ownerTabs = getMobilePrimaryTabs('owner').map((d) => d.id);
  assert.deepEqual(ownerTabs, ['home', 'pos', 'inventory', 'reports']);

  assert.deepEqual(getMobilePrimaryTabs('pharmacist'), []);
  assert.deepEqual(getMobilePrimaryTabs('cashier'), []);
  assert.deepEqual(getMobilePrimaryTabs(null), []);
});

test('getMoreSheetDestinations excludes primary mobile tabs and rejects non-owners', () => {
  const ownerMore = getMoreSheetDestinations('owner', { showBilling: true, isPlatformAdmin: false }).map(
    (d) => d.id
  );
  assert.equal(ownerMore.includes('purchases'), true);
  assert.equal(ownerMore.includes('settings'), true);
  assert.equal(ownerMore.includes('billing'), true);
  assert.equal(ownerMore.includes('admin'), false);
  assert.equal(ownerMore.includes('home'), false);

  assert.deepEqual(
    getMoreSheetDestinations('cashier', { showBilling: false, isPlatformAdmin: false }),
    []
  );
});

test('getSidebarNavigationGroups hides all operational groups for non-owners and exposes admin only to Super Admin', () => {
  assert.deepEqual(getSidebarNavigationGroups('cashier', { isPlatformAdmin: false }), []);
  assert.deepEqual(getSidebarNavigationGroups('pharmacist', { isPlatformAdmin: false }), []);

  const adminOnlyGroups = getSidebarNavigationGroups(null, { isPlatformAdmin: true });
  const adminOnlyItems = adminOnlyGroups.flatMap((g) => g.items.map((i) => i.id));
  assert.deepEqual(adminOnlyItems, ['admin']);

  const adminGroups = getSidebarNavigationGroups('owner', { isPlatformAdmin: true, showBilling: true });
  const complianceItems = adminGroups.find((g) => g.group === 'compliance')?.items.map((i) => i.id) || [];
  assert.equal(complianceItems.includes('admin'), true);
  assert.equal(complianceItems.includes('reports'), true);
});
