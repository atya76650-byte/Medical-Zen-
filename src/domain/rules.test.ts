import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRupeesToPaise,
  formatPaise,
  computeGst,
  allocateDiscount,
  computeRoundOff,
  roundHalfUp,
  validateGtinCheckDigit,
  normaliseBarcode,
  generateShareToken,
  getFinancialYear,
  formatInvoiceNumber,
  isValidGstin,
  isValidPincode,
  normaliseIndianPhone,
  getKolkataDateString,
  parseExpiryMonthYear,
  isBatchExpired,
  getKolkataDateRangeBounds,
  resolveCashTenderAmount,
  validateCartBatchAllocation,
  reconcileBatchStock,
  formatExpiryDisplay,
  escapeCsvCell,
  buildSafeCsv,
  canAccessRoute,
  reconcileSplitTenders,
  prorateSalesReturnLines,
  maskCustomerPhone,
  stepBarcodeWedgeBuffer,
  normaliseSupplierNameKey,
  findPotentialDuplicateSupplier,
  computeKolkataDueDate,
  computePurchaseLineTotals,
  computePurchaseSummary,
  proratePurchaseReturnLines,
  computeSupplierPayableAging,
  reconcileSupplierLedger,
} from './rules.ts';
import { buildPdfBytes } from '../lib/pdfExport.ts';

test('Domain Rule 1: parseRupeesToPaise rejects more than 2 decimal places and handles rupees correctly', () => {
  assert.equal(parseRupeesToPaise('100'), 10000);
  assert.equal(parseRupeesToPaise('100.5'), 10050);
  assert.equal(parseRupeesToPaise('100.50'), 10050);
  assert.equal(parseRupeesToPaise('1,23,456.78'), 12345678);
  assert.equal(parseRupeesToPaise(15.25), 1525);

  assert.throws(() => parseRupeesToPaise('100.555'), /maximum 2 decimal places allowed/);
  assert.throws(() => parseRupeesToPaise('abc'), /maximum 2 decimal places allowed/);
});

test('Domain Rule 1: formatPaise formats with Indian numbering grouping and symbol', () => {
  assert.equal(formatPaise(10000), '₹100.00');
  assert.equal(formatPaise(12345600), '₹1,23,456.00');
  assert.equal(formatPaise(50), '₹0.50');
  assert.equal(formatPaise(10050), '₹100.50');
  assert.equal(formatPaise(-5000), '-₹50.00');
});

test('Domain Rule 2: GST Golden Values backing out taxable amount', () => {
  const gst18 = computeGst(11800, 18);
  assert.equal(gst18.taxablePaise, 10000);
  assert.equal(gst18.gstPaise, 1800);
  assert.equal(gst18.taxablePaise + gst18.gstPaise, 11800);

  const gst12 = computeGst(11200, 12);
  assert.equal(gst12.taxablePaise, 10000);
  assert.equal(gst12.gstPaise, 1200);
  assert.equal(gst12.taxablePaise + gst12.gstPaise, 11200);

  const gst0 = computeGst(5000, 0);
  assert.equal(gst0.taxablePaise, 5000);
  assert.equal(gst0.gstPaise, 0);
});

test('Domain Rule 3: Discount allocation across lines with largest remainder sums exactly to discount', () => {
  const lines = [
    { id: '1', subtotalPaise: 333, gstPercent: 12 },
    { id: '2', subtotalPaise: 333, gstPercent: 12 },
    { id: '3', subtotalPaise: 334, gstPercent: 12 },
  ];
  const allocated = allocateDiscount(lines, 100);

  const sumAllocated = allocated.reduce((acc, l) => acc + l.discountAllocatedPaise, 0);
  assert.equal(sumAllocated, 100, 'Sum of allocated discount must equal 100 paise exactly');

  const sumDiscounted = allocated.reduce((acc, l) => acc + l.discountedTotalPaise, 0);
  assert.equal(sumDiscounted, 900);

  for (const line of allocated) {
    assert.equal(line.taxablePaise + line.gstPaise, line.discountedTotalPaise);
  }

  assert.throws(() => allocateDiscount(lines, 1500), /Discount cannot exceed subtotal/);
});

test('Domain Rule 4: Round-off bill computation', () => {
  const r1 = computeRoundOff(12540, true);
  assert.equal(r1.finalTotalPaise, 12500);
  assert.equal(r1.roundOffPaise, -40);

  const r2 = computeRoundOff(12560, true);
  assert.equal(r2.finalTotalPaise, 12600);
  assert.equal(r2.roundOffPaise, 40);

  const r3 = computeRoundOff(12550, true);
  assert.equal(r3.finalTotalPaise, 12600);
  assert.equal(r3.roundOffPaise, 50);

  const rDisabled = computeRoundOff(12540, false);
  assert.equal(rDisabled.finalTotalPaise, 12540);
  assert.equal(rDisabled.roundOffPaise, 0);
});

test('Domain Rule 4: Round half up handles 0.5 cases properly', () => {
  assert.equal(roundHalfUp(10.5), 11);
  assert.equal(roundHalfUp(10.49), 10);
  assert.equal(roundHalfUp(10.51), 11);
});

test('Domain Rule 6: Invoice number formatting and financial year (Asia/Kolkata)', () => {
  const inv = formatInvoiceNumber('MZ', '2026-27', 1);
  assert.equal(inv, 'MZ/2026-27/00001');

  const inv99 = formatInvoiceNumber('MED', '2026-27', 99);
  assert.equal(inv99, 'MED/2026-27/00099');

  const may2026 = new Date('2026-05-15T10:00:00Z');
  assert.equal(getFinancialYear(may2026), '2026-27');

  const jan2026 = new Date('2026-01-15T10:00:00Z');
  assert.equal(getFinancialYear(jan2026), '2025-26');
});

test('Domain Rule 7: Asia/Kolkata date strings and end-of-month batch expiry', () => {
  // 2026-03-31 19:00 UTC is already 2026-04-01 00:30 IST
  assert.equal(getKolkataDateString(new Date('2026-03-31T19:00:00.000Z')), '2026-04-01');
  assert.equal(getKolkataDateString(new Date('2026-03-31T18:29:59.999Z')), '2026-03-31');

  const parsed = parseExpiryMonthYear('03/2026');
  assert.equal(parsed.display, '03/2026');
  assert.equal(parsed.expiryDate.toISOString(), '2026-03-31T18:29:59.999Z');

  // At 23:59:59.999 IST on March 31 (18:29:59.999Z), batch is NOT expired
  assert.equal(isBatchExpired('03/2026', new Date('2026-03-31T18:29:59.999Z')), false);
  // At 00:00:00.000 IST on April 1 (18:30:00.000Z), batch IS expired
  assert.equal(isBatchExpired('03/2026', new Date('2026-03-31T18:30:00.000Z')), true);
});

test('Domain Rule 8: Asia/Kolkata reporting date bounds convert cleanly to UTC', () => {
  // 2026-04-02 01:00 IST = 2026-04-01 19:30 UTC
  const ref = new Date('2026-04-01T19:30:00.000Z');

  const today = getKolkataDateRangeBounds('today', undefined, undefined, ref);
  assert.equal(today.isValid, true);
  assert.equal(new Date(today.startMs).toISOString(), '2026-04-01T18:30:00.000Z');
  assert.equal(new Date(today.endMs).toISOString(), '2026-04-02T18:29:59.999Z');

  const sevenDays = getKolkataDateRangeBounds('7days', undefined, undefined, ref);
  assert.equal(new Date(sevenDays.startMs).toISOString(), '2026-03-26T18:30:00.000Z');
  assert.equal(new Date(sevenDays.endMs).toISOString(), '2026-04-02T18:29:59.999Z');

  const month = getKolkataDateRangeBounds('month', undefined, undefined, ref);
  assert.equal(new Date(month.startMs).toISOString(), '2026-03-31T18:30:00.000Z');
  assert.equal(new Date(month.endMs).toISOString(), '2026-04-02T18:29:59.999Z');

  const fytd = getKolkataDateRangeBounds('fytd', undefined, undefined, ref);
  assert.equal(new Date(fytd.startMs).toISOString(), '2026-03-31T18:30:00.000Z');

  const custom = getKolkataDateRangeBounds('custom', '2026-04-01', '2026-04-05', ref);
  assert.equal(custom.isValid, true);
  assert.equal(new Date(custom.startMs).toISOString(), '2026-03-31T18:30:00.000Z');
  assert.equal(new Date(custom.endMs).toISOString(), '2026-04-05T18:29:59.999Z');

  const inverted = getKolkataDateRangeBounds('custom', '2026-04-10', '2026-04-05', ref);
  assert.equal(inverted.isValid, false);
});

test('Domain Rule 9: Controlled POS cash tender sync vs manual override', () => {
  const auto1 = resolveCashTenderAmount({
    paymentMode: 'cash',
    finalTotalPaise: 3000,
    currentAmountPaidRupees: '',
    isManualOverride: false,
  });
  assert.deepEqual(auto1, { amountPaidRupees: '30.00', isManualOverride: false });

  // Adding another item updates cash tender when not manually overridden
  const auto2 = resolveCashTenderAmount({
    paymentMode: 'cash',
    finalTotalPaise: 6000,
    currentAmountPaidRupees: '30.00',
    isManualOverride: false,
  });
  assert.deepEqual(auto2, { amountPaidRupees: '60.00', isManualOverride: false });

  // Manual override preserves cashier's tendered amount when cart changes
  const manual = resolveCashTenderAmount({
    paymentMode: 'cash',
    finalTotalPaise: 6000,
    currentAmountPaidRupees: '100',
    isManualOverride: true,
  });
  assert.deepEqual(manual, { amountPaidRupees: '100', isManualOverride: true });

  // Switching to credit clears tender and manual override
  const credit = resolveCashTenderAmount({
    paymentMode: 'credit',
    finalTotalPaise: 6000,
    currentAmountPaidRupees: '100',
    isManualOverride: true,
  });
  assert.deepEqual(credit, { amountPaidRupees: '0', isManualOverride: false });
});

test('Domain Rule 10: POS duplicate batch and aggregate quantity validation', () => {
  const valid = validateCartBatchAllocation([
    { productId: 'p1', productName: 'Dolo', batchId: 'b1', batchNumber: 'B1', quantity: 3, quantityOnHand: 5 },
    { productId: 'p1', productName: 'Dolo', batchId: 'b2', batchNumber: 'B2', quantity: 2, quantityOnHand: 4 },
  ]);
  assert.equal(valid.valid, true);

  const duplicate = validateCartBatchAllocation([
    { productId: 'p1', productName: 'Dolo', batchId: 'b1', batchNumber: 'B1', quantity: 2, quantityOnHand: 5 },
    { productId: 'p1', productName: 'Dolo', batchId: 'b1', batchNumber: 'B1', quantity: 2, quantityOnHand: 5 },
  ]);
  assert.equal(duplicate.valid, false);
  assert.match(duplicate.error || '', /Duplicate batch/);

  const over = validateCartBatchAllocation([
    { productId: 'p1', productName: 'Dolo', batchId: 'b1', batchNumber: 'B1', quantity: 6, quantityOnHand: 5 },
  ]);
  assert.equal(over.valid, false);
  assert.match(over.error || '', /only 5 units/);
});

test('Domain Rule 11: Per-batch stock ledger reconciliation detects mismatches accurately', () => {
  const clean = reconcileBatchStock({
    batches: [
      { batchId: 'b1', batchNumber: 'B1', productId: 'p1', quantityOnHand: 45 },
      { batchId: 'b2', batchNumber: 'B2', productId: 'p2', quantityOnHand: 20 },
    ],
    stockMovements: [
      { batchId: 'b1', productId: 'p1', quantityDelta: 47 },
      { batchId: 'b1', productId: 'p1', quantityDelta: -2 },
      { batchId: 'b2', productId: 'p2', quantityDelta: 20 },
    ],
    completedSales: [{ totalPaise: 5000 }],
    reportedSalesTotalPaise: 5000,
    products: [{ productId: 'p1', name: 'Dolo 650' }, { productId: 'p2', name: 'Augmentin' }],
  });
  assert.equal(clean.pass, true);
  assert.equal(clean.mismatches.length, 0);

  const mismatched = reconcileBatchStock({
    batches: [
      { batchId: 'b1', batchNumber: 'B1', productId: 'p1', quantityOnHand: 45 },
    ],
    stockMovements: [
      { batchId: 'b1', productId: 'p1', quantityDelta: -2 },
    ],
    completedSales: [{ totalPaise: 5000 }],
    reportedSalesTotalPaise: 5000,
    products: [{ productId: 'p1', name: 'Dolo 650' }],
  });
  assert.equal(mismatched.pass, false);
  assert.equal(mismatched.stockPass, false);
  assert.equal(mismatched.mismatches[0].recordedQuantity, 45);
  assert.equal(mismatched.mismatches[0].ledgerQuantity, -2);
  assert.equal(mismatched.mismatches[0].difference, 47);
  assert.equal(mismatched.mismatches[0].productName, 'Dolo 650');
});

test('Domain Rule 12: Safe CSV quoting and spreadsheet formula neutralization', () => {
  assert.equal(escapeCsvCell('=CMD("calc")'), `"'=CMD(""calc"")"`);
  assert.equal(escapeCsvCell('+1+1'), "'+1+1");
  assert.equal(escapeCsvCell('-2+3'), "'-2+3");
  assert.equal(escapeCsvCell('@SUM(A1:A2)'), "'@SUM(A1:A2)");
  assert.equal(escapeCsvCell('  =1+1'), "'  =1+1");
  assert.equal(escapeCsvCell('Dolo, 650 "Strip"'), `"Dolo, 650 ""Strip"""`);
  assert.equal(escapeCsvCell('-1.00'), '-1.00');
  assert.equal(escapeCsvCell('-25.50'), '-25.50');
  assert.equal(escapeCsvCell('0.00'), '0.00');
  assert.equal(escapeCsvCell('-SUM(A1:A2)'), "'-SUM(A1:A2)");

  const csv = buildSafeCsv(['Customer', 'Amount'], [['=HYPERLINK("bad")', '-34.00']], true);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes(`"'=HYPERLINK(""bad"")",-34.00`));
});

test('Domain Rule 13: Strict two-role route permissions enforce owner-only pharmacy access', () => {
  assert.equal(canAccessRoute('owner', '/'), true);
  assert.equal(canAccessRoute('owner', '/pos'), true);
  assert.equal(canAccessRoute('owner', '/sales'), true);
  assert.equal(canAccessRoute('owner', '/inventory'), true);
  assert.equal(canAccessRoute('owner', '/catalogue/search'), true);
  assert.equal(canAccessRoute('owner', '/reports'), true);
  assert.equal(canAccessRoute('owner', '/schedule-h-register'), true);
  assert.equal(canAccessRoute('owner', '/settings'), true);
  assert.equal(canAccessRoute('owner', '/purchases'), true);
  assert.equal(canAccessRoute('owner', '/alerts'), true);

  for (const legacyRole of ['pharmacist', 'cashier', 'staff', null] as const) {
    assert.equal(canAccessRoute(legacyRole, '/'), false);
    assert.equal(canAccessRoute(legacyRole, '/pos'), false);
    assert.equal(canAccessRoute(legacyRole, '/sales'), false);
    assert.equal(canAccessRoute(legacyRole, '/inventory'), false);
    assert.equal(canAccessRoute(legacyRole, '/catalogue/search'), false);
    assert.equal(canAccessRoute(legacyRole, '/schedule-h-register'), false);
    assert.equal(canAccessRoute(legacyRole, '/purchases'), false);
    assert.equal(canAccessRoute(legacyRole, '/alerts'), false);
    assert.equal(canAccessRoute(legacyRole, '/reports'), false);
    assert.equal(canAccessRoute(legacyRole, '/settings'), false);
  }
  assert.equal(canAccessRoute(null, '/i/token123'), true);
});

test('Barcode and GTIN check digit validation', () => {
  assert.equal(validateGtinCheckDigit('4006381333931'), true);
  assert.equal(validateGtinCheckDigit('96385074'), true);

  assert.equal(validateGtinCheckDigit('4006381333932'), false);
  assert.equal(validateGtinCheckDigit('12345'), false);
  assert.equal(validateGtinCheckDigit('abcd12345678'), false);

  assert.equal(normaliseBarcode(' 890-1234 5678-90 '), '8901234567890');
});

test('Share token entropy and length', () => {
  const token = generateShareToken();
  assert.ok(token.length >= 32, 'Token must be at least 32 characters');

  const set = new Set();
  for (let i = 0; i < 100; i++) {
    const t = generateShareToken();
    assert.ok(!set.has(t));
    set.add(t);
  }
});

test('GSTIN and Pincode validation', () => {
  assert.equal(isValidGstin('27AABCU9603R1ZM'), true);
  assert.equal(isValidGstin(null), true);
  assert.equal(isValidGstin('INVALID_GSTIN'), false);

  assert.equal(isValidPincode('400001'), true);
  assert.equal(isValidPincode('110001'), true);
  assert.equal(isValidPincode('012345'), false);
  assert.equal(isValidPincode('40001'), false);
});

test('Phone normalisation to +91', () => {
  assert.equal(normaliseIndianPhone('9876543210'), '+919876543210');
  assert.equal(normaliseIndianPhone('+91 98765 43210'), '+919876543210');
  assert.equal(normaliseIndianPhone('09876543210'), '+919876543210');
  assert.equal(normaliseIndianPhone('123'), null);
  assert.equal(normaliseIndianPhone('0000000000'), null);
  assert.equal(normaliseIndianPhone('1111111111'), null);
});

test('formatExpiryDisplay handles standard dates and sentinel 2099 dates cleanly', () => {
  assert.equal(formatExpiryDisplay('2099-12-31T18:29:59.999Z'), '—');
  assert.equal(formatExpiryDisplay('2099-01-01'), '—');
  assert.equal(formatExpiryDisplay('12/2099'), '—');
  assert.equal(formatExpiryDisplay('2026-10-31T18:29:59.999Z'), '10/2026');
});

test('Domain Rule 14: Split-tender reconciliation handles cash+UPI, cash+credit, change, and invalid non-cash overpayment', () => {
  const cashUpi = reconcileSplitTenders(12500, [
    { mode: 'cash', amountPaise: 10000 },
    { mode: 'upi', amountPaise: 5000, reference: 'UPI-123' },
  ]);
  assert.equal(cashUpi.paymentMode, 'split');
  assert.equal(cashUpi.paymentStatus, 'paid');
  assert.equal(cashUpi.changePaise, 2500);
  assert.equal(cashUpi.collectedPaise, 12500);
  assert.equal(cashUpi.creditDuePaise, 0);
  assert.equal(cashUpi.amountPaidPaise, 15000);

  const partialCredit = reconcileSplitTenders(12500, [
    { mode: 'cash', amountPaise: 5000 },
    { mode: 'credit', amountPaise: 7500 },
  ]);
  assert.equal(partialCredit.paymentMode, 'split');
  assert.equal(partialCredit.paymentStatus, 'partial');
  assert.equal(partialCredit.collectedPaise, 5000);
  assert.equal(partialCredit.creditDuePaise, 7500);
  assert.equal(partialCredit.changePaise, 0);

  const pureCredit = reconcileSplitTenders(12500, [
    { mode: 'credit', amountPaise: 12500 },
  ]);
  assert.equal(pureCredit.paymentMode, 'credit');
  assert.equal(pureCredit.paymentStatus, 'credit');
  assert.equal(pureCredit.collectedPaise, 0);
  assert.equal(pureCredit.creditDuePaise, 12500);

  assert.throws(
    () =>
      reconcileSplitTenders(10000, [
        { mode: 'upi', amountPaise: 6000 },
        { mode: 'card', amountPaise: 5000 },
      ]),
    /Non-cash tenders/
  );

  assert.throws(
    () =>
      reconcileSplitTenders(10000, [
        { mode: 'cash', amountPaise: 5000 },
      ]),
    /less than the invoice grand total/
  );
});

test('Domain Rule 15: Sales return proration caps quantity across multiple partial returns and reconciles total', () => {
  const saleLines = [
    {
      productId: 'p1',
      productNameSnapshot: 'Dolo 650',
      batchId: 'b1',
      batchNumberSnapshot: 'B1',
      quantity: 3,
      unitPricePaise: 3500,
      lineTotalPaise: 10001, // discounted total
      gstPercent: 12,
      gstPaise: 1072,
    },
  ];

  // First partial return of 1 unit
  const first = prorateSalesReturnLines(
    saleLines,
    [{ productId: 'p1', batchId: 'b1', quantity: 1, disposition: 'restockable' }],
    []
  );
  assert.equal(first.totalPaise, 3334);
  assert.equal(first.lines[0].discountAdjustedPaise, 166);

  // Second partial return of remaining 2 units must sum exactly to 10001
  const second = prorateSalesReturnLines(
    saleLines,
    [{ productId: 'p1', batchId: 'b1', quantity: 2, disposition: 'quarantined' }],
    [{ productId: 'p1', batchId: 'b1', quantity: 1, lineTotalPaise: first.totalPaise }]
  );
  assert.equal(first.totalPaise + second.totalPaise, 10001);

  // Attempting to return 1 more unit must be rejected
  assert.throws(
    () =>
      prorateSalesReturnLines(
        saleLines,
        [{ productId: 'p1', batchId: 'b1', quantity: 1 }],
        [
          { productId: 'p1', batchId: 'b1', quantity: 1, lineTotalPaise: first.totalPaise },
          { productId: 'p1', batchId: 'b1', quantity: 2, lineTotalPaise: second.totalPaise },
        ]
      ),
    /only 0 unit\(s\) remain returnable/
  );
});

test('Domain Rules 16 & 17 & PDF Export: Phone masking, barcode wedge burst, and valid PDF 1.4 header', () => {
  assert.equal(maskCustomerPhone('+919876543210'), 'XXXXXX3210');
  assert.equal(maskCustomerPhone(null), null);

  let state = { buffer: '', lastKeyAtMs: 0 };
  const digits = '8901234567890';
  let t = 1000;
  for (const ch of digits) {
    const res = stepBarcodeWedgeBuffer(state, ch, t);
    state = res.nextState;
    assert.equal(res.scannedBarcode, null);
    t += 12;
  }
  const done = stepBarcodeWedgeBuffer(state, 'Enter', t);
  assert.equal(done.scannedBarcode, '8901234567890');

  const pdfBytes = buildPdfBytes('TAX INVOICE MZ/2026-27/00001', ['Line 1: Dolo 650', 'GRAND TOTAL: Rs. 100.00']);
  const pdfHeader = Buffer.from(pdfBytes).toString('latin1');
  assert.ok(pdfHeader.startsWith('%PDF-1.4\n'));
  assert.ok(pdfHeader.includes('%%EOF'));
});

test('Domain Rule 18: Supplier canonical name normalization, duplicate detection & Kolkata due dates', () => {
  assert.equal(normaliseSupplierNameKey('Apex Pharma Pvt. Ltd.'), 'apex pharma');
  assert.equal(normaliseSupplierNameKey('  APEX   PHARMA  Private Limited '), 'apex pharma');
  assert.equal(normaliseSupplierNameKey('MedLine & Co.'), 'medline and');

  const existing = [
    {
      supplierId: 'sup_1',
      name: 'Apex Pharma Pvt. Ltd.',
      phone: '+919820011223',
      gstin: '27AABCA1234A1Z5',
      supplierCode: 'SUP-001',
    },
  ];

  // Matches by formatted phone, GSTIN, code, or normalized spelling variant
  assert.equal(
    findPotentialDuplicateSupplier(existing, { name: 'Other Name', phone: '098200 11223' })?.reason,
    'phone'
  );
  assert.equal(
    findPotentialDuplicateSupplier(existing, { name: 'Other Name', gstin: '27aabca1234a1z5' })?.reason,
    'gstin'
  );
  assert.equal(
    findPotentialDuplicateSupplier(existing, { name: 'Other Name', supplierCode: 'sup-001' })?.reason,
    'supplierCode'
  );
  assert.equal(
    findPotentialDuplicateSupplier(existing, { name: 'Apex Pharma Limited' })?.reason,
    'name'
  );
  // Editing self is permitted
  assert.equal(
    findPotentialDuplicateSupplier(
      existing,
      { name: 'Apex Pharma Limited', phone: '9820011223', supplierCode: 'SUP-001' },
      'sup_1'
    ),
    null
  );

  assert.equal(computeKolkataDueDate('2026-07-15', 30), '2026-08-14');
  assert.equal(computeKolkataDueDate('2026-02-20', 14), '2026-03-06');
});

test('Domain Rule 19: Purchase bonus/free qty, exclusive/inclusive GST, invoice discount & ITC eligibility', () => {
  // 10 paid + 2 free = 12 physical units at Rs 100.00/paid unit exclusive of 12% GST
  const line = computePurchaseLineTotals({
    quantity: 10,
    freeQuantity: 2,
    purchasePricePaise: 10000,
    discountPaise: 4000, // 40 Rs discount -> taxable 960.00
    gstPercent: 12,
    taxMode: 'exclusive',
    supplyType: 'intra_state',
  });
  assert.equal(line.physicalUnits, 12);
  assert.equal(line.taxablePaise, 96000);
  assert.equal(line.gstPaise, 11520);
  assert.equal(line.cgstPaise, 5760);
  assert.equal(line.sgstPaise, 5760);
  assert.equal(line.igstPaise, 0);
  assert.equal(line.lineTotalPaise, 107520);
  assert.equal(line.effectiveUnitCostPaise, 8000); // 96000 / 12 = 8000 paise per physical unit

  // Invoice-level discount largest-remainder + unregistered supplier disables ITC automatically
  const unreg = computePurchaseSummary({
    lines: [
      { quantity: 10, purchasePricePaise: 1000, gstPercent: 12, taxMode: 'exclusive' },
      { quantity: 10, purchasePricePaise: 1000, gstPercent: 12, taxMode: 'exclusive' },
    ],
    invoiceDiscountPaise: 101,
    supplyType: 'inter_state',
    itcEligibility: 'eligible',
    hasSupplierGstin: false,
  });
  assert.equal(unreg.itcEligibilityEffective, 'ineligible');
  assert.equal(unreg.itcEligiblePaise, 0);
  assert.equal(unreg.igstPaise, unreg.gstPaise);
  assert.equal(unreg.taxablePaise, 19899);

  // Registered supplier with eligible vs blocked Sec 17(5)
  const regEligible = computePurchaseSummary({
    lines: [{ quantity: 10, purchasePricePaise: 1000, gstPercent: 12, taxMode: 'exclusive' }],
    supplyType: 'intra_state',
    itcEligibility: 'eligible',
    hasSupplierGstin: true,
  });
  assert.equal(regEligible.itcEligiblePaise, 1200);

  const regBlocked = computePurchaseSummary({
    lines: [{ quantity: 10, purchasePricePaise: 1000, gstPercent: 12, taxMode: 'exclusive' }],
    supplyType: 'intra_state',
    itcEligibility: 'blocked_17_5',
    hasSupplierGstin: true,
  });
  assert.equal(regBlocked.gstPaise, 1200);
  assert.equal(regBlocked.itcEligiblePaise, 0);
});

test('Domain Rule 20: Purchase return proration handles bonus units, multi-return caps, tax & ITC reversal', () => {
  const purLines = [
    {
      productId: 'p1',
      productNameSnapshot: 'Dolo 650',
      batchNumber: 'DL1',
      quantity: 10,
      freeQuantity: 2, // 12 physical units total
      purchasePricePaise: 10000,
      gstPercent: 12,
      gstPaise: 12000,
      lineTotalPaise: 112000,
    },
  ];

  // Return 4 units first
  const r1 = proratePurchaseReturnLines({
    purchaseLines: purLines,
    requestedLines: [{ productId: 'p1', batchId: 'b_dl1', batchNumber: 'DL1', quantity: 4 }],
    priorReturnLines: [],
    batchOnHandById: { b_dl1: 12 },
    itcEligibleOnPurchase: true,
  });
  assert.equal(r1.totalPaise, 37333);
  assert.equal(r1.taxAdjustedPaise, 4000);
  assert.equal(r1.itcReversalPaise, 4000);

  // Return remaining 8 units -> sum equals original 112000 & GST 12000 exactly
  const r2 = proratePurchaseReturnLines({
    purchaseLines: purLines,
    requestedLines: [{ productId: 'p1', batchId: 'b_dl1', batchNumber: 'DL1', quantity: 8 }],
    priorReturnLines: r1.lines,
    batchOnHandById: { b_dl1: 8 },
    itcEligibleOnPurchase: true,
  });
  assert.equal(r1.totalPaise + r2.totalPaise, 112000);
  assert.equal(r1.taxAdjustedPaise + r2.taxAdjustedPaise, 12000);
  assert.equal(r1.itcReversalPaise + r2.itcReversalPaise, 12000);

  // Over-return rejected
  assert.throws(
    () =>
      proratePurchaseReturnLines({
        purchaseLines: purLines,
        requestedLines: [{ productId: 'p1', batchId: 'b_dl1', batchNumber: 'DL1', quantity: 1 }],
        priorReturnLines: [...r1.lines, ...r2.lines],
        batchOnHandById: { b_dl1: 5 },
      }),
    /only 0 remain returnable/
  );
});

test('Domain Rule 21: Supplier FIFO payable aging buckets & ledger reconciliation', () => {
  const ref = new Date('2026-07-15T10:00:00.000Z'); // IST: 2026-07-15
  const aging = computeSupplierPayableAging({
    openingBalancePaise: 10000,
    supplierCreatedAt: '2026-03-01T00:00:00.000Z', // 136 days old (>90d)
    purchases: [
      // Draft ignored
      { status: 'draft', totalPaise: 99999, purchaseDate: '2026-07-10', dueDate: '2026-07-10' },
      // 45 days overdue (due 2026-05-31) -> 31-60 bucket
      {
        status: 'posted',
        totalPaise: 25000,
        purchaseDate: '2026-05-01',
        dueDate: '2026-05-31',
        createdAt: '2026-05-01T10:00:00.000Z',
      },
      // 10 days overdue (due 2026-07-05) -> 0-30 bucket
      {
        status: 'posted',
        totalPaise: 15000,
        purchaseDate: '2026-06-05',
        dueDate: '2026-07-05',
        createdAt: '2026-06-05T10:00:00.000Z',
      },
      // Not due yet (due 2026-08-01) -> Not Due bucket
      {
        status: 'posted',
        totalPaise: 30000,
        purchaseDate: '2026-07-02',
        dueDate: '2026-08-01',
        createdAt: '2026-07-02T10:00:00.000Z',
      },
    ],
    // Total debits = 10000 + 25000 + 15000 + 30000 = 80000.
    // Pay 15000 + Credit Return 5000 = 20000 FIFO -> clears 10000 opening + 10000 of May invoice (leaving 15000 in 31-60d)
    payments: [{ amountPaise: 15000 }],
    returns: [{ type: 'purchase_return', refundMode: 'credit_adjustment', totalPaise: 5000 }],
    referenceDate: ref,
  });

  assert.equal(aging.bucket90PlusPaise, 0);
  assert.equal(aging.bucket61To90Paise, 0);
  assert.equal(aging.bucket31To60Paise, 15000);
  assert.equal(aging.bucket0To30Paise, 15000);
  assert.equal(aging.notDuePaise, 30000);
  assert.equal(aging.overdueTotalPaise, 30000);
  assert.equal(aging.totalOutstandingPaise, 60000);

  const reconPass = reconcileSupplierLedger(60000, [
    { amountDeltaPaise: 10000, balanceAfterPaise: 10000, createdAt: '2026-03-01T00:00:00Z' },
    { amountDeltaPaise: 70000, balanceAfterPaise: 80000, createdAt: '2026-05-01T00:00:00Z' },
    { amountDeltaPaise: -20000, balanceAfterPaise: 60000, createdAt: '2026-06-01T00:00:00Z' },
  ]);
  assert.equal(reconPass.pass, true);
  assert.equal(reconPass.discrepancyPaise, 0);

  const reconFail = reconcileSupplierLedger(55000, [
    { amountDeltaPaise: 60000, balanceAfterPaise: 60000, createdAt: '2026-05-01T00:00:00Z' },
  ]);
  assert.equal(reconFail.pass, false);
  assert.equal(reconFail.discrepancyPaise, -5000);
});

