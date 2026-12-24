import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSupplierReportAnalytics } from './supplierReports';
import type { Purchase, ReturnRecord, Supplier, SupplierPayment } from '../types/pharmacy';

test('buildSupplierReportAnalytics aggregates GST ITC buckets, debit note reversals, and FIFO aging', () => {
  const suppliers: Supplier[] = [
    {
      supplierId: 'sup_1',
      pharmacyId: 'ph_1',
      supplierCode: 'SUP-01',
      name: 'Alpha Pharma',
      gstin: '27AAACA5512D1Z4',
      paymentTermsDays: 30,
      openingBalancePaise: 0,
      payableBalancePaise: 11200,
      totalPurchasedPaise: 11200,
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-04-10T00:00:00.000Z',
      createdByUid: 'u1',
    },
    {
      supplierId: 'sup_2',
      pharmacyId: 'ph_1',
      supplierCode: 'SUP-02',
      name: 'Beta Unreg',
      gstin: null,
      paymentTermsDays: 15,
      openingBalancePaise: 0,
      payableBalancePaise: 10500,
      totalPurchasedPaise: 10500,
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-04-10T00:00:00.000Z',
      createdByUid: 'u1',
    },
  ];

  const purchases: Purchase[] = [
    {
      purchaseId: 'pur_1',
      pharmacyId: 'ph_1',
      supplierId: 'sup_1',
      supplierName: 'Alpha Pharma',
      supplierGstin: '27AAACA5512D1Z4',
      grnNumber: 'MZ/GRN/2026-27/00001',
      supplierInvoiceNo: 'INV-1',
      purchaseDate: '2026-04-10',
      dueDate: '2026-05-10',
      paymentTermsDays: 30,
      supplyType: 'intra_state',
      itcEligibility: 'eligible',
      taxablePaise: 10000,
      gstPaise: 1200,
      cgstPaise: 600,
      sgstPaise: 600,
      igstPaise: 0,
      itcEligiblePaise: 1200,
      status: 'posted',
      idempotencyKey: 'k1',
      totalPaise: 11200,
      lines: [],
      createdAt: '2026-04-10T06:00:00.000Z',
      updatedAt: '2026-04-10T06:00:00.000Z',
      createdByUid: 'u1',
    },
    {
      purchaseId: 'pur_2',
      pharmacyId: 'ph_1',
      supplierId: 'sup_2',
      supplierName: 'Beta Unreg',
      supplierGstin: null,
      grnNumber: 'MZ/GRN/2026-27/00002',
      supplierInvoiceNo: 'INV-2',
      purchaseDate: '2026-04-11',
      dueDate: '2026-04-26',
      paymentTermsDays: 15,
      supplyType: 'inter_state',
      itcEligibility: 'ineligible',
      taxablePaise: 10000,
      gstPaise: 500,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 500,
      itcEligiblePaise: 0,
      status: 'posted',
      idempotencyKey: 'k2',
      totalPaise: 10500,
      lines: [],
      createdAt: '2026-04-11T06:00:00.000Z',
      updatedAt: '2026-04-11T06:00:00.000Z',
      createdByUid: 'u1',
    },
    {
      purchaseId: 'pur_draft',
      pharmacyId: 'ph_1',
      supplierId: 'sup_1',
      supplierName: 'Alpha Pharma',
      supplierInvoiceNo: 'DRAFT',
      purchaseDate: '2026-04-12',
      status: 'draft',
      idempotencyKey: 'k3',
      totalPaise: 99999,
      lines: [],
      createdAt: '2026-04-12T06:00:00.000Z',
      updatedAt: '2026-04-12T06:00:00.000Z',
      createdByUid: 'u1',
    },
  ];

  const returns: ReturnRecord[] = [
    {
      returnId: 'ret_1',
      pharmacyId: 'ph_1',
      type: 'purchase_return',
      referenceId: 'pur_1',
      referenceNumber: 'INV-1',
      debitNoteNumber: 'MZ/DN/2026-27/00001',
      supplierId: 'sup_1',
      partyName: 'Alpha Pharma',
      reason: 'Damaged',
      totalPaise: 1120,
      taxAdjustedPaise: 120,
      itcReversalPaise: 120,
      refundMode: 'credit_adjustment',
      lines: [],
      idempotencyKey: 'rk1',
      createdAt: '2026-04-12T06:00:00.000Z',
      createdByUid: 'u1',
    },
  ];

  const payments: SupplierPayment[] = [
    {
      paymentId: 'spay_1',
      pharmacyId: 'ph_1',
      supplierId: 'sup_1',
      supplierNameSnapshot: 'Alpha Pharma',
      paymentDate: '2026-04-13',
      amountPaise: 5000,
      paymentMode: 'upi',
      idempotencyKey: 'pk1',
      createdAt: '2026-04-13T06:00:00.000Z',
      createdByUid: 'u1',
    },
  ];

  const result = buildSupplierReportAnalytics({
    suppliers,
    purchases,
    supplierPayments: payments,
    returns,
    startMs: Date.parse('2026-04-01T00:00:00+05:30'),
    endMs: Date.parse('2026-04-30T23:59:59+05:30'),
    isRangeValid: true,
    referenceDate: new Date('2026-05-05T12:00:00+05:30'),
  });

  // Draft PO excluded from financial report & ITC
  assert.equal(result.postedPurchasesInRange.length, 2);
  assert.equal(result.itcSummary.taxablePaise, 20000);
  assert.equal(result.itcSummary.cgstPaise, 600);
  assert.equal(result.itcSummary.sgstPaise, 600);
  assert.equal(result.itcSummary.igstPaise, 500);
  assert.equal(result.itcSummary.totalGstPaise, 1700);
  assert.equal(result.itcSummary.eligibleItcPaise, 1200);
  assert.equal(result.itcSummary.ineligibleGstPaise, 500);
  assert.equal(result.itcSummary.debitNoteItcReversalPaise, 120);
  assert.equal(result.itcSummary.netClaimableItcPaise, 1080);

  // Aging on 2026-05-05: Alpha (due 2026-05-10) is Not Due (11200 - 5000 - 1120 = 5080); Beta (due 2026-04-26) is 9 days overdue (10500)
  assert.equal(result.agingTotals.notDuePaise, 5080);
  assert.equal(result.agingTotals.bucket0To30Paise, 10500);
  assert.equal(result.agingTotals.totalOutstandingPaise, 15580);
});
