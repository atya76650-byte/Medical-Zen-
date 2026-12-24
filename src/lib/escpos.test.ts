import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEscPosReceiptBytes,
  ESC,
  formatEscPosTextPreview,
  GS,
  sanitizeEscPosText,
} from './escpos.ts';
import {
  buildPrintDocumentFromCustomerPayment,
  buildPrintDocumentFromPurchaseReturn,
  buildPrintDocumentFromSale,
  buildPrintDocumentFromSalesReturn,
  buildTestPrintDocument,
} from './printDocuments.ts';
import type { Customer, CustomerPayment, Pharmacy, ReturnRecord, Sale } from '../types/pharmacy.ts';

const MOCK_PHARMACY: Pharmacy = {
  pharmacyId: 'ph_1',
  name: 'Arogya Medicos & Wellness',
  addressLine: '14 MG Road, Bandra West',
  city: 'Mumbai',
  state: 'Maharashtra',
  pincode: '400050',
  phone: '9820012345',
  gstin: '27AABCU9603R1ZM',
  drugLicenceNo: 'MH-MZ-2026-102',
  invoicePrefix: 'MZ',
  nextInvoiceSeq: 43,
  financialYearStartMonth: 4,
  roundOffBill: true,
  requireScheduleHDetails: true,
  subscriptionStatus: 'active',
  trialEndsAt: '2027-01-01T00:00:00.000Z',
  retentionNote: '5 years',
  invoiceBranding: {
    tagline: 'Trusted Neighbourhood Pharmacy',
    headerNote: 'Open 8 AM to 11 PM',
    footerNote: 'Thank you for visiting',
    termsAndConditions: 'Goods sold against valid bill only',
    showGstin: true,
    showDrugLicence: true,
    defaultPrintFormat: 'thermal80',
  },
  ownerUid: 'u_1',
  createdByUid: 'u_1',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const MOCK_SALE: Sale = {
  saleId: 'sale_1',
  pharmacyId: 'ph_1',
  invoiceNumber: 'MZ/2026-27/00042',
  financialYear: '2026-27',
  customerName: 'Ramesh Sharma',
  customerPhone: '+919820099999',
  subtotalPaise: 13000,
  discountPaise: 1000,
  gstPaise: 1286,
  roundOffPaise: 0,
  totalPaise: 12000,
  paymentMode: 'split',
  paymentComponents: [
    { mode: 'cash', amountPaise: 10000 },
    { mode: 'upi', amountPaise: 2000, reference: 'UTR12345' },
  ],
  paymentStatus: 'paid',
  collectedPaise: 12000,
  creditDuePaise: 0,
  amountPaidPaise: 12000,
  changePaise: 0,
  status: 'completed',
  shareToken: 'tok_abc',
  shareRevoked: false,
  lines: [
    {
      productId: 'p_1',
      productNameSnapshot: 'Dolo 650',
      strengthSnapshot: '650mg',
      batchId: 'b_1',
      batchNumberSnapshot: 'DL650A',
      expiryDateSnapshot: '2027-08',
      quantity: 2,
      unitPricePaise: 6500,
      lineTotalPaise: 12000,
      gstPercent: 12,
      gstPaise: 1286,
      costPricePaiseSnapshot: 4800,
    },
  ],
  createdAt: '2026-06-15T10:30:00.000Z',
  updatedAt: '2026-06-15T10:30:00.000Z',
  createdByUid: 'u_1',
};

test('sanitizeEscPosText converts INR symbol and strips unsupported non-ASCII', () => {
  assert.equal(sanitizeEscPosText('Total ₹1,250.00 — Cash • Paid'), 'Total Rs.1,250.00 - Cash * Paid');
});

test('buildEscPosReceiptBytes emits ESC @ init and GS V partial cut sequence', () => {
  const doc = buildPrintDocumentFromSale(MOCK_SALE, MOCK_PHARMACY, 'https://mz.local');
  const bytes = buildEscPosReceiptBytes(doc, { columns: 48, autoCut: true });
  assert.equal(bytes[0], ESC);
  assert.equal(bytes[1], 0x40);
  const len = bytes.length;
  assert.equal(bytes[len - 4], GS);
  assert.equal(bytes[len - 3], 0x56);
  assert.equal(bytes[len - 2], 66);
  assert.equal(bytes[len - 1], 0);

  const preview = formatEscPosTextPreview(doc, 48);
  assert.match(preview, /Arogya Medicos & Wellness/);
  assert.match(preview, /27AABCU9603R1ZM/);
  assert.match(preview, /MZ\/2026-27\/00042/);
  assert.match(preview, /Dolo 650 \(650mg\)/);
  assert.match(preview, /Rs\.120\.00/);
  assert.match(preview, /UTR12345/);
});

test('Sales return credit note, purchase return debit note, payment receipt, and test slip build clean ESC/POS previews', () => {
  const salesRet: ReturnRecord = {
    returnId: 'ret_1',
    pharmacyId: 'ph_1',
    type: 'sales_return',
    creditNoteNumber: 'CN/2026-27/00001',
    referenceId: 'sale_1',
    referenceNumber: 'MZ/2026-27/00042',
    partyName: 'Ramesh Sharma',
    reason: 'Strip unopened',
    refundMode: 'cash',
    taxAdjustedPaise: 643,
    totalPaise: 6000,
    idempotencyKey: 'idem_ret_1',
    lines: [
      {
        productId: 'p_1',
        productNameSnapshot: 'Dolo 650',
        batchId: 'b_1',
        batchNumberSnapshot: 'DL650A',
        quantity: 1,
        unitPricePaise: 6000,
        taxAdjustedPaise: 643,
        lineTotalPaise: 6000,
        gstPercent: 12,
        disposition: 'restockable',
      },
    ],
    createdAt: '2026-06-16T09:00:00.000Z',
    createdByUid: 'u_1',
  };

  const cnPreview = formatEscPosTextPreview(buildPrintDocumentFromSalesReturn(salesRet, MOCK_PHARMACY), 42);
  assert.match(cnPreview, /SALES RETURN CREDIT NOTE/);
  assert.match(cnPreview, /CN\/2026-27\/00001/);
  assert.match(cnPreview, /Rs\.60\.00/);

  const purRet: ReturnRecord = {
    ...salesRet,
    returnId: 'ret_2',
    type: 'purchase_return',
    creditNoteNumber: null,
    debitNoteNumber: 'DN/2026-27/00004',
    partyName: 'MedLife Distributors',
    referenceNumber: 'INV-881',
  };
  const dnPreview = formatEscPosTextPreview(buildPrintDocumentFromPurchaseReturn(purRet, MOCK_PHARMACY), 48);
  assert.match(dnPreview, /PURCHASE RETURN DEBIT NOTE/);
  assert.match(dnPreview, /MedLife Distributors/);

  const customer: Customer = {
    customerId: 'c_1',
    pharmacyId: 'ph_1',
    name: 'Kiran Patel',
    phone: '+919811112222',
    creditBalancePaise: 25000,
    totalSpentPaise: 65000,
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-06-16T00:00:00.000Z',
    createdByUid: 'u_1',
  };
  const pay: CustomerPayment = {
    paymentId: 'cp_1',
    pharmacyId: 'ph_1',
    customerId: 'c_1',
    customerNameSnapshot: 'Kiran Patel',
    receiptNumber: 'RCPT-007',
    amountPaise: 15000,
    paymentMode: 'upi',
    referenceNo: 'UTR999',
    idempotencyKey: 'idem_cp_1',
    createdAt: '2026-06-16T11:00:00.000Z',
    createdByUid: 'u_1',
  };
  const rcptPreview = formatEscPosTextPreview(buildPrintDocumentFromCustomerPayment(pay, customer, MOCK_PHARMACY));
  assert.match(rcptPreview, /UDHAR PAYMENT RECEIPT/);
  assert.match(rcptPreview, /RCPT-007/);
  assert.match(rcptPreview, /Rs\.150\.00/);

  const testPreview = formatEscPosTextPreview(buildTestPrintDocument(MOCK_PHARMACY));
  assert.match(testPreview, /PRINTER TEST SLIP/);
  assert.match(testPreview, /Paracetamol IP 650mg Tab/);
});
