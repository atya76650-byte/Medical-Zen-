import { getDaysUntilExpiry, getKolkataDateRangeBounds, isBatchExpired } from './rules.ts';
import { doesRecordMatchBranch } from './inventoryErp.ts';
import { isNonExpiringBatch } from './generalItems.ts';
import type { Batch, Customer, Product, Sale, Supplier } from '../types/pharmacy.ts';

export interface LowStockPreviewItem {
  productId: string;
  name: string;
  productType: 'medicine' | 'general';
  unitsOnHand: number;
  threshold: number;
}

export interface ExpiringPreviewItem {
  batchId: string;
  productId: string;
  productName: string;
  batchNumber: string;
  expiryDate: string;
  daysLeft: number;
  quantityOnHand: number;
}

export interface DashboardSummary {
  todaySalesPaise: number;
  todayBillsCount: number;
  lowStockCount: number;
  outOfStockCount: number;
  expiring30Count: number;
  expiredCount: number;
  activeProductsCount: number;
  activeMedicinesCount: number;
  activeGeneralItemsCount: number;
  totalUdharDuePaise: number;
  totalPayablePaise: number;
  lowStockItems: LowStockPreviewItem[];
  expiringItems: ExpiringPreviewItem[];
  recentSales: Sale[];
}

export function buildDashboardSummary(params: {
  products: Product[];
  batches: Batch[];
  sales: Sale[];
  customers: Customer[];
  suppliers: Supplier[];
  branchId: string | null;
  defaultBranchId: string | null;
  lowStockDefaultThreshold?: number;
  expiryAlertDays?: number;
  referenceDate?: Date;
}): DashboardSummary {
  const {
    products,
    batches,
    sales,
    customers,
    suppliers,
    branchId,
    defaultBranchId,
    lowStockDefaultThreshold = 0,
    expiryAlertDays = 30,
    referenceDate = new Date(),
  } = params;

  const todayBounds = getKolkataDateRangeBounds('today', undefined, undefined, referenceDate);

  const branchSales = sales.filter((s) =>
    doesRecordMatchBranch(s.branchId, branchId, defaultBranchId)
  );

  let todaySalesPaise = 0;
  let todayBillsCount = 0;
  for (const s of branchSales) {
    if (s.status !== 'completed') continue;
    const ms = new Date(s.createdAt).getTime();
    if (ms >= todayBounds.startMs && ms <= todayBounds.endMs) {
      todaySalesPaise += s.totalPaise;
      todayBillsCount += 1;
    }
  }

  const recentSales = [...branchSales]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 5);

  const activeProducts = products.filter((p) => {
    if (p.status !== 'active') return false;
    if ((p.productType || 'medicine') === 'general') {
      return doesRecordMatchBranch(p.branchId, branchId, defaultBranchId);
    }
    if (p.branchId) {
      return doesRecordMatchBranch(p.branchId, branchId, defaultBranchId);
    }
    return true;
  });

  let activeMedicinesCount = 0;
  let activeGeneralItemsCount = 0;
  const productMap = new Map<string, Product>();

  for (const p of activeProducts) {
    productMap.set(p.productId, p);
    if ((p.productType || 'medicine') === 'general') {
      activeGeneralItemsCount += 1;
    } else {
      activeMedicinesCount += 1;
    }
  }

  const branchActiveBatches = batches.filter(
    (b) =>
      b.status === 'active' &&
      doesRecordMatchBranch(b.branchId, branchId, defaultBranchId)
  );

  const unitsByProduct = new Map<string, number>();
  const urgentWindow =
    typeof expiryAlertDays === 'number' && expiryAlertDays > 0
      ? Math.min(365, Math.round(expiryAlertDays))
      : 30;

  let expiredCount = 0;
  let expiring30Count = 0;
  const expiringItems: ExpiringPreviewItem[] = [];

  for (const b of branchActiveBatches) {
    if (b.quantityOnHand <= 0) continue;
    const prod = productMap.get(b.productId);
    if (!prod) continue;

    const nonExpiring = isNonExpiringBatch(b);
    const expired = !nonExpiring && isBatchExpired(b.expiryDate, referenceDate);
    if (expired) {
      expiredCount += 1;
      continue;
    }

    unitsByProduct.set(b.productId, (unitsByProduct.get(b.productId) || 0) + b.quantityOnHand);
    if (nonExpiring) continue;

    const daysLeft = getDaysUntilExpiry(b.expiryDate, referenceDate);
    if (daysLeft >= 0 && daysLeft <= urgentWindow) {
      expiring30Count += 1;
      expiringItems.push({
        batchId: b.batchId,
        productId: b.productId,
        productName: prod.name,
        batchNumber: b.batchNumber,
        expiryDate: b.expiryDate,
        daysLeft,
        quantityOnHand: b.quantityOnHand,
      });
    }
  }

  expiringItems.sort((a, b) => a.daysLeft - b.daysLeft);

  const lowStockItems: LowStockPreviewItem[] = [];
  let lowStockOnlyCount = 0;
  let outOfStockCount = 0;

  for (const p of activeProducts) {
    const threshold = Math.max(0, p.minStockUnits ?? p.lowStockThreshold ?? lowStockDefaultThreshold);
    const unitsOnHand = unitsByProduct.get(p.productId) || 0;
    if (unitsOnHand === 0) {
      outOfStockCount += 1;
      lowStockItems.push({
        productId: p.productId,
        name: p.name,
        productType: (p.productType || 'medicine') === 'general' ? 'general' : 'medicine',
        unitsOnHand,
        threshold,
      });
    } else if (threshold > 0 && unitsOnHand <= threshold) {
      lowStockOnlyCount += 1;
      lowStockItems.push({
        productId: p.productId,
        name: p.name,
        productType: (p.productType || 'medicine') === 'general' ? 'general' : 'medicine',
        unitsOnHand,
        threshold,
      });
    }
  }

  lowStockItems.sort((a, b) => a.unitsOnHand - b.unitsOnHand || a.name.localeCompare(b.name));

  const totalUdharDuePaise = customers.reduce(
    (sum, c) => sum + Math.max(0, c.creditBalancePaise || 0),
    0
  );
  const totalPayablePaise = suppliers.reduce(
    (sum, s) => sum + Math.max(0, s.payableBalancePaise || 0),
    0
  );

  return {
    todaySalesPaise,
    todayBillsCount,
    lowStockCount: lowStockOnlyCount + outOfStockCount,
    outOfStockCount,
    expiring30Count,
    expiredCount,
    activeProductsCount: activeProducts.length,
    activeMedicinesCount,
    activeGeneralItemsCount,
    totalUdharDuePaise,
    totalPayablePaise,
    lowStockItems: lowStockItems.slice(0, 5),
    expiringItems: expiringItems.slice(0, 5),
    recentSales,
  };
}
