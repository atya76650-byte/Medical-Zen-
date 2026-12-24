import type { UserRole } from '../types/pharmacy.ts';

export function clampCartPackQuantity(
  desiredPackQty: number,
  unitsPerPack: number,
  maxAvailableBaseUnits: number
): { packQty: number; baseUnits: number; maxPackQty: number } {
  const safeUnitsPerPack = Math.max(1, Math.round(unitsPerPack || 1));
  const safeMaxBase = Math.max(0, Math.floor(maxAvailableBaseUnits || 0));
  const maxPackQty = Math.max(1, Math.floor(safeMaxBase / safeUnitsPerPack));
  const clampedPack = Math.max(
    1,
    Math.min(maxPackQty, Math.round(Number.isFinite(desiredPackQty) ? desiredPackQty : 1))
  );
  return {
    packQty: clampedPack,
    baseUnits: clampedPack * safeUnitsPerPack,
    maxPackQty,
  };
}

export function stepCartPackQuantity(
  currentPackQty: number,
  delta: -1 | 1,
  unitsPerPack: number,
  maxAvailableBaseUnits: number
): { packQty: number; baseUnits: number; maxPackQty: number } {
  return clampCartPackQuantity(currentPackQty + delta, unitsPerPack, maxAvailableBaseUnits);
}

export function nextSearchHighlightIndex(
  currentIndex: number,
  direction: 'up' | 'down' | 'reset',
  totalItems: number
): number {
  if (totalItems <= 0 || direction === 'reset') return -1;
  if (direction === 'down') {
    return currentIndex < 0 ? 0 : (currentIndex + 1) % totalItems;
  }
  // 'up'
  return currentIndex <= 0 ? totalItems - 1 : currentIndex - 1;
}

export function getDiscountPermissionState(role: UserRole | string | null | undefined): {
  allowed: boolean;
  reasonKey: 'pos.discountHint' | 'pos.discountLocked';
} {
  if (role === 'owner') {
    return { allowed: true, reasonKey: 'pos.discountHint' };
  }
  return { allowed: false, reasonKey: 'pos.discountLocked' };
}

export interface CustomerSearchCandidate {
  customerId: string;
  name: string;
  phone: string;
  gstin?: string | null;
  status: string;
  creditBalancePaise?: number;
  udhaarEnabled?: boolean;
}

export function isPhoneLikeQuery(query: string): boolean {
  const trimmed = query.trim();
  if (!trimmed) return false;
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 3 && !/[a-zA-Z]/.test(trimmed);
}

/**
 * Filters active saved customers by name, normalized phone digits, or GSTIN,
 * ranking exact/prefix matches first for fast counter POS billing.
 */
export function filterAndRankCustomers<T extends CustomerSearchCandidate>(
  customers: T[],
  query: string,
  limit = 25
): { matches: T[]; totalMatches: number } {
  const active = customers.filter((c) => c.status === 'active');
  const trimmed = query.trim();
  const safeLimit = Math.max(1, limit);

  if (!trimmed) {
    const sorted = [...active].sort((a, b) => a.name.localeCompare(b.name));
    return { matches: sorted.slice(0, safeLimit), totalMatches: sorted.length };
  }

  const qLower = trimmed.toLowerCase();
  const qDigits = trimmed.replace(/\D/g, '');
  const digitsOnlyMatchable = qDigits.length >= 2 && !/[a-zA-Z]/.test(trimmed);
  const scored: Array<{ customer: T; rank: number }> = [];

  for (const c of active) {
    const nameLower = c.name.toLowerCase();
    const phoneDigits = c.phone.replace(/\D/g, '');
    const phoneLocal10 = phoneDigits.length > 10 ? phoneDigits.slice(-10) : phoneDigits;
    const gstinLower = (c.gstin || '').toLowerCase();

    let rank = -1;
    if (nameLower === qLower || (digitsOnlyMatchable && (phoneDigits === qDigits || phoneLocal10 === qDigits))) {
      rank = 0;
    } else if (
      nameLower.startsWith(qLower) ||
      (digitsOnlyMatchable && (phoneLocal10.startsWith(qDigits) || phoneDigits.startsWith(qDigits)))
    ) {
      rank = 1;
    } else if (nameLower.split(/\s+/).some((word) => word.startsWith(qLower))) {
      rank = 2;
    } else if (
      nameLower.includes(qLower) ||
      (qDigits.length >= 2 && (phoneDigits.includes(qDigits) || phoneLocal10.includes(qDigits))) ||
      (gstinLower && gstinLower.includes(qLower))
    ) {
      rank = 3;
    }

    if (rank >= 0) {
      scored.push({ customer: c, rank });
    }
  }

  scored.sort((a, b) => a.rank - b.rank || a.customer.name.localeCompare(b.customer.name));
  return {
    matches: scored.slice(0, safeLimit).map((item) => item.customer),
    totalMatches: scored.length,
  };
}

