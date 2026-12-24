import test from 'node:test';
import assert from 'node:assert/strict';
import { getKolkataDateRangeBounds, getKolkataDateString } from './rules.ts';
import {
  buildBusinessDashboardMetrics,
  buildProfitAndLossReport,
  buildGstComplianceReport,
  buildScheduleHRegister,
  buildCashBookReport,
  buildPaymentCollectionReport,
  buildCustomerLedgerReport,
  buildBranchComparisonReport,
  buildInventoryReconciliationSummary,
} from './reportsEngine.ts';
import type {
  Batch,
  Branch,
  Customer,
  CustomerLedgerEntry,
  CustomerPayment,
  InventoryAdjustment,
  OperatingExpense,
  Pharmacy,
  PharmacySettings,
  Product,
  Purchase,
  ReturnRecord,
  Sale,
  StockMovement,
  Supplier,
  SupplierPayment,
} from '../types/pharmacy.ts';

function buildFixture() {
  // Reference "today" in IST = 2026-07-15 (12:00 IST = 06:30 UTC)
  const referenceDate = new Date('2026-07-15T06:30:00.000Z');
  const monthBounds = getKolkataDateRangeBounds('custom', '2026-07-01', '2026-07-15', referenceDate);

  const pharmacy: Pharmacy = {
    pharmacyId: 'ph_test',
    name: 'Test Care Pharmacy',
    addressLine: '10 MG Road',
    city: 'Pune',
    state: 'Maharashtra',
    pincode: '411001',
    phone: '+919820012345',
    drugLicenceNo: 'MH-PZ1-12345',
    gstin: '27AABCU9603R1ZM',
    invoicePrefix: 'MZ',
    nextInvoiceSeq: 10,
    financialYearStartMonth: 4,
    roundOffBill: false,
    requireScheduleHDetails: true,
    subscriptionStatus: 'active',
    trialEndsAt: '2026-12-31T23:59:59.999Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-07-15T06:30:00.000Z',
    ownerUid: 'uid_owner',
    createdByUid: 'uid_owner',
  };

  const settings: PharmacySettings = {
    pharmacyId: 'ph_test',
    invoicePrefix: 'MZ',
    roundOffBill: false,
    requireScheduleHDetails: true,
    lowStockDefaultThreshold: 10,
    expiryAlertDays: 90,
    enableBranches: true,
    defaultBranchId: 'br_main',
    defaultSupplyState: 'Maharashtra',
    retentionNote: '',
    updatedAt: '2026-07-15T06:30:00.000Z',
    updatedByUid: 'uid_owner',
  };

  const branches: Branch[] = [
    {
      branchId: 'br_main',
      pharmacyId: 'ph_test',
      name: 'Main Branch',
      code: 'MAIN',
      addressLine: '10 MG Road',
      city: 'Pune',
      state: 'Maharashtra',
      pincode: '411001',
      phone: '+919820012345',
      isDefault: true,
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      createdByUid: 'uid_owner',
    },
    {
      branchId: 'br_west',
      pharmacyId: 'ph_test',
      name: 'West Branch',
      code: 'WEST',
      addressLine: '20 FC Road',
      city: 'Pune',
      state: 'Maharashtra',
      pincode: '411004',
      phone: '+919820054321',
      isDefault: false,
      status: 'active',
      createdAt: '2026-02-01T00:00:00.000Z',
      updatedAt: '2026-02-01T00:00:00.000Z',
      createdByUid: 'uid_owner',
    },
  ];

  const products: Product[] = [
    {
      productId: 'prod_dolo',
      pharmacyId: 'ph_test',
      name: 'Dolo 650',
      genericName: 'Paracetamol',
      manufacturer: 'Micro Labs',
      dosageForm: 'tablet',
      strength: '650mg',
      packSize: '15 tablets',
      unitsPerPack: 15,
      baseUnit: 'tablet',
      hsnCode: '3004',
      taxCategory: 'taxable',
      gstPercent: 12,
      mrpPaise: 5600,
      isScheduleH: false,
      lowStockThreshold: 10,
      status: 'active',
      source: 'pharmacy_entered',
      verified: true,
      verifiedByUid: 'uid_owner',
      verifiedAt: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      createdByUid: 'uid_owner',
    },
    {
      productId: 'prod_azithro',
      pharmacyId: 'ph_test',
      name: 'Azithral 500',
      genericName: 'Azithromycin',
      manufacturer: 'Alembic',
      dosageForm: 'tablet',
      strength: '500mg',
      packSize: '5 tablets',
      unitsPerPack: 5,
      baseUnit: 'tablet',
      hsnCode: '3004',
      taxCategory: 'taxable',
      gstPercent: 12,
      mrpPaise: 11200,
      isScheduleH: true,
      lowStockThreshold: 5,
      status: 'active',
      source: 'pharmacy_entered',
      verified: true,
      verifiedByUid: 'uid_owner',
      verifiedAt: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      createdByUid: 'uid_owner',
    },
    {
      productId: 'prod_blood',
      pharmacyId: 'ph_test',
      name: 'Exempt Contraceptive Kit',
      genericName: 'Hormonal',
      manufacturer: 'HLL',
      dosageForm: 'other',
      strength: '1 Kit',
      packSize: '1 kit',
      unitsPerPack: 1,
      baseUnit: 'pack',
      hsnCode: '300290',
      taxCategory: 'exempt',
      gstPercent: 0,
      mrpPaise: 5000,
      isScheduleH: false,
      lowStockThreshold: 3,
      status: 'active',
      source: 'pharmacy_entered',
      verified: true,
      verifiedByUid: 'uid_owner',
      verifiedAt: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      createdByUid: 'uid_owner',
    },
  ];

  const batches: Batch[] = [
    {
      batchId: 'b_dolo',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      productId: 'prod_dolo',
      batchNumber: 'DOLO01',
      batchKey: 'DOLO01',
      expiryDate: '2026-08-05T23:59:59.999Z', // 21 days from 2026-07-15 -> nearExpiry30
      quantityOnHand: 8, // <= threshold 10 -> low stock!
      purchasePricePaise: 3000, // 8 * 3000 = 24000
      sellingPricePaise: 5600, // 8 * 5600 = 44800
      supplierName: 'Cipla Distributors',
      purchaseId: 'pur_1',
      status: 'active',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-07-15T06:00:00.000Z',
    },
    {
      batchId: 'b_az_exp',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      productId: 'prod_azithro',
      batchNumber: 'AZEXP',
      batchKey: 'AZEXP',
      expiryDate: '2026-06-30T23:59:59.999Z', // already expired on 2026-07-15
      quantityOnHand: 2, // 2 * 6000 = 12000 expiredOnHandCostPaise
      purchasePricePaise: 6000,
      sellingPricePaise: 11200,
      supplierName: 'Cipla Distributors',
      purchaseId: 'pur_1',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      batchId: 'b_west_az',
      pharmacyId: 'ph_test',
      branchId: 'br_west',
      productId: 'prod_azithro',
      batchNumber: 'AZW1',
      batchKey: 'AZW1',
      expiryDate: '2027-06-30T23:59:59.999Z',
      quantityOnHand: 10, // 10 * 6000 = 60000
      purchasePricePaise: 6000,
      sellingPricePaise: 11200,
      supplierName: 'Cipla Distributors',
      purchaseId: 'pur_1',
      status: 'active',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    },
  ];

  const customers: Customer[] = [
    {
      customerId: 'cust_b2b',
      pharmacyId: 'ph_test',
      name: 'Apollo Clinic',
      phone: '+919811112222',
      gstin: '27AAACA1234A1Z5',
      creditBalancePaise: 5000,
      totalSpentPaise: 22400,
      totalInvoicesCount: 1,
      status: 'active',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-07-15T06:00:00.000Z',
      createdByUid: 'uid_owner',
    },
    {
      customerId: 'cust_retail',
      pharmacyId: 'ph_test',
      name: 'Ramesh Rao',
      phone: '+919876543210',
      creditBalancePaise: 1000,
      totalSpentPaise: 5600,
      totalInvoicesCount: 1,
      status: 'active',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-07-15T06:00:00.000Z',
      createdByUid: 'uid_owner',
    },
  ];

  // Sales:
  // s1: 2026-07-15T06:00Z (= 2026-07-15 11:30 IST -> Today!) B2B inter-state Schedule H (qty 2 Azithro = 22400, tax = 2400 IGST, cost = 2*6000 = 12000).
  //     Split: Cash 17400 + Credit 5000 (collected = 17400, creditDue = 5000).
  // s2: 2026-07-10T18:45Z (= 2026-07-11 00:15 IST -> 7 days window, NOT today!) Retail Cash (1 Dolo = 5600, tax = 600 -> 300 CGST + 300 SGST, cost = 3000) + 1 Exempt (5000, tax 0, cost 2500). Total 10600, discount 0.
  // s3: 2026-06-29T18:29:59.999Z (= 2026-06-29 23:59:59.999 IST -> BEFORE July range! Cash inflow 4000 for Cash Book Opening Balance test).
  // s4: West branch sale on 2026-07-12T10:00Z (1 Dolo = 5600 UPI, cost 3000)
  const sales: Sale[] = [
    {
      saleId: 's1',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      customerId: 'cust_b2b',
      invoiceNumber: 'MZ/2026-27/00002',
      financialYear: '2026-27',
      customerName: 'Apollo Clinic',
      customerPhone: '+919811112222',
      customerGstin: '27AAACA1234A1Z5',
      supplyType: 'inter_state',
      placeOfSupplyState: 'Karnataka',
      subtotalPaise: 22400,
      discountPaise: 0,
      gstPaise: 2400,
      roundOffPaise: 0,
      totalPaise: 22400,
      paymentMode: 'split',
      paymentComponents: [
        { mode: 'cash', amountPaise: 17400 },
        { mode: 'credit', amountPaise: 5000 },
      ],
      paymentStatus: 'partial',
      collectedPaise: 17400,
      creditDuePaise: 5000,
      amountPaidPaise: 17400,
      changePaise: 0,
      status: 'completed',
      shareToken: 'tok1',
      shareRevoked: false,
      shareExpiresAt: '2026-08-15T00:00:00.000Z',
      scheduleH: {
        prescriberName: 'Dr. S. Kulkarni',
        prescriberRegNo: 'MMC-4455',
        prescriptionDate: '2026-07-15',
      },
      lines: [
        {
          productId: 'prod_azithro',
          productNameSnapshot: 'Azithral 500',
          strengthSnapshot: '500mg',
          batchId: 'b_az_exp',
          batchNumberSnapshot: 'AZEXP',
          expiryDateSnapshot: '2026-06-30T23:59:59.999Z',
          quantity: 2,
          unitPricePaise: 11200,
          lineTotalPaise: 22400,
          gstPercent: 12,
          gstPaise: 2400,
          hsnCodeSnapshot: '3004',
          taxCategorySnapshot: 'taxable',
          cgstPaise: 0,
          sgstPaise: 0,
          igstPaise: 2400,
          costPricePaiseSnapshot: 6000,
        },
      ],
      createdAt: '2026-07-15T06:00:00.000Z',
      updatedAt: '2026-07-15T06:00:00.000Z',
      createdByUid: 'uid_owner',
    },
    {
      saleId: 's2',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      customerId: 'cust_retail',
      invoiceNumber: 'MZ/2026-27/00001',
      financialYear: '2026-27',
      customerName: 'Ramesh Rao',
      customerPhone: '+919876543210',
      supplyType: 'intra_state',
      subtotalPaise: 10600,
      discountPaise: 0,
      gstPaise: 600,
      roundOffPaise: 0,
      totalPaise: 10600,
      paymentMode: 'split',
      paymentComponents: [
        { mode: 'cash', amountPaise: 6000 },
        { mode: 'upi', amountPaise: 4600 },
      ],
      paymentStatus: 'paid',
      collectedPaise: 10600,
      creditDuePaise: 0,
      amountPaidPaise: 10600,
      changePaise: 0,
      status: 'completed',
      shareToken: 'tok2',
      shareRevoked: false,
      shareExpiresAt: '2026-08-15T00:00:00.000Z',
      scheduleH: null,
      lines: [
        {
          productId: 'prod_dolo',
          productNameSnapshot: 'Dolo 650',
          strengthSnapshot: '650mg',
          batchId: 'b_dolo',
          batchNumberSnapshot: 'DOLO01',
          expiryDateSnapshot: '2026-08-05T23:59:59.999Z',
          quantity: 1,
          unitPricePaise: 5600,
          lineTotalPaise: 5600,
          gstPercent: 12,
          gstPaise: 600,
          hsnCodeSnapshot: '3004',
          taxCategorySnapshot: 'taxable',
          cgstPaise: 300,
          sgstPaise: 300,
          igstPaise: 0,
          costPricePaiseSnapshot: 3000,
        },
        {
          productId: 'prod_blood',
          productNameSnapshot: 'Exempt Contraceptive Kit',
          strengthSnapshot: '1 Kit',
          batchId: 'b_dolo',
          batchNumberSnapshot: 'EX01',
          expiryDateSnapshot: '2028-01-01T00:00:00.000Z',
          quantity: 1,
          unitPricePaise: 5000,
          lineTotalPaise: 5000,
          gstPercent: 0,
          gstPaise: 0,
          hsnCodeSnapshot: '300290',
          taxCategorySnapshot: 'exempt',
          cgstPaise: 0,
          sgstPaise: 0,
          igstPaise: 0,
          costPricePaiseSnapshot: 2500,
        },
      ],
      createdAt: '2026-07-10T18:45:00.000Z', // 2026-07-11 00:15 IST!
      updatedAt: '2026-07-10T18:45:00.000Z',
      createdByUid: 'uid_owner',
    },
    {
      saleId: 's3_june',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      invoiceNumber: 'MZ/2026-27/00000',
      financialYear: '2026-27',
      customerName: 'June Opening Cash',
      customerPhone: null,
      subtotalPaise: 4000,
      discountPaise: 0,
      gstPaise: 0,
      roundOffPaise: 0,
      totalPaise: 4000,
      paymentMode: 'cash',
      paymentComponents: [{ mode: 'cash', amountPaise: 4000 }],
      paymentStatus: 'paid',
      collectedPaise: 4000,
      creditDuePaise: 0,
      amountPaidPaise: 4000,
      changePaise: 0,
      status: 'completed',
      shareToken: 'tok3',
      shareRevoked: false,
      shareExpiresAt: '2026-08-15T00:00:00.000Z',
      lines: [],
      createdAt: '2026-06-29T18:29:59.999Z', // 2026-06-29 23:59:59 IST -> Opening Cash before July 1!
      updatedAt: '2026-06-29T18:29:59.999Z',
      createdByUid: 'uid_owner',
    },
    {
      saleId: 's4_west',
      pharmacyId: 'ph_test',
      branchId: 'br_west',
      invoiceNumber: 'MZ/2026-27/00003',
      financialYear: '2026-27',
      customerName: 'West Walkin',
      customerPhone: null,
      subtotalPaise: 5600,
      discountPaise: 0,
      gstPaise: 600,
      roundOffPaise: 0,
      totalPaise: 5600,
      paymentMode: 'upi',
      paymentComponents: [{ mode: 'upi', amountPaise: 5600 }],
      paymentStatus: 'paid',
      collectedPaise: 5600,
      creditDuePaise: 0,
      amountPaidPaise: 5600,
      changePaise: 0,
      status: 'completed',
      shareToken: 'tok4',
      shareRevoked: false,
      shareExpiresAt: '2026-08-15T00:00:00.000Z',
      lines: [
        {
          productId: 'prod_dolo',
          productNameSnapshot: 'Dolo 650',
          strengthSnapshot: '650mg',
          batchId: 'b_west_az',
          batchNumberSnapshot: 'AZW1',
          expiryDateSnapshot: '2027-06-30T23:59:59.999Z',
          quantity: 1,
          unitPricePaise: 5600,
          lineTotalPaise: 5600,
          gstPercent: 12,
          gstPaise: 600,
          hsnCodeSnapshot: '3004',
          taxCategorySnapshot: 'taxable',
          cgstPaise: 300,
          sgstPaise: 300,
          igstPaise: 0,
          costPricePaiseSnapshot: 3000,
        },
      ],
      createdAt: '2026-07-12T10:00:00.000Z',
      updatedAt: '2026-07-12T10:00:00.000Z',
      createdByUid: 'uid_owner',
    },
    // Cancelled Schedule H sale with missing prescriber for testing includeCancelled filter
    {
      saleId: 's5_cancelled_schh',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      invoiceNumber: 'MZ/2026-27/00004',
      financialYear: '2026-27',
      customerName: 'Void Patient',
      customerPhone: '+919900001111',
      subtotalPaise: 11200,
      discountPaise: 0,
      gstPaise: 1200,
      roundOffPaise: 0,
      totalPaise: 11200,
      paymentMode: 'cash',
      amountPaidPaise: 11200,
      changePaise: 0,
      status: 'cancelled',
      shareToken: 'tok5',
      shareRevoked: true,
      shareExpiresAt: '2026-08-15T00:00:00.000Z',
      scheduleH: null,
      lines: [
        {
          productId: 'prod_azithro',
          productNameSnapshot: 'Azithral 500',
          strengthSnapshot: '500mg',
          batchId: 'b_az_exp',
          batchNumberSnapshot: 'AZEXP',
          expiryDateSnapshot: '2026-06-30T23:59:59.999Z',
          quantity: 1,
          unitPricePaise: 11200,
          lineTotalPaise: 11200,
          gstPercent: 12,
          gstPaise: 1200,
          costPricePaiseSnapshot: 6000,
        },
      ],
      createdAt: '2026-07-14T10:00:00.000Z',
      updatedAt: '2026-07-14T10:00:00.000Z',
      createdByUid: 'uid_owner',
    },
  ];

  // Udhar payment received in July: +1500 UPI
  const customerPayments: CustomerPayment[] = [
    {
      paymentId: 'cp1',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      customerId: 'cust_retail',
      customerNameSnapshot: 'Ramesh Rao',
      receiptNumber: 'MZ/RCPT/2026-27/00001',
      amountPaise: 1500,
      paymentMode: 'upi',
      idempotencyKey: 'cp-idemp-1',
      createdAt: '2026-07-14T12:00:00.000Z',
      createdByUid: 'uid_owner',
    },
  ];

  const customerLedger: CustomerLedgerEntry[] = [
    {
      entryId: 'cl1',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      customerId: 'cust_b2b',
      entryType: 'sale_credit',
      amountDeltaPaise: 5000,
      balanceAfterPaise: 5000,
      referenceType: 'sale',
      referenceId: 's1',
      referenceNumber: 'MZ/2026-27/00002',
      createdAt: '2026-07-15T06:00:00.000Z',
      createdByUid: 'uid_owner',
    },
    {
      entryId: 'cl2',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      customerId: 'cust_retail',
      entryType: 'payment',
      amountDeltaPaise: -1500,
      balanceAfterPaise: 1000,
      referenceType: 'customer_payment',
      referenceId: 'cp1',
      referenceNumber: 'MZ/RCPT/2026-27/00001',
      paymentMode: 'upi',
      createdAt: '2026-07-14T12:00:00.000Z',
      createdByUid: 'uid_owner',
    },
  ];

  const suppliers: Supplier[] = [
    {
      supplierId: 'sup_1',
      pharmacyId: 'ph_test',
      supplierCode: 'SUP-01',
      name: 'Cipla Distributors',
      canonicalNameKey: 'cipladistributors',
      gstin: '27AABCC1234C1Z9',
      paymentTermsDays: 30,
      openingBalancePaise: 0,
      payableBalancePaise: 44800,
      totalPurchasedPaise: 44800,
      totalPaidPaise: 0,
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-07-05T00:00:00.000Z',
      createdByUid: 'uid_owner',
    },
  ];

  const purchases: Purchase[] = [
    {
      purchaseId: 'pur_1',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      supplierId: 'sup_1',
      supplierName: 'Cipla Distributors',
      supplierGstin: '27AABCC1234C1Z9',
      supplierInvoiceNo: 'CD-101',
      grnNumber: 'MZ/GRN/2026-27/00001',
      purchaseDate: '2026-07-05',
      dueDate: '2026-08-04',
      supplyType: 'intra_state',
      itcEligibility: 'eligible',
      taxablePaise: 40000,
      cgstPaise: 2400,
      sgstPaise: 2400,
      igstPaise: 0,
      gstPaise: 4800,
      itcEligiblePaise: 4800,
      totalPaise: 44800,
      status: 'posted',
      idempotencyKey: 'pur-idemp-1',
      lines: [],
      createdAt: '2026-07-05T10:00:00.000Z',
      updatedAt: '2026-07-05T10:00:00.000Z',
      postedAt: '2026-07-05T10:00:00.000Z',
      createdByUid: 'uid_owner',
    },
  ];

  // Sales Return on s2 (1 Dolo returned, non-restockable write-off, cash refund 5600)
  const returns: ReturnRecord[] = [
    {
      returnId: 'ret_1',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      type: 'sales_return',
      referenceId: 's2',
      referenceNumber: 'MZ/2026-27/00001',
      creditNoteNumber: 'MZ/CN/2026-27/00001',
      customerId: 'cust_retail',
      partyName: 'Ramesh Rao',
      reason: 'Damaged blister on opening',
      refundMode: 'cash',
      inspectionStatus: 'inspected',
      idempotencyKey: 'ret-idemp-1',
      totalPaise: 5600,
      taxAdjustedPaise: 600,
      lines: [
        {
          productId: 'prod_dolo',
          productNameSnapshot: 'Dolo 650',
          batchId: 'b_dolo',
          batchNumberSnapshot: 'DOLO01',
          quantity: 1,
          unitPricePaise: 5600,
          gstPercent: 12,
          taxAdjustedPaise: 600,
          lineTotalPaise: 5600,
          disposition: 'written_off',
          inspectionOutcome: 'written_off',
        },
      ],
      createdAt: '2026-07-13T10:00:00.000Z',
      createdByUid: 'uid_owner',
    },
  ];

  const supplierPayments: SupplierPayment[] = [
    {
      paymentId: 'sp_1',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      supplierId: 'sup_1',
      supplierNameSnapshot: 'Cipla Distributors',
      voucherNumber: 'MZ/PAY/2026-27/00001',
      paymentDate: '2026-07-14',
      amountPaise: 2000,
      paymentMode: 'cash',
      idempotencyKey: 'sp-idemp-1',
      createdAt: '2026-07-14T11:00:00.000Z',
      createdByUid: 'uid_owner',
    },
  ];

  const operatingExpenses: OperatingExpense[] = [
    {
      expenseId: 'exp_1',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      expenseDate: '2026-07-10',
      category: 'rent',
      description: 'July Shop Rent Cash Advance',
      amountPaise: 5000,
      paymentMode: 'cash',
      voucherNumber: 'MZ/EXP/2026-27/00001',
      status: 'active',
      idempotencyKey: 'exp-1',
      createdAt: '2026-07-10T09:00:00.000Z',
      updatedAt: '2026-07-10T09:00:00.000Z',
      createdByUid: 'uid_owner',
    },
    {
      expenseId: 'exp_void',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      expenseDate: '2026-07-11',
      category: 'misc',
      description: 'Voided Duplicate Entry',
      amountPaise: 99999,
      paymentMode: 'cash',
      voucherNumber: 'MZ/EXP/2026-27/00002',
      status: 'voided',
      voidReason: 'Duplicate voucher',
      idempotencyKey: 'exp-void',
      createdAt: '2026-07-11T09:00:00.000Z',
      updatedAt: '2026-07-11T09:05:00.000Z',
      createdByUid: 'uid_owner',
    },
  ];

  const stockMovements: StockMovement[] = [
    {
      id: 'm1',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      batchId: 'b_dolo',
      productId: 'prod_dolo',
      type: 'purchase_in',
      quantityDelta: 9,
      balanceAfter: 9,
      referenceType: 'purchase',
      referenceId: 'pur_1',
      createdByUid: 'uid_owner',
      createdAt: '2026-07-05T10:00:00.000Z',
    },
    {
      id: 'm2',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      batchId: 'b_dolo',
      productId: 'prod_dolo',
      type: 'sale_out',
      quantityDelta: -1,
      balanceAfter: 8,
      referenceType: 'sale',
      referenceId: 's2',
      createdByUid: 'uid_owner',
      createdAt: '2026-07-10T18:45:00.000Z',
    },
    {
      id: 'm3',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      batchId: 'b_az_exp',
      productId: 'prod_azithro',
      type: 'purchase_in',
      quantityDelta: 4,
      balanceAfter: 4,
      referenceType: 'purchase',
      referenceId: 'pur_1',
      createdByUid: 'uid_owner',
      createdAt: '2026-07-05T10:00:00.000Z',
    },
    {
      id: 'm4',
      pharmacyId: 'ph_test',
      branchId: 'br_main',
      batchId: 'b_az_exp',
      productId: 'prod_azithro',
      type: 'sale_out',
      quantityDelta: -2,
      balanceAfter: 2,
      referenceType: 'sale',
      referenceId: 's1',
      createdByUid: 'uid_owner',
      createdAt: '2026-07-15T06:00:00.000Z',
    },
    {
      id: 'm5',
      pharmacyId: 'ph_test',
      branchId: 'br_west',
      batchId: 'b_west_az',
      productId: 'prod_azithro',
      type: 'purchase_in',
      quantityDelta: 10,
      balanceAfter: 10,
      referenceType: 'purchase',
      referenceId: 'pur_1',
      createdByUid: 'uid_owner',
      createdAt: '2026-07-05T10:00:00.000Z',
    },
  ];

  const adjustments: InventoryAdjustment[] = [];

  return {
    referenceDate,
    monthBounds,
    pharmacy,
    settings,
    branches,
    products,
    batches,
    customers,
    sales,
    customerPayments,
    customerLedger,
    suppliers,
    purchases,
    returns,
    supplierPayments,
    operatingExpenses,
    stockMovements,
    adjustments,
  };
}

test('Reports Engine: Asia/Kolkata date boundary places 18:30 UTC into next IST day', () => {
  // 2026-07-14T18:30:00.000Z === 2026-07-15 00:00:00 IST
  assert.equal(getKolkataDateString(new Date('2026-07-14T18:30:00.000Z')), '2026-07-15');
  assert.equal(getKolkataDateString(new Date('2026-07-14T18:29:59.999Z')), '2026-07-14');
});

test('Reports Engine: Business Dashboard reconciles collections, credit separation, stock valuation, and velocity', () => {
  const f = buildFixture();
  const metrics = buildBusinessDashboardMetrics({
    products: f.products,
    batches: f.batches,
    sales: f.sales,
    purchases: f.purchases,
    customers: f.customers,
    customerPayments: f.customerPayments,
    suppliers: f.suppliers,
    returns: f.returns,
    stockMovements: f.stockMovements,
    operatingExpenses: f.operatingExpenses,
    startMs: f.monthBounds.startMs,
    endMs: f.monthBounds.endMs,
    isRangeValid: f.monthBounds.isValid,
    branchFilterId: 'br_main',
    defaultBranchId: 'br_main',
    referenceDate: f.referenceDate,
  });

  // Main branch in July 1-15: s1 (22400) + s2 (10600) = 33000 billed; minus ret_1 (5600) = 27400 net sales incl tax
  assert.equal(metrics.todaySalesPaise, 22400);
  assert.equal(metrics.todayBillCount, 1);
  assert.equal(metrics.weeklySalesPaise, 33000); // s2 is on 2026-07-11 IST -> within 7 days of Jul 15
  assert.equal(metrics.monthlySalesPaise, 33000);
  assert.equal(metrics.periodBilledSalesPaise, 33000);
  assert.equal(metrics.periodNetSalesInclTaxPaise, 27400);

  // Cash: 17400 (s1) + 6000 (s2) = 23400
  // UPI: 4600 (s2) + 1500 (cp1) = 6100
  // Credit extended = 5000 (NOT counted in totalCollectedPaise!)
  assert.equal(metrics.cashCollectedPaise, 23400);
  assert.equal(metrics.upiCollectedPaise, 6100);
  assert.equal(metrics.cardCollectedPaise, 0);
  assert.equal(metrics.totalCollectedPaise, 29500);
  assert.equal(metrics.creditExtendedInPeriodPaise, 5000);
  assert.equal(metrics.creditOutstandingPaise, 6000); // 5000 + 1000

  // Purchases & Supplier payable
  assert.equal(metrics.purchaseTotalsPaise, 44800);
  assert.equal(metrics.supplierOutstandingPaise, 44800);

  // Main branch stock valuation: b_dolo active (8 * 3000 = 24000 cost, 44800 selling, no mrpPaise -> flagged incomplete) + b_az_exp expired (12000 cost)
  assert.equal(metrics.currentStockCostValuationPaise, 24000);
  assert.equal(metrics.currentStockSellingValuationPaise, 44800);
  assert.equal(metrics.currentStockMrpValuationPaise, 0);
  assert.equal(metrics.missingMrpBatchCount, 1);
  assert.equal(metrics.mrpValuationComplete, false);
  assert.equal(metrics.nearExpiry30CostPaise, 24000);
  assert.equal(metrics.nearExpiry30BatchCount, 1);
  assert.equal(metrics.nearExpiry60BatchCount, 1);
  assert.equal(metrics.expiredOnHandCostPaise, 12000);

  // Low stock includes Dolo (8 <= 10)
  assert.ok(metrics.lowStockMedicines.some((m) => m.productId === 'prod_dolo' && m.shortfallUnits === 2));
  // Fast moving top item is Azithral (2 units)
  assert.equal(metrics.fastMovingMedicines[0]?.productId, 'prod_azithro');
  assert.equal(metrics.fastMovingMedicines[0]?.unitsSold, 2);
});

test('Reports Engine: P&L differentiates restocked vs written-off returns and flags missing expenses instead of faking Net Profit', () => {
  const f = buildFixture();

  // Case 1: With active operating expense (5000 paise; voided 99999 ignored)
  // Net revenue excl tax: (33000 - 5600) - (3000 - 600) = 27400 - 2400 = 25000
  // Gross COGS: s1 (2*6000=12000) + s2 (3000+2500=5500) = 17500
  // ret_1 is written_off -> NOT deducted from COGS (returnedRestockedCogs = 0, nonRestockableReturnCost = 3000)
  // Gross profit = 25000 - 17500 = 7500; Net profit = 7500 - 5000 = 2500
  const pnlWithExp = buildProfitAndLossReport({
    sales: f.sales,
    returns: f.returns,
    batches: f.batches,
    operatingExpenses: f.operatingExpenses,
    startMs: f.monthBounds.startMs,
    endMs: f.monthBounds.endMs,
    isRangeValid: f.monthBounds.isValid,
    branchFilterId: 'br_main',
    defaultBranchId: 'br_main',
  });
  assert.equal(pnlWithExp.billedSalesPaise, 33000);
  assert.equal(pnlWithExp.salesReturnsTotalPaise, 5600);
  assert.equal(pnlWithExp.netSalesInclTaxPaise, 27400);
  assert.equal(pnlWithExp.netTaxCollectedPaise, 2400);
  assert.equal(pnlWithExp.netRevenueExclTaxPaise, 25000);
  assert.equal(pnlWithExp.grossCogsPaise, 17500);
  assert.equal(pnlWithExp.returnedRestockedCogsPaise, 0);
  assert.equal(pnlWithExp.nonRestockableReturnCostPaise, 3000);
  assert.equal(pnlWithExp.grossProfitPaise, 7500);
  assert.equal(pnlWithExp.totalOperatingExpensesPaise, 5000);
  assert.equal(pnlWithExp.sufficientAccountingData, true);
  assert.equal(pnlWithExp.netProfitPaise, 2500);

  // Case 2: Zero operating expenses -> netProfitPaise must be null & disclaimer warns NOT audited net profit
  const pnlNoExp = buildProfitAndLossReport({
    sales: f.sales,
    returns: f.returns,
    batches: f.batches,
    operatingExpenses: [],
    startMs: f.monthBounds.startMs,
    endMs: f.monthBounds.endMs,
    isRangeValid: f.monthBounds.isValid,
    branchFilterId: 'br_main',
    defaultBranchId: 'br_main',
  });
  assert.equal(pnlNoExp.sufficientAccountingData, false);
  assert.equal(pnlNoExp.netProfitPaise, null);
  assert.match(pnlNoExp.accountingDisclaimer, /NOT audited Net Profit/);
});

test('Reports Engine: GST Compliance & GSTR-1 Prep reconciles B2B, B2CS net of returns, Exempt, HSN, and ITC', () => {
  const f = buildFixture();
  const gst = buildGstComplianceReport({
    pharmacy: f.pharmacy,
    settings: f.settings,
    products: f.products,
    sales: f.sales,
    purchases: f.purchases,
    returns: f.returns,
    customers: f.customers,
    suppliers: f.suppliers,
    startMs: f.monthBounds.startMs,
    endMs: f.monthBounds.endMs,
    isRangeValid: f.monthBounds.isValid,
    branchFilterId: 'br_main',
    defaultBranchId: 'br_main',
  });

  // 2 completed sales in br_main (s1 B2B IGST 2400; s2 B2C CGST 300 + SGST 300 + Exempt 5000)
  assert.equal(gst.salesTotals.invoiceCount, 2);
  assert.equal(gst.salesTotals.taxablePaise, 25000);
  assert.equal(gst.salesTotals.exemptPaise, 5000);
  assert.equal(gst.salesTotals.cgstPaise, 300);
  assert.equal(gst.salesTotals.sgstPaise, 300);
  assert.equal(gst.salesTotals.igstPaise, 2400);
  assert.equal(gst.salesTotals.invoiceTotalPaise, 33000);

  // GSTR-1 B2B has s1; B2CS was 5000 taxable (s2 Dolo) minus 5000 taxable (ret_1 Dolo) = 0 net B2CS!
  assert.equal(gst.gstr1.b2b.length, 1);
  assert.equal(gst.gstr1.b2b[0].recipientGstin, '27AAACA1234A1Z5');
  assert.equal(gst.gstr1.b2cs[0]?.taxablePaise ?? 0, 0);

  // HSN summary net of ret_1: 3004 has 2 units (Azithro) net taxable 20000, IGST 2400, CGST 0, SGST 0
  const hsn3004 = gst.hsnSummary.find((h) => h.hsnCode === '3004')!;
  assert.equal(hsn3004.netQuantity, 2);
  assert.equal(hsn3004.taxableValuePaise, 20000);
  assert.equal(hsn3004.igstPaise, 2400);
  assert.equal(hsn3004.cgstPaise, 0);

  const hsnExempt = gst.hsnSummary.find((h) => h.hsnCode === '300290')!;
  assert.equal(hsnExempt.taxCategory, 'exempt');
  assert.equal(hsnExempt.exemptValuePaise, 5000);

  // Purchase Register ITC
  assert.equal(gst.purchaseTotals.invoiceCount, 1);
  assert.equal(gst.purchaseTotals.eligibleItcPaise, 4800);

  // GSTR-1 Document Summary includes cancelled invoice s5_cancelled_schh in br_main
  assert.equal(gst.gstr1.documentSummary.totalIssuedCount, 3);
  assert.equal(gst.gstr1.documentSummary.cancelledCount, 1);
  assert.equal(gst.gstr1.documentSummary.netIssuedCount, 2);
  assert.match(gst.gstr1.complianceDisclaimer, /does NOT transmit returns directly to GSTN/i);
});

test('Reports Engine: Schedule H Register masks phone numbers, flags missing prescriber, and filters cancelled bills', () => {
  const f = buildFixture();
  const activeOnly = buildScheduleHRegister({
    sales: f.sales,
    products: f.products,
    startMs: f.monthBounds.startMs,
    endMs: f.monthBounds.endMs,
    isRangeValid: f.monthBounds.isValid,
    includeCancelled: false,
    branchFilterId: 'br_main',
    defaultBranchId: 'br_main',
  });
  assert.equal(activeOnly.totalDispenseLines, 1);
  assert.equal(activeOnly.rows[0].patientPhoneMasked, 'XXXXXX2222');
  assert.equal(activeOnly.rows[0].prescriberName, 'Dr. S. Kulkarni');
  assert.equal(activeOnly.missingPrescriberCount, 0);

  const withCancelled = buildScheduleHRegister({
    sales: f.sales,
    products: f.products,
    startMs: f.monthBounds.startMs,
    endMs: f.monthBounds.endMs,
    isRangeValid: f.monthBounds.isValid,
    includeCancelled: true,
    branchFilterId: 'br_main',
    defaultBranchId: 'br_main',
  });
  assert.equal(withCancelled.totalDispenseLines, 2);
  assert.equal(withCancelled.missingPrescriberCount, 1);
});

test('Reports Engine: Cash Book tracks opening balance, chronological cash inflows/outflows, and ignores UPI/void expenses', () => {
  const f = buildFixture();
  const cb = buildCashBookReport({
    sales: f.sales,
    customerPayments: f.customerPayments,
    returns: f.returns,
    supplierPayments: f.supplierPayments,
    operatingExpenses: f.operatingExpenses,
    startMs: f.monthBounds.startMs,
    endMs: f.monthBounds.endMs,
    isRangeValid: f.monthBounds.isValid,
    branchFilterId: 'br_main',
    defaultBranchId: 'br_main',
  });

  // Opening balance from s3_june (29 June IST): 4000
  // Inflows in July br_main: s2 cash 6000 + s1 cash 17400 = 23400 (cp1 is UPI -> excluded!)
  // Outflows in July br_main: exp_1 cash 5000 + ret_1 cash refund 5600 + sp_1 cash 2000 = 12600 (exp_void excluded!)
  // Closing cash = 4000 + 23400 - 12600 = 14800
  assert.equal(cb.openingCashBalancePaise, 4000);
  assert.equal(cb.totalInflowPaise, 23400);
  assert.equal(cb.totalOutflowPaise, 12600);
  assert.equal(cb.closingCashBalancePaise, 14800);
  assert.equal(cb.entries[cb.entries.length - 1].runningBalancePaise, 14800);
});

test('Reports Engine: Payment collection, Customer Ledger, Branch Comparison, and Inventory Reconciliation reconcile cleanly', () => {
  const f = buildFixture();

  const payColl = buildPaymentCollectionReport({
    sales: f.sales,
    customerPayments: f.customerPayments,
    returns: f.returns,
    startMs: f.monthBounds.startMs,
    endMs: f.monthBounds.endMs,
    isRangeValid: f.monthBounds.isValid,
    branchFilterId: 'br_main',
    defaultBranchId: 'br_main',
  });
  assert.equal(payColl.totalPosCollectedPaise, 28000); // 23400 cash + 4600 upi
  assert.equal(payColl.totalUdharCollectedPaise, 1500); // cp1 upi
  assert.equal(payColl.totalRefundsPaidPaise, 5600); // ret_1 cash
  assert.equal(payColl.totalNetCollectedPaise, 23900);
  assert.equal(payColl.creditExtendedNotCollectedPaise, 5000);

  const custRep = buildCustomerLedgerReport({
    customers: f.customers,
    customerLedger: f.customerLedger,
    sales: f.sales,
    startMs: f.monthBounds.startMs,
    endMs: f.monthBounds.endMs,
    isRangeValid: f.monthBounds.isValid,
  });
  assert.equal(custRep.totalOutstandingPaise, 6000);
  assert.equal(custRep.summaryRows.length, 2);

  const branchRows = buildBranchComparisonReport({
    branches: f.branches,
    defaultBranchId: 'br_main',
    products: f.products,
    batches: f.batches,
    sales: f.sales,
    purchases: f.purchases,
    customers: f.customers,
    customerPayments: f.customerPayments,
    suppliers: f.suppliers,
    returns: f.returns,
    stockMovements: f.stockMovements,
    operatingExpenses: f.operatingExpenses,
    startMs: f.monthBounds.startMs,
    endMs: f.monthBounds.endMs,
    isRangeValid: f.monthBounds.isValid,
    referenceDate: f.referenceDate,
  });
  assert.equal(branchRows.length, 2);
  const westRow = branchRows.find((r) => r.branchId === 'br_west')!;
  assert.equal(westRow.billCount, 1);
  assert.equal(westRow.netSalesInclTaxPaise, 5600);
  assert.equal(westRow.activeStockCostPaise, 60000);

  const recon = buildInventoryReconciliationSummary({
    batches: f.batches,
    stockMovements: f.stockMovements,
    sales: f.sales,
    products: f.products,
    adjustments: f.adjustments,
    startMs: f.monthBounds.startMs,
    endMs: f.monthBounds.endMs,
    isRangeValid: f.monthBounds.isValid,
    branchFilterId: 'ALL',
    defaultBranchId: 'br_main',
  });
  assert.equal(recon.pass, true);
  assert.equal(recon.mismatches.length, 0);
});

test('Reports Engine: separates cost, selling, and MRP valuations and tracks independent 30d/60d counts', () => {
  const refDate = new Date('2026-12-24T10:00:00+05:30');
  const range = getKolkataDateRangeBounds('month', '', '', refDate);

  // Fixture 1: 17 towels @ Rs 60 cost / Rs 100 selling / Rs 120 MRP
  const towelsOnly = buildBusinessDashboardMetrics({
    products: [],
    batches: [
      {
        batchId: 'b_towels_17',
        pharmacyId: 'ph_1',
        branchId: 'br_1',
        productId: 'p_towel',
        batchNumber: 'TW1',
        batchKey: 'TW1',
        expiryDate: '2027-01-10T23:59:59.999Z', // 17 days -> inside 30d & 60d
        quantityOnHand: 17,
        purchasePricePaise: 6000,
        sellingPricePaise: 10000,
        mrpPaise: 12000,
        supplierName: 'Retail Dist',
        purchaseId: 'pur_1',
        status: 'active',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    sales: [],
    purchases: [],
    customers: [],
    customerPayments: [],
    suppliers: [],
    returns: [],
    stockMovements: [],
    operatingExpenses: [],
    startMs: range.startMs,
    endMs: range.endMs,
    isRangeValid: range.isValid,
    referenceDate: refDate,
  });

  assert.equal(towelsOnly.currentStockCostValuationPaise, 102000); // Rs 1,020.00
  assert.equal(towelsOnly.currentStockSellingValuationPaise, 170000); // Rs 1,700.00
  assert.equal(towelsOnly.currentStockMrpValuationPaise, 204000); // Rs 2,040.00
  assert.equal(towelsOnly.mrpValuationComplete, true);
  assert.equal(towelsOnly.nearExpiry30BatchCount, 1);
  assert.equal(towelsOnly.nearExpiry60BatchCount, 1);

  // Fixture 2: 15 towels (@60/100/120, exp 17d) + 4 soaps (@10/26.75/30, exp 45d)
  const towelsAndSoaps = buildBusinessDashboardMetrics({
    products: [],
    batches: [
      {
        batchId: 'b_towels_15',
        pharmacyId: 'ph_1',
        branchId: 'br_1',
        productId: 'p_towel',
        batchNumber: 'TW1',
        batchKey: 'TW1',
        expiryDate: '2027-01-10T23:59:59.999Z', // within 30d
        quantityOnHand: 15,
        purchasePricePaise: 6000,
        sellingPricePaise: 10000,
        mrpPaise: 12000,
        supplierName: 'Retail Dist',
        purchaseId: 'pur_1',
        status: 'active',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        batchId: 'b_soaps_4',
        pharmacyId: 'ph_1',
        branchId: 'br_1',
        productId: 'p_soap',
        batchNumber: 'SP1',
        batchKey: 'SP1',
        expiryDate: '2027-02-07T23:59:59.999Z', // 45 days -> outside 30d, inside 60d
        quantityOnHand: 4,
        purchasePricePaise: 1000,
        sellingPricePaise: 2675,
        mrpPaise: 3000,
        supplierName: 'Retail Dist',
        purchaseId: 'pur_1',
        status: 'active',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    sales: [],
    purchases: [],
    customers: [],
    customerPayments: [],
    suppliers: [],
    returns: [],
    stockMovements: [],
    operatingExpenses: [],
    startMs: range.startMs,
    endMs: range.endMs,
    isRangeValid: range.isValid,
    referenceDate: refDate,
  });

  assert.equal(towelsAndSoaps.currentStockCostValuationPaise, 94000); // Rs 940.00
  assert.equal(towelsAndSoaps.currentStockSellingValuationPaise, 160700); // Rs 1,607.00
  assert.equal(towelsAndSoaps.currentStockMrpValuationPaise, 192000); // Rs 1,920.00
  assert.equal(towelsAndSoaps.nearExpiry30BatchCount, 1);
  assert.equal(towelsAndSoaps.nearExpiry60BatchCount, 2);
});
