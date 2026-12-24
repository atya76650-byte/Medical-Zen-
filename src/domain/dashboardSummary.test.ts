import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDashboardSummary } from './dashboardSummary.ts';
import type { Batch, Customer, Product, Sale, Supplier } from '../types/pharmacy.ts';

function makeProduct(overrides: Partial<Product>): Product {
  return {
    productId: 'prod-1',
    pharmacyId: 'pharm-1',
    name: 'Dolo 650',
    strength: '650 mg',
    dosageForm: 'tablet',
    packSize: '15 tablets',
    unitsPerPack: 15,
    mrpPaise: 3000,
    gstPercent: 12,
    lowStockThreshold: 20,
    isScheduleH: false,
    source: 'pharmacy_entered',
    verified: true,
    verifiedByUid: null,
    verifiedAt: null,
    status: 'active',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    createdByUid: 'u1',
    ...overrides,
  };
}

function makeBatch(overrides: Partial<Batch>): Batch {
  return {
    batchId: 'batch-1',
    pharmacyId: 'pharm-1',
    productId: 'prod-1',
    branchId: 'br-main',
    batchNumber: 'B101',
    batchKey: 'b101',
    expiryDate: '2027-06-30',
    quantityOnHand: 50,
    purchasePricePaise: 2000,
    sellingPricePaise: 3000,
    mrpPaise: 3000,
    supplierName: 'MedDistributors',
    purchaseId: null,
    status: 'active',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeSale(overrides: Partial<Sale>): Sale {
  return {
    saleId: 'sale-1',
    pharmacyId: 'pharm-1',
    branchId: 'br-main',
    invoiceNumber: 'MZ/2026-27/00001',
    financialYear: '2026-27',
    customerName: 'Walk-in Customer',
    customerPhone: null,
    lines: [],
    subtotalPaise: 10000,
    discountPaise: 0,
    gstPaise: 1071,
    roundOffPaise: 0,
    totalPaise: 10000,
    paymentMode: 'cash',
    amountPaidPaise: 10000,
    changePaise: 0,
    status: 'completed',
    shareToken: 'tok-1',
    shareRevoked: false,
    createdAt: '2026-05-10T05:00:00.000Z', // 10:30 AM IST on 2026-05-10
    updatedAt: '2026-05-10T05:00:00.000Z',
    createdByUid: 'u1',
    ...overrides,
  };
}

test('buildDashboardSummary computes zero fabricated metrics and respects branch, low stock, expiry, and Udhar/payable totals', () => {
  const refDate = new Date('2026-05-10T10:00:00.000Z'); // 15:30 IST

  const products: Product[] = [
    makeProduct({ productId: 'p1', name: 'Dolo 650', productType: 'medicine', lowStockThreshold: 20 }),
    makeProduct({ productId: 'p2', name: 'Oral B Toothbrush', productType: 'general', lowStockThreshold: 10 }),
    makeProduct({ productId: 'p3', name: 'Archived Drug', status: 'archived', lowStockThreshold: 100 }),
  ];

  const batches: Batch[] = [
    // Low stock on p1 (5 < 20) AND expiring in 10 days
    makeBatch({ batchId: 'b1', productId: 'p1', quantityOnHand: 5, expiryDate: '2026-05-20' }),
    // Expired batch on p1 should count as expired, NOT contribute to sellable stock
    makeBatch({ batchId: 'b2', productId: 'p1', quantityOnHand: 100, expiryDate: '2026-04-01' }),
    // Healthy stock on p2 in main branch
    makeBatch({ batchId: 'b3', productId: 'p2', quantityOnHand: 15, expiryDate: '2027-12-31' }),
    // Other branch should be excluded when filtering br-main
    makeBatch({ batchId: 'b4', productId: 'p1', branchId: 'br-other', quantityOnHand: 500, expiryDate: '2027-12-31' }),
  ];

  const sales: Sale[] = [
    makeSale({ saleId: 's1', totalPaise: 15000, createdAt: '2026-05-10T04:00:00.000Z' }),
    // Cancelled sale does not add to today's revenue
    makeSale({ saleId: 's2', status: 'cancelled', totalPaise: 50000, createdAt: '2026-05-10T04:30:00.000Z' }),
    // Previous IST day sale excluded from today's sales
    makeSale({ saleId: 's3', totalPaise: 25000, createdAt: '2026-05-09T10:00:00.000Z' }),
    // Other branch excluded
    makeSale({ saleId: 's4', branchId: 'br-other', totalPaise: 90000, createdAt: '2026-05-10T06:00:00.000Z' }),
  ];

  const customers: Customer[] = [
    {
      customerId: 'c1',
      pharmacyId: 'pharm-1',
      name: 'Ramesh',
      phone: '9876543210',
      creditBalancePaise: 12500,
      totalSpentPaise: 50000,
      status: 'active',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      createdByUid: 'u1',
    },
  ];

  const suppliers: Supplier[] = [
    {
      supplierId: 'sup1',
      pharmacyId: 'pharm-1',
      name: 'MedDistributors',
      totalPurchasedPaise: 45000,
      payableBalancePaise: 45000,
      status: 'active',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      createdByUid: 'u1',
    },
  ];

  const summary = buildDashboardSummary({
    products,
    batches,
    sales,
    customers,
    suppliers,
    branchId: 'br-main',
    defaultBranchId: 'br-main',
    referenceDate: refDate,
  });

  assert.equal(summary.todaySalesPaise, 15000);
  assert.equal(summary.todayBillsCount, 1);
  assert.equal(summary.activeProductsCount, 2);
  assert.equal(summary.activeMedicinesCount, 1);
  assert.equal(summary.activeGeneralItemsCount, 1);
  assert.equal(summary.lowStockCount, 1);
  assert.equal(summary.lowStockItems[0].productId, 'p1');
  assert.equal(summary.lowStockItems[0].unitsOnHand, 5);
  assert.equal(summary.expiring30Count, 1);
  assert.equal(summary.expiredCount, 1);
  assert.equal(summary.totalUdharDuePaise, 12500);
  assert.equal(summary.totalPayablePaise, 45000);
  assert.equal(summary.recentSales.length, 3);
  assert.equal(summary.recentSales[0].saleId, 's2');
});
