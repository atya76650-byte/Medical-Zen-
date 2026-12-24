import type {
  Batch,
  Product,
  ProductBarcode,
  Purchase,
  ReturnRecord,
  Sale,
  StockMovement,
  Supplier,
} from '../types/pharmacy.ts';
import {
  computeReorderSuggestions,
  doesRecordMatchBranch,
  type ReorderSuggestion,
} from './inventoryErp.ts';
import { getDaysUntilExpiry, isBatchExpired } from './rules.ts';

// ============================================================================
// 1. Product Catalogue Completeness Audit (Missing Field Detection)
// ============================================================================

export interface MissingFieldInfo {
  key:
    | 'brandName'
    | 'genericName'
    | 'strength'
    | 'manufacturer'
    | 'packSize'
    | 'packConfigConfirmed'
    | 'hsnCode'
    | 'mrp'
    | 'barcode';
  label: string;
  importance: 'critical' | 'recommended';
}

export interface ProductCompletenessAudit {
  productId: string;
  productName: string;
  completenessPercent: number;
  missingFields: MissingFieldInfo[];
  criticalMissingCount: number;
  isIncomplete: boolean;
}

export function evaluateProductCompleteness(
  product: Pick<
    Product,
    | 'productId'
    | 'name'
    | 'genericName'
    | 'strength'
    | 'manufacturer'
    | 'packSize'
    | 'packConfigConfirmed'
    | 'hsnCode'
    | 'mrpPaise'
  >,
  linkedBarcodes: Array<Pick<ProductBarcode, 'productId' | 'barcode'>> = []
): ProductCompletenessAudit {
  const checks: Array<{ ok: boolean; info: MissingFieldInfo }> = [
    {
      ok: Boolean(product.name && product.name.trim().length >= 2),
      info: { key: 'brandName', label: 'Brand Name', importance: 'critical' },
    },
    {
      ok: Boolean(product.genericName && product.genericName.trim().length >= 2),
      info: { key: 'genericName', label: 'Generic Salt', importance: 'critical' },
    },
    {
      ok: Boolean(
        product.strength &&
          product.strength.trim().length > 0 &&
          product.strength.trim().toLowerCase() !== 'standard'
      ),
      info: { key: 'strength', label: 'Strength (mg/ml)', importance: 'critical' },
    },
    {
      ok: Boolean(product.manufacturer && product.manufacturer.trim().length >= 2),
      info: { key: 'manufacturer', label: 'Manufacturer', importance: 'recommended' },
    },
    {
      ok: Boolean(product.packSize && product.packSize.trim().length >= 2),
      info: { key: 'packSize', label: 'Pack Description', importance: 'recommended' },
    },
    {
      ok: product.packConfigConfirmed === true,
      info: { key: 'packConfigConfirmed', label: 'Confirmed Pack Units', importance: 'critical' },
    },
    {
      ok: Boolean(product.hsnCode && /^\d{4,8}$/.test(product.hsnCode.trim())),
      info: { key: 'hsnCode', label: 'HSN Code', importance: 'recommended' },
    },
    {
      ok: Number.isInteger(product.mrpPaise) && product.mrpPaise > 0,
      info: { key: 'mrp', label: 'Selling MRP', importance: 'critical' },
    },
    {
      ok: linkedBarcodes.some((b) => b.productId === product.productId && b.barcode.trim().length > 0),
      info: { key: 'barcode', label: 'Barcode', importance: 'recommended' },
    },
  ];

  const missingFields = checks.filter((c) => !c.ok).map((c) => c.info);
  const completedCount = checks.length - missingFields.length;
  const completenessPercent = Math.round((completedCount / checks.length) * 100);
  const criticalMissingCount = missingFields.filter((m) => m.importance === 'critical').length;

  return {
    productId: product.productId,
    productName: product.name,
    completenessPercent,
    missingFields,
    criticalMissingCount,
    isIncomplete: missingFields.length > 0,
  };
}

// ============================================================================
// 2. Explainable Smart Reorder Suggestions (Multi-Window + Seasonal + Delay Evidence)
// ============================================================================

export interface SupplierDelayMetric {
  supplierId: string | null;
  supplierName: string;
  grnSampleCount: number;
  expectedLeadTimeDays: number;
  avgObservedLeadDays: number;
  delayedGrnCount: number;
  isRecurringDelay: boolean;
}

export interface SmartSuggestionEvidence {
  label: string;
  value: string;
}

export interface SmartReorderSuggestion extends ReorderSuggestion {
  unitsSold7d: number;
  unitsSold60d: number;
  unitsSold90d: number;
  seasonalStatus: 'applied' | 'neutral' | 'insufficient_data';
  seasonalFactor: number;
  seasonalNote: string;
  supplierDelayNote: string | null;
  evidence: SmartSuggestionEvidence[];
  forecastCaveat: string;
}

function parseIsoDayMs(dateStr?: string | null): number | null {
  if (!dateStr) return null;
  const clean = dateStr.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return null;
  const ms = Date.parse(`${clean}T00:00:00.000Z`);
  return Number.isFinite(ms) ? ms : null;
}

export function computeSupplierDelayMetrics(params: {
  purchases: Purchase[];
  suppliers: Supplier[];
  branchId?: string | null;
  defaultBranchId?: string | null;
}): {
  metrics: SupplierDelayMetric[];
  totalDatedGrns: number;
  hasSufficientData: boolean;
} {
  const { purchases, suppliers, branchId, defaultBranchId } = params;
  const supplierMap = new Map(suppliers.map((s) => [s.supplierId, s]));
  const grouped = new Map<
    string,
    {
      supplierId: string | null;
      supplierName: string;
      expectedLeadTimeDays: number;
      leadDaysList: number[];
      delayedCount: number;
    }
  >();

  let totalDatedGrns = 0;

  for (const pur of purchases) {
    if (pur.status !== 'posted') continue;
    if (!doesRecordMatchBranch(pur.branchId, branchId, defaultBranchId)) continue;
    const orderMs = parseIsoDayMs(pur.purchaseDate);
    const receivedMs = parseIsoDayMs(pur.receivedDate);
    if (orderMs === null || receivedMs === null || receivedMs < orderMs) continue;

    const observedDays = Math.round((receivedMs - orderMs) / 86400000);
    // Ignore same-day walk-in invoices with identical dates if no PO lead-time was expected unless delayed
    totalDatedGrns += 1;

    const supDoc = pur.supplierId ? supplierMap.get(pur.supplierId) : undefined;
    const expectedLead =
      typeof supDoc?.leadTimeDays === 'number' && supDoc.leadTimeDays >= 1
        ? supDoc.leadTimeDays
        : 7;
    const key = pur.supplierId || `name:${(pur.supplierName || 'Supplier').toLowerCase()}`;
    const existing = grouped.get(key) || {
      supplierId: pur.supplierId ?? null,
      supplierName: supDoc?.name || pur.supplierName || 'Supplier',
      expectedLeadTimeDays: expectedLead,
      leadDaysList: [],
      delayedCount: 0,
    };

    existing.leadDaysList.push(observedDays);
    if (observedDays > expectedLead + 1) {
      existing.delayedCount += 1;
    }
    grouped.set(key, existing);
  }

  const metrics: SupplierDelayMetric[] = [];
  for (const entry of grouped.values()) {
    const sampleCount = entry.leadDaysList.length;
    const avgObserved = Number(
      (entry.leadDaysList.reduce((a, b) => a + b, 0) / Math.max(1, sampleCount)).toFixed(1)
    );
    const isRecurring = sampleCount >= 2 && entry.delayedCount >= 2 && entry.delayedCount / sampleCount >= 0.5;
    metrics.push({
      supplierId: entry.supplierId,
      supplierName: entry.supplierName,
      grnSampleCount: sampleCount,
      expectedLeadTimeDays: entry.expectedLeadTimeDays,
      avgObservedLeadDays: avgObserved,
      delayedGrnCount: entry.delayedCount,
      isRecurringDelay: isRecurring,
    });
  }

  metrics.sort((a, b) => b.delayedGrnCount - a.delayedGrnCount || b.avgObservedLeadDays - a.avgObservedLeadDays);

  return {
    metrics,
    totalDatedGrns,
    hasSufficientData: metrics.some((m) => m.grnSampleCount >= 2),
  };
}

export function computeSmartReorderSuggestions(params: {
  products: Product[];
  batches: Batch[];
  sales: Sale[];
  purchases: Purchase[];
  suppliers: Supplier[];
  branchId?: string | null;
  defaultBranchId?: string | null;
  referenceDate?: Date;
}): SmartReorderSuggestion[] {
  const {
    products,
    batches,
    sales,
    purchases,
    suppliers,
    branchId,
    defaultBranchId,
    referenceDate = new Date(),
  } = params;

  const baseSuggestions = computeReorderSuggestions(params);
  const refMs = referenceDate.getTime();
  const dayMs = 86400000;

  const scopedSales = sales.filter(
    (s) =>
      s.status === 'completed' &&
      doesRecordMatchBranch(s.branchId, branchId, defaultBranchId)
  );

  // Determine total persisted sales span to gate seasonal analysis honestly
  let earliestSaleMs = Infinity;
  const soldWindowsByProduct = new Map<string, { d7: number; d30: number; d60: number; d90: number; prior60: number }>();

  for (const s of scopedSales) {
    const ms = new Date(s.createdAt).getTime();
    if (!Number.isFinite(ms) || ms > refMs) continue;
    if (ms < earliestSaleMs) earliestSaleMs = ms;
    const ageDays = (refMs - ms) / dayMs;

    for (const line of s.lines) {
      const curr = soldWindowsByProduct.get(line.productId) || {
        d7: 0,
        d30: 0,
        d60: 0,
        d90: 0,
        prior60: 0,
      };
      if (ageDays <= 7) curr.d7 += line.quantity;
      if (ageDays <= 30) curr.d30 += line.quantity;
      if (ageDays <= 60) curr.d60 += line.quantity;
      if (ageDays <= 90) curr.d90 += line.quantity;
      if (ageDays > 30 && ageDays <= 90) curr.prior60 += line.quantity;
      soldWindowsByProduct.set(line.productId, curr);
    }
  }

  const historySpanDays = Number.isFinite(earliestSaleMs) ? Math.floor((refMs - earliestSaleMs) / dayMs) : 0;
  const hasMultiSeasonSpan = historySpanDays >= 90 && scopedSales.length >= 6;
  const delayReport = computeSupplierDelayMetrics({
    purchases,
    suppliers,
    branchId,
    defaultBranchId,
  });

  return baseSuggestions.map((item) => {
    const w = soldWindowsByProduct.get(item.productId) || {
      d7: 0,
      d30: item.unitsSoldLast30Days,
      d60: item.unitsSoldLast30Days,
      d90: item.unitsSoldLast30Days,
      prior60: 0,
    };

    let seasonalStatus: SmartReorderSuggestion['seasonalStatus'] = 'insufficient_data';
    let seasonalFactor = 1.0;
    let seasonalNote = `Insufficient multi-period history (${historySpanDays}d / ${scopedSales.length} bills) — using 30d baseline`;

    if (hasMultiSeasonSpan && w.prior60 >= 5) {
      const priorMonthlyAvg = w.prior60 / 2;
      const ratio = w.d30 / Math.max(1, priorMonthlyAvg);
      if (ratio >= 1.15) {
        seasonalStatus = 'applied';
        seasonalFactor = Math.min(1.4, Number(ratio.toFixed(2)));
        seasonalNote = `Demand elevated ${Math.round((seasonalFactor - 1) * 100)}% vs prior 60d baseline (${w.d30} vs ${priorMonthlyAvg.toFixed(1)}/mo)`;
      } else if (ratio <= 0.85) {
        seasonalStatus = 'applied';
        seasonalFactor = Math.max(0.8, Number(ratio.toFixed(2)));
        seasonalNote = `Demand softened ${Math.round((1 - seasonalFactor) * 100)}% vs prior 60d baseline (${w.d30} vs ${priorMonthlyAvg.toFixed(1)}/mo)`;
      } else {
        seasonalStatus = 'neutral';
        seasonalFactor = 1.0;
        seasonalNote = `Stable demand across 90d window (${w.d30} in 30d vs ${priorMonthlyAvg.toFixed(1)}/mo prior avg)`;
      }
    }

    const adjustedQty =
      seasonalStatus === 'applied' && seasonalFactor > 1
        ? Math.max(item.suggestedOrderUnits, Math.ceil(item.suggestedOrderUnits * seasonalFactor))
        : item.suggestedOrderUnits;

    const unitCost = Math.round(item.estimatedOrderCostPaise / Math.max(1, item.suggestedOrderUnits));

    const supMetric = delayReport.metrics.find(
      (m) =>
        (item.supplierId && m.supplierId === item.supplierId) ||
        m.supplierName.toLowerCase() === item.supplierName.toLowerCase()
    );
    const supplierDelayNote = supMetric
      ? supMetric.isRecurringDelay
        ? `Recurring delay observed (${supMetric.delayedGrnCount}/${supMetric.grnSampleCount} GRNs averaged ${supMetric.avgObservedLeadDays}d vs ${supMetric.expectedLeadTimeDays}d SLA)`
        : supMetric.grnSampleCount >= 2
          ? `Supplier on-time history (${supMetric.avgObservedLeadDays}d avg across ${supMetric.grnSampleCount} GRNs)`
          : `Only ${supMetric.grnSampleCount} dated GRN recorded — insufficient delay sample`
      : null;

    const evidence: SmartSuggestionEvidence[] = [
      { label: 'Sales Velocity', value: `${w.d7}u (7d) · ${w.d30}u (30d) · ${w.d90}u (90d)` },
      {
        label: 'Durable Stock vs Exposure',
        value: `${item.availableNonExpiringStock} durable (${item.expiringWithin30Units} exp ≤30d)`,
      },
      {
        label: 'Pending Draft POs',
        value: item.pendingDraftPoUnits > 0 ? `+${item.pendingDraftPoUnits} units` : '0 pending',
      },
      {
        label: 'Min / Max & Reorder Pt',
        value: `Min ${item.minStock} · Reorder ${item.reorderPoint} · Max ${item.maxStock}`,
      },
      {
        label: 'Supplier Lead Time',
        value: `${item.leadTimeDays}d (${item.leadTimeSource === 'supplier_configured' ? 'Configured SLA' : 'Default SLA'})`,
      },
      {
        label: 'Seasonality Check',
        value: seasonalNote,
      },
    ];

    if (supplierDelayNote) {
      evidence.push({ label: 'Supplier Delivery Track', value: supplierDelayNote });
    }

    return {
      ...item,
      suggestedOrderUnits: adjustedQty,
      estimatedOrderCostPaise: adjustedQty * unitCost,
      unitsSold7d: w.d7,
      unitsSold60d: w.d60,
      unitsSold90d: w.d90,
      seasonalStatus,
      seasonalFactor,
      seasonalNote,
      supplierDelayNote,
      evidence,
      forecastCaveat:
        'Computed from historical branch movement and current stock thresholds. Not a guaranteed future demand forecast; Owner approval is required before placing any Purchase Order.',
    };
  });
}

// ============================================================================
// 3. Plain-Language Business Insights Engine (Deterministic + Sanitizable for AI)
// ============================================================================

export type OperationalInsightCategory =
  | 'frequent_stockouts'
  | 'expiry_risk'
  | 'supplier_delays'
  | 'revenue_trend'
  | 'slow_moving'
  | 'replenishment';

export interface OperationalInsightCard {
  id: string;
  category: OperationalInsightCategory;
  severity: 'critical' | 'warning' | 'info' | 'positive';
  dataStatus: 'supported' | 'insufficient_data';
  title: string;
  summary: string;
  evidence: string;
}

export interface BusinessInsightsReport {
  generatedAtIso: string;
  branchLabel: string;
  rangeLabel: string;
  cards: OperationalInsightCard[];
  uncertaintyNotice: string;
  sanitizedAiPayload: {
    branchLabel: string;
    rangeLabel: string;
    metrics: {
      todaySalesInr: number;
      periodNetSalesInr: number;
      grossMarginPercent: number;
      expiredStockLossInr: number;
      nearExpiry30CostInr: number;
      stockoutCount: number;
      lowStockCount: number;
      slowMovingCount: number;
      reorderUrgentCount: number;
      delayedSupplierCount: number;
    };
    findings: Array<{
      category: string;
      title: string;
      summary: string;
      evidence: string;
    }>;
  };
}

export function buildBusinessInsightsReport(params: {
  branchLabel: string;
  rangeLabel: string;
  products: Product[];
  batches: Batch[];
  sales: Sale[];
  purchases: Purchase[];
  suppliers: Supplier[];
  returns?: ReturnRecord[];
  stockMovements?: StockMovement[];
  todaySalesPaise: number;
  periodNetSalesInclTaxPaise: number;
  grossMarginPercent: number;
  branchId?: string | null;
  defaultBranchId?: string | null;
  referenceDate?: Date;
}): BusinessInsightsReport {
  const {
    branchLabel,
    rangeLabel,
    products,
    batches,
    sales,
    purchases,
    suppliers,
    todaySalesPaise,
    periodNetSalesInclTaxPaise,
    grossMarginPercent,
    branchId,
    defaultBranchId,
    referenceDate = new Date(),
  } = params;

  const refMs = referenceDate.getTime();
  const dayMs = 86400000;
  const effectiveBranch = branchId === 'ALL' ? null : branchId;

  const scopedSales = sales.filter(
    (s) => s.status === 'completed' && doesRecordMatchBranch(s.branchId, effectiveBranch, defaultBranchId)
  );
  const scopedBatches = batches.filter((b) =>
    doesRecordMatchBranch(b.branchId, effectiveBranch, defaultBranchId)
  );

  // Stock & 30d sales map
  const sold30Map = new Map<string, number>();
  let revRecent7dPaise = 0;
  let revPrior7dPaise = 0;
  let billsRecent7d = 0;
  let billsPrior7d = 0;

  for (const s of scopedSales) {
    const ms = new Date(s.createdAt).getTime();
    if (!Number.isFinite(ms) || ms > refMs) continue;
    const ageDays = (refMs - ms) / dayMs;
    if (ageDays <= 30) {
      for (const l of s.lines) {
        sold30Map.set(l.productId, (sold30Map.get(l.productId) || 0) + l.quantity);
      }
    }
    if (ageDays <= 7) {
      revRecent7dPaise += s.totalPaise;
      billsRecent7d += 1;
    } else if (ageDays > 7 && ageDays <= 14) {
      revPrior7dPaise += s.totalPaise;
      billsPrior7d += 1;
    }
  }

  // Available non-expired stock + expiry exposure
  const availableByProduct = new Map<string, number>();
  const costStockByProduct = new Map<string, number>();
  let expiredOnHandCostPaise = 0;
  let expiredBatchCount = 0;
  let nearExp30CostPaise = 0;
  let nearExp30BatchCount = 0;

  for (const b of scopedBatches) {
    if (b.status !== 'active' || b.quantityOnHand <= 0) continue;
    const valCost = b.quantityOnHand * b.purchasePricePaise;
    if (isBatchExpired(b.expiryDate, referenceDate)) {
      expiredOnHandCostPaise += valCost;
      expiredBatchCount += 1;
    } else {
      availableByProduct.set(b.productId, (availableByProduct.get(b.productId) || 0) + b.quantityOnHand);
      costStockByProduct.set(b.productId, (costStockByProduct.get(b.productId) || 0) + valCost);
      const daysLeft = getDaysUntilExpiry(b.expiryDate, referenceDate);
      if (daysLeft <= 30) {
        nearExp30CostPaise += valCost;
        nearExp30BatchCount += 1;
      }
    }
  }

  const activeProducts = products.filter((p) => p.status === 'active');

  // 1. Frequently running out / Stockouts with demand
  const stockoutWithDemand: Array<{ name: string; sold30: number; avail: number }> = [];
  const lowStockList: Array<{ name: string; avail: number; min: number }> = [];

  for (const p of activeProducts) {
    const avail = availableByProduct.get(p.productId) || 0;
    const sold30 = sold30Map.get(p.productId) || 0;
    const min = p.minStockUnits ?? p.lowStockThreshold ?? 10;
    if (avail === 0 && sold30 > 0) {
      stockoutWithDemand.push({ name: p.name, sold30, avail });
    } else if (avail <= min && sold30 > 0) {
      lowStockList.push({ name: p.name, avail, min });
    }
  }
  stockoutWithDemand.sort((a, b) => b.sold30 - a.sold30);

  const cards: OperationalInsightCard[] = [];

  // Card 1: Frequent Stockouts / Low Stock
  if (stockoutWithDemand.length > 0 || lowStockList.length > 0) {
    const topNames = [...stockoutWithDemand.slice(0, 3).map((x) => `${x.name} (0 left, ${x.sold30} sold/30d)`), ...lowStockList.slice(0, 2).map((x) => `${x.name} (${x.avail}/${x.min}u)`)];
    cards.push({
      id: 'insight_stockouts',
      category: 'frequent_stockouts',
      severity: stockoutWithDemand.length > 0 ? 'critical' : 'warning',
      dataStatus: 'supported',
      title: 'Medicines Running Out / Low Coverage',
      summary: `${stockoutWithDemand.length} in-demand SKU(s) are currently at 0 stock and ${lowStockList.length} additional active SKU(s) are below minimum threshold.`,
      evidence: `Top impacted: ${topNames.slice(0, 3).join('; ')}`,
    });
  } else {
    cards.push({
      id: 'insight_stockouts',
      category: 'frequent_stockouts',
      severity: 'positive',
      dataStatus: 'supported',
      title: 'Medicines Running Out / Low Coverage',
      summary: 'No active selling medicines are currently stocked out in the selected scope.',
      evidence: `Checked ${activeProducts.length} active SKUs against 30d sales demand.`,
    });
  }

  // Card 2: Stock at Risk of Expiring
  if (expiredBatchCount > 0 || nearExp30BatchCount > 0) {
    cards.push({
      id: 'insight_expiry',
      category: 'expiry_risk',
      severity: expiredBatchCount > 0 ? 'critical' : 'warning',
      dataStatus: 'supported',
      title: 'Stock Expired or at 30-Day Expiry Risk',
      summary: `${expiredBatchCount} active batch(es) are already expired (₹${(expiredOnHandCostPaise / 100).toFixed(0)} at cost) and ${nearExp30BatchCount} batch(es) expire within 30 days (₹${(nearExp30CostPaise / 100).toFixed(0)} at cost).`,
      evidence: 'Review Expiry Surveillance to quarantine, return to supplier, or write off.',
    });
  } else {
    cards.push({
      id: 'insight_expiry',
      category: 'expiry_risk',
      severity: 'positive',
      dataStatus: 'supported',
      title: 'Stock Expired or at 30-Day Expiry Risk',
      summary: 'No active inventory is expired or expiring within the next 30 days.',
      evidence: `Evaluated ${scopedBatches.filter((b) => b.status === 'active').length} active batches.`,
    });
  }

  // Card 3: Recurring Supplier Delivery Delays (Strictly gated by purchaseDate vs receivedDate evidence)
  const delayReport = computeSupplierDelayMetrics({
    purchases,
    suppliers,
    branchId: effectiveBranch,
    defaultBranchId,
  });
  const delayedSuppliers = delayReport.metrics.filter((m) => m.isRecurringDelay);
  if (!delayReport.hasSufficientData) {
    cards.push({
      id: 'insight_supplier_delays',
      category: 'supplier_delays',
      severity: 'info',
      dataStatus: 'insufficient_data',
      title: 'Supplier Delivery Delays',
      summary: 'Insufficient purchase-to-receipt date records to evaluate recurring supplier delays.',
      evidence: `Found ${delayReport.totalDatedGrns} GRN(s) with distinct order & receipt dates; at least 2 dated GRNs per supplier are required.`,
    });
  } else if (delayedSuppliers.length > 0) {
    cards.push({
      id: 'insight_supplier_delays',
      category: 'supplier_delays',
      severity: 'warning',
      dataStatus: 'supported',
      title: 'Suppliers With Recurring Delivery Delays',
      summary: `${delayedSuppliers.length} supplier(s) delivered late on ≥50% of tracked GRNs compared with configured lead times.`,
      evidence: delayedSuppliers
        .slice(0, 2)
        .map((d) => `${d.supplierName}: ${d.delayedGrnCount}/${d.grnSampleCount} late (avg ${d.avgObservedLeadDays}d vs ${d.expectedLeadTimeDays}d)`)
        .join(' · '),
    });
  } else {
    cards.push({
      id: 'insight_supplier_delays',
      category: 'supplier_delays',
      severity: 'positive',
      dataStatus: 'supported',
      title: 'Supplier Delivery Delays',
      summary: 'Tracked suppliers have met expected delivery lead times across recorded GRNs.',
      evidence: `Evaluated ${delayReport.metrics.filter((m) => m.grnSampleCount >= 2).length} supplier(s) with ≥2 dated GRNs.`,
    });
  }

  // Card 4: Revenue Trend (7d vs prior 7d IST)
  if (billsRecent7d === 0 && billsPrior7d === 0) {
    cards.push({
      id: 'insight_revenue',
      category: 'revenue_trend',
      severity: 'info',
      dataStatus: 'insufficient_data',
      title: 'Revenue Trend (14-Day Comparison)',
      summary: 'Not enough completed bills in the past 14 days to compare weekly revenue momentum.',
      evidence: `Selected period total: ₹${(periodNetSalesInclTaxPaise / 100).toFixed(2)}`,
    });
  } else {
    const pctChange =
      revPrior7dPaise > 0
        ? ((revRecent7dPaise - revPrior7dPaise) / revPrior7dPaise) * 100
        : null;
    cards.push({
      id: 'insight_revenue',
      category: 'revenue_trend',
      severity: pctChange !== null && pctChange < -15 ? 'warning' : 'info',
      dataStatus: revPrior7dPaise > 0 ? 'supported' : 'insufficient_data',
      title: 'Revenue Trend (Last 7d vs Prior 7d)',
      summary:
        pctChange !== null
          ? `Last 7 days billed ₹${(revRecent7dPaise / 100).toFixed(0)} (${billsRecent7d} bills), ${
              pctChange >= 0 ? 'up' : 'down'
            } ${Math.abs(pctChange).toFixed(1)}% vs prior 7 days (₹${(revPrior7dPaise / 100).toFixed(0)}).`
          : `Last 7 days billed ₹${(revRecent7dPaise / 100).toFixed(0)} across ${billsRecent7d} bill(s); prior 7-day baseline has ₹0 sales.`,
      evidence: `Today: ₹${(todaySalesPaise / 100).toFixed(0)} · Est. Gross Margin: ${grossMarginPercent.toFixed(1)}% (short-window sales fluctuate; not a guaranteed trend).`,
    });
  }

  // Card 5: Slow-Moving On-Hand Stock
  const slowMovingSkus = activeProducts
    .map((p) => ({
      name: p.name,
      avail: availableByProduct.get(p.productId) || 0,
      sold30: sold30Map.get(p.productId) || 0,
      costValPaise: costStockByProduct.get(p.productId) || 0,
    }))
    .filter((x) => x.avail >= 10 && x.sold30 <= 2)
    .sort((a, b) => b.costValPaise - a.costValPaise);

  const slowCostPaise = slowMovingSkus.reduce((s, x) => s + x.costValPaise, 0);
  cards.push({
    id: 'insight_slow_moving',
    category: 'slow_moving',
    severity: slowMovingSkus.length > 0 ? 'warning' : 'positive',
    dataStatus: 'supported',
    title: 'Slow-Moving Stock Capital',
    summary:
      slowMovingSkus.length > 0
        ? `${slowMovingSkus.length} stocked SKU(s) have ≥10 units on hand with ≤2 units sold in 30 days, tying up ₹${(slowCostPaise / 100).toFixed(0)} at cost.`
        : 'No stocked products with ≥10 units on hand had near-zero movement over the last 30 days.',
    evidence:
      slowMovingSkus.length > 0
        ? `Largest slow-moving value: ${slowMovingSkus
            .slice(0, 3)
            .map((x) => `${x.name} (${x.avail}u, ₹${(x.costValPaise / 100).toFixed(0)})`)
            .join(', ')}`
        : 'Evaluated active on-hand products against 30-day counter sales.',
  });

  // Card 6: Suggested Replenishment (Owner-Gated)
  const smartSuggestions = computeSmartReorderSuggestions({
    products,
    batches,
    sales,
    purchases,
    suppliers,
    branchId: effectiveBranch,
    defaultBranchId,
    referenceDate,
  });
  const urgentReorders = smartSuggestions.filter((s) => s.urgency === 'critical' || s.urgency === 'high');
  const totalEstimatedOrderPaise = smartSuggestions.reduce((s, x) => s + x.estimatedOrderCostPaise, 0);

  cards.push({
    id: 'insight_replenishment',
    category: 'replenishment',
    severity: urgentReorders.length > 0 ? 'warning' : 'positive',
    dataStatus: 'supported',
    title: 'Suggested Replenishment (Owner-Gated)',
    summary:
      smartSuggestions.length > 0
        ? `${smartSuggestions.length} medicine(s) recommended for replenishment (${urgentReorders.length} critical/high urgency), estimated total ₹${(totalEstimatedOrderPaise / 100).toFixed(0)}.`
        : 'Current durable stock covers reorder thresholds and supplier lead times.',
    evidence:
      smartSuggestions.length > 0
        ? `Priority items: ${smartSuggestions
            .slice(0, 3)
            .map((s) => `${s.productName} (+${s.suggestedOrderUnits} ${s.baseUnit})`)
            .join(', ')} · Owner approval required in Alerts.`
        : 'Excludes batches expiring within 30 days from durable coverage.',
  });

  return {
    generatedAtIso: referenceDate.toISOString(),
    branchLabel,
    rangeLabel,
    cards,
    uncertaintyNotice:
      'All operational insights are calculated strictly from persisted Medical Zen transactions. Forecasts, seasonal weightings, and replenishment quantities are decision-support estimates — never guaranteed future outcomes or clinical instructions.',
    sanitizedAiPayload: {
      branchLabel,
      rangeLabel,
      metrics: {
        todaySalesInr: Number((todaySalesPaise / 100).toFixed(2)),
        periodNetSalesInr: Number((periodNetSalesInclTaxPaise / 100).toFixed(2)),
        grossMarginPercent: Number(grossMarginPercent.toFixed(1)),
        expiredStockLossInr: Number((expiredOnHandCostPaise / 100).toFixed(2)),
        nearExpiry30CostInr: Number((nearExp30CostPaise / 100).toFixed(2)),
        stockoutCount: stockoutWithDemand.length,
        lowStockCount: lowStockList.length,
        slowMovingCount: slowMovingSkus.length,
        reorderUrgentCount: urgentReorders.length,
        delayedSupplierCount: delayedSuppliers.length,
      },
      findings: cards.map((c) => ({
        category: c.category,
        title: c.title,
        summary: c.summary,
        evidence: c.evidence,
      })),
    },
  };
}
