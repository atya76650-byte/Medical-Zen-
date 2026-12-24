import { canAccessRoute } from './rules.ts';
import type { UserRole } from '../types/pharmacy.ts';
import type { TranslationKey } from '../i18n/en.ts';

export type NavDestinationId =
  | 'home'
  | 'pos'
  | 'inventory'
  | 'sales'
  | 'customers'
  | 'purchases'
  | 'alerts'
  | 'catalogue'
  | 'scheduleH'
  | 'reports'
  | 'zenshield'
  | 'billing'
  | 'settings'
  | 'admin';

export interface NavDestination {
  id: NavDestinationId;
  path: string;
  labelKey: TranslationKey;
  shortLabelKey?: TranslationKey;
  end?: boolean;
  group: 'counter' | 'stock' | 'compliance';
}

const ALL_DESTINATIONS: NavDestination[] = [
  { id: 'home', path: '/', labelKey: 'nav.home', end: true, group: 'counter' },
  { id: 'pos', path: '/pos', labelKey: 'nav.pos', shortLabelKey: 'nav.posShort', group: 'counter' },
  { id: 'sales', path: '/sales', labelKey: 'nav.sales', shortLabelKey: 'nav.salesShort', group: 'counter' },
  { id: 'customers', path: '/sales?tab=customers', labelKey: 'nav.customers', shortLabelKey: 'nav.customersShort', group: 'counter' },
  { id: 'catalogue', path: '/catalogue', labelKey: 'nav.catalogue', group: 'counter' },
  { id: 'inventory', path: '/inventory', labelKey: 'nav.inventory', group: 'stock' },
  { id: 'purchases', path: '/purchases', labelKey: 'nav.purchases', group: 'stock' },
  { id: 'alerts', path: '/alerts', labelKey: 'nav.alerts', group: 'stock' },
  { id: 'scheduleH', path: '/schedule-h-register', labelKey: 'nav.scheduleH', group: 'compliance' },
  { id: 'zenshield', path: '/zenshield', labelKey: 'nav.zenshield', group: 'compliance' },
  { id: 'reports', path: '/reports', labelKey: 'nav.reports', group: 'compliance' },
  { id: 'billing', path: '/billing', labelKey: 'nav.billing', group: 'compliance' },
  { id: 'settings', path: '/settings', labelKey: 'nav.settings', group: 'compliance' },
  { id: 'admin', path: '/admin', labelKey: 'nav.admin', group: 'compliance' },
];

export function isDestinationVisible(
  dest: NavDestination,
  role: UserRole | string | null,
  options: { isPlatformAdmin?: boolean; showBilling?: boolean } = {}
): boolean {
  if (dest.id === 'admin') return Boolean(options.isPlatformAdmin);
  if (role !== 'owner') return false;
  if (dest.id === 'billing') {
    return role === 'owner' || Boolean(options.showBilling);
  }
  return canAccessRoute(role, dest.path);
}

/**
 * Mobile bottom bar supports exactly 4 primary route tabs + 1 "More" trigger button (5 slots total).
 * Pharmacy owners get Home, POS, Inventory, Reports.
 */
export function getMobilePrimaryTabs(role: UserRole | string | null): NavDestination[] {
  const fourthId: NavDestinationId = canAccessRoute(role, '/reports') ? 'reports' : 'sales';
  const ids: NavDestinationId[] = ['home', 'pos', 'inventory', fourthId];
  return ids
    .map((id) => ALL_DESTINATIONS.find((d) => d.id === id)!)
    .filter((d) => isDestinationVisible(d, role));
}

export function getMoreSheetDestinations(
  role: UserRole | string | null,
  options: { isPlatformAdmin?: boolean; showBilling?: boolean } = {}
): NavDestination[] {
  const primaryIds = new Set(getMobilePrimaryTabs(role).map((d) => d.id));
  return ALL_DESTINATIONS.filter(
    (d) => !primaryIds.has(d.id) && isDestinationVisible(d, role, options)
  );
}

export function getSidebarNavigationGroups(
  role: UserRole | string | null,
  options: { isPlatformAdmin?: boolean; showBilling?: boolean } = {}
): Array<{ group: 'counter' | 'stock' | 'compliance'; labelKey: TranslationKey; items: NavDestination[] }> {
  const groupLabels: Record<'counter' | 'stock' | 'compliance', TranslationKey> = {
    counter: 'nav.groupCounter',
    stock: 'nav.groupStock',
    compliance: 'nav.groupCompliance',
  };

  return (['counter', 'stock', 'compliance'] as const)
    .map((group) => ({
      group,
      labelKey: groupLabels[group],
      items: ALL_DESTINATIONS.filter(
        (d) => d.group === group && isDestinationVisible(d, role, options)
      ),
    }))
    .filter((g) => g.items.length > 0);
}
