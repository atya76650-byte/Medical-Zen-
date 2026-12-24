import type {
  Purchase,
  ReturnRecord,
  Supplier,
  SupplierPayment,
} from '../types/pharmacy.ts';
import {
  computeSupplierPayableAging,
  type SupplierPayableAgingResult,
} from './rules.ts';

function getKolkataBusinessDateMs(dateStr?: string | null, fallbackIso?: string): number {
  if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) {
    const ms = Date.parse(`${dateStr.trim()}T12:00:00+05:30`);
    if (Number.isFinite(ms)) return ms;
  }
  if (fallbackIso) {
    const ms = Date.parse(fallbackIso);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

export interface SupplierPurchaseSummaryRow {
  supplierId: string;
  supplierCode: string | null;
  supplierName: string;
  gstin: string | null;
  status: 'active' | 'archived';
  grnCount: number;
  taxablePaise: number;
  gstPaise: number;
  purchasedPaise: number;
  paidInPeriodPaise: number;
  returnedInPeriodPaise: number;
  currentPayablePaise: number;
}

export interface SupplierAgingRow {
  supplierId: string;
  supplierCode: string | null;
  supplierName: string;
  paymentTermsDays: number;
  aging: SupplierPayableAgingResult;
}

export interface GstItcSummary {
  invoiceCount: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalGstPaise: number;
  eligibleItcPaise: number;
  pendingGstr2bGstPaise: number;
  blocked175GstPaise: number;
  ineligibleGstPaise: number;
  debitNoteCount: number;
  debitNoteTotalPaise: number;
  debitNoteTaxAdjustedPaise: number;
  debitNoteItcReversalPaise: number;
  netClaimableItcPaise: number;
}

export interface SupplierReportAnalytics {
  postedPurchasesInRange: Purchase[];
  purchaseReturnsInRange: ReturnRecord[];
  supplierPaymentsInRange: SupplierPayment[];
  supplierSummaryRows: SupplierPurchaseSummaryRow[];
  agingRows: SupplierAgingRow[];
  agingTotals: SupplierPayableAgingResult;
  itcSummary: GstItcSummary;
}

export function buildSupplierReportAnalytics(params: {
  suppliers: Supplier[];
  purchases: Purchase[];
  supplierPayments: SupplierPayment[];
  returns: ReturnRecord[];
  startMs: number;
  endMs: number;
  isRangeValid: boolean;
  referenceDate?: Date;
}): SupplierReportAnalytics {
  const {
    suppliers,
    purchases,
    supplierPayments,
    returns,
    startMs,
    endMs,
    isRangeValid,
    referenceDate,
  } = params;

  const inRange = (ms: number) => isRangeValid && ms >= startMs && ms <= endMs;

  const postedPurchasesInRange = purchases.filter((p) => {
    if (p.status !== 'posted') return false;
    const ms = getKolkataBusinessDateMs(p.purchaseDate, p.postedAt || p.createdAt);
    return inRange(ms);
  });

  const purchaseReturnsInRange = returns.filter((r) => {
    if (r.type !== 'purchase_return') return false;
    const ms = Date.parse(r.createdAt);
    return inRange(ms);
  });

  const supplierPaymentsInRange = supplierPayments.filter((pay) => {
    const ms = getKolkataBusinessDateMs(pay.paymentDate, pay.createdAt);
    return inRange(ms);
  });

  // Supplier-wise purchase summary
  const summaryMap = new Map<string, SupplierPurchaseSummaryRow>();
  for (const sup of suppliers) {
    summaryMap.set(sup.supplierId, {
      supplierId: sup.supplierId,
      supplierCode: sup.supplierCode ?? null,
      supplierName: sup.name,
      gstin: sup.gstin ?? null,
      status: sup.status,
      grnCount: 0,
      taxablePaise: 0,
      gstPaise: 0,
      purchasedPaise: 0,
      paidInPeriodPaise: 0,
      returnedInPeriodPaise: 0,
      currentPayablePaise: sup.payableBalancePaise || 0,
    });
  }

  for (const pur of postedPurchasesInRange) {
    const key = pur.supplierId || `name:${pur.supplierName}`;
    const existing = summaryMap.get(key) || {
      supplierId: key,
      supplierCode: null,
      supplierName: pur.supplierName,
      gstin: pur.supplierGstin ?? null,
      status: 'active' as const,
      grnCount: 0,
      taxablePaise: 0,
      gstPaise: 0,
      purchasedPaise: 0,
      paidInPeriodPaise: 0,
      returnedInPeriodPaise: 0,
      currentPayablePaise: 0,
    };
    existing.grnCount += 1;
    existing.taxablePaise += pur.taxablePaise ?? pur.totalPaise;
    existing.gstPaise += pur.gstPaise ?? 0;
    existing.purchasedPaise += pur.totalPaise;
    summaryMap.set(key, existing);
  }

  for (const pay of supplierPaymentsInRange) {
    const row = summaryMap.get(pay.supplierId);
    if (row) {
      row.paidInPeriodPaise += pay.amountPaise;
    }
  }

  for (const ret of purchaseReturnsInRange) {
    const pur = purchases.find((p) => p.purchaseId === ret.referenceId);
    const supId = ret.supplierId || pur?.supplierId || '';
    const row = summaryMap.get(supId);
    if (row) {
      row.returnedInPeriodPaise += ret.totalPaise;
    }
  }

  const supplierSummaryRows = Array.from(summaryMap.values())
    .filter(
      (r) =>
        r.grnCount > 0 ||
        r.paidInPeriodPaise > 0 ||
        r.returnedInPeriodPaise > 0 ||
        r.currentPayablePaise > 0
    )
    .sort((a, b) => b.purchasedPaise - a.purchasedPaise || b.currentPayablePaise - a.currentPayablePaise);

  // Payable aging snapshot across all suppliers
  const agingRows: SupplierAgingRow[] = [];
  const agingTotals: SupplierPayableAgingResult = {
    notDuePaise: 0,
    bucket0To30Paise: 0,
    bucket31To60Paise: 0,
    bucket61To90Paise: 0,
    bucket90PlusPaise: 0,
    overdueTotalPaise: 0,
    totalOutstandingPaise: 0,
  };

  for (const sup of suppliers) {
    const supPurchases = purchases.filter((p) => p.supplierId === sup.supplierId);
    const supPayments = supplierPayments.filter((p) => p.supplierId === sup.supplierId);
    const supReturns = returns.filter(
      (r) => r.type === 'purchase_return' && r.supplierId === sup.supplierId
    );
    const aging = computeSupplierPayableAging({
      openingBalancePaise: sup.openingBalancePaise ?? 0,
      supplierCreatedAt: sup.createdAt,
      purchases: supPurchases,
      payments: supPayments,
      returns: supReturns,
      referenceDate,
    });
    if (aging.totalOutstandingPaise > 0 || sup.payableBalancePaise > 0) {
      agingRows.push({
        supplierId: sup.supplierId,
        supplierCode: sup.supplierCode ?? null,
        supplierName: sup.name,
        paymentTermsDays: sup.paymentTermsDays ?? 0,
        aging,
      });
      agingTotals.notDuePaise += aging.notDuePaise;
      agingTotals.bucket0To30Paise += aging.bucket0To30Paise;
      agingTotals.bucket31To60Paise += aging.bucket31To60Paise;
      agingTotals.bucket61To90Paise += aging.bucket61To90Paise;
      agingTotals.bucket90PlusPaise += aging.bucket90PlusPaise;
      agingTotals.overdueTotalPaise += aging.overdueTotalPaise;
      agingTotals.totalOutstandingPaise += aging.totalOutstandingPaise;
    }
  }
  agingRows.sort((a, b) => b.aging.totalOutstandingPaise - a.aging.totalOutstandingPaise);

  // GST Purchase Register & ITC Summary
  let taxablePaise = 0;
  let cgstPaise = 0;
  let sgstPaise = 0;
  let igstPaise = 0;
  let totalGstPaise = 0;
  let eligibleItcPaise = 0;
  let pendingGstr2bGstPaise = 0;
  let blocked175GstPaise = 0;
  let ineligibleGstPaise = 0;

  for (const pur of postedPurchasesInRange) {
    const lineGst = pur.gstPaise ?? 0;
    const isInter = pur.supplyType === 'inter_state';
    const cgst = pur.cgstPaise ?? (isInter ? 0 : Math.floor(lineGst / 2));
    const sgst = pur.sgstPaise ?? (isInter ? 0 : lineGst - cgst);
    const igst = pur.igstPaise ?? (isInter ? lineGst : 0);

    taxablePaise += pur.taxablePaise ?? pur.totalPaise - lineGst;
    cgstPaise += cgst;
    sgstPaise += sgst;
    igstPaise += igst;
    totalGstPaise += lineGst;

    const status = pur.itcEligibility ?? (pur.supplierGstin ? 'eligible' : 'ineligible');
    if (status === 'eligible') {
      eligibleItcPaise += pur.itcEligiblePaise ?? lineGst;
    } else if (status === 'pending_gstr2b') {
      pendingGstr2bGstPaise += lineGst;
    } else if (status === 'blocked_17_5') {
      blocked175GstPaise += lineGst;
    } else {
      ineligibleGstPaise += lineGst;
    }
  }

  let debitNoteTotalPaise = 0;
  let debitNoteTaxAdjustedPaise = 0;
  let debitNoteItcReversalPaise = 0;
  for (const ret of purchaseReturnsInRange) {
    debitNoteTotalPaise += ret.totalPaise;
    debitNoteTaxAdjustedPaise += ret.taxAdjustedPaise ?? 0;
    debitNoteItcReversalPaise += ret.itcReversalPaise ?? 0;
  }

  return {
    postedPurchasesInRange,
    purchaseReturnsInRange,
    supplierPaymentsInRange,
    supplierSummaryRows,
    agingRows,
    agingTotals,
    itcSummary: {
      invoiceCount: postedPurchasesInRange.length,
      taxablePaise,
      cgstPaise,
      sgstPaise,
      igstPaise,
      totalGstPaise,
      eligibleItcPaise,
      pendingGstr2bGstPaise,
      blocked175GstPaise,
      ineligibleGstPaise,
      debitNoteCount: purchaseReturnsInRange.length,
      debitNoteTotalPaise,
      debitNoteTaxAdjustedPaise,
      debitNoteItcReversalPaise,
      netClaimableItcPaise: eligibleItcPaise - debitNoteItcReversalPaise,
    },
  };
}
