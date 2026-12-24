import { formatExpiryDisplay, formatPaise } from '../domain/rules.ts';
import type {
  Customer,
  CustomerPayment,
  Pharmacy,
  ReturnRecord,
  Sale,
  SharedInvoiceData,
  Supplier,
  SupplierPayment,
} from '../types/pharmacy.ts';

export type PrintableDocumentKind =
  | 'sale_invoice'
  | 'sales_return'
  | 'purchase_return'
  | 'customer_payment'
  | 'supplier_payment'
  | 'test_slip';

export interface PrintableLineItem {
  name: string;
  subline?: string;
  batch?: string;
  expiry?: string;
  hsn?: string;
  qtyLabel: string;
  qty: number;
  unitRatePaise: number;
  gstPercent?: number;
  gstPaise?: number;
  totalPaise: number;
}

export interface PrintablePaymentLine {
  label: string;
  amountPaise: number;
  reference?: string | null;
}

export interface PrintableDocument {
  kind: PrintableDocumentKind;
  title: string;
  docNumber: string;
  dateIso: string;
  statusLabel: string;
  isCancelled?: boolean;
  pharmacyName: string;
  tagline?: string | null;
  address: string;
  phone: string;
  gstin?: string | null;
  drugLicenceNo?: string | null;
  showGstin: boolean;
  showDrugLicence: boolean;
  headerNote?: string | null;
  footerNote?: string | null;
  termsAndConditions?: string | null;
  counterpartyLabel: string;
  counterpartyName: string;
  counterpartyPhone?: string | null;
  counterpartyGstin?: string | null;
  referenceSummary?: string | null;
  scheduleHNote?: string | null;
  lines: PrintableLineItem[];
  subtotalPaise?: number;
  discountPaise?: number;
  taxPaise?: number;
  roundOffPaise?: number;
  grandTotalPaise: number;
  grandTotalLabel: string;
  payments: PrintablePaymentLine[];
  collectedPaise?: number;
  creditDuePaise?: number;
  changePaise?: number;
  balanceAfterPaise?: number;
  notes?: string | null;
  shareUrl?: string | null;
}

function resolveBranding(pharmacy: Pharmacy | null) {
  const b = pharmacy?.invoiceBranding;
  const cleanPart = (val: string | null | undefined) => {
    const trimmed = typeof val === 'string' ? val.trim() : '';
    return trimmed && trimmed.toLowerCase() !== 'undefined' && trimmed.toLowerCase() !== 'null'
      ? trimmed
      : '';
  };
  const addressParts = [
    cleanPart(pharmacy?.addressLine),
    cleanPart(pharmacy?.city),
    cleanPart(pharmacy?.state),
  ].filter(Boolean);
  const pincode = cleanPart(pharmacy?.pincode);
  const formattedAddress =
    addressParts.length > 0
      ? `${addressParts.join(', ')}${pincode ? ` - ${pincode}` : ''}`
      : pincode || '';
  return {
    pharmacyName: pharmacy?.name || 'Medical Zen Pharmacy',
    tagline: b?.tagline || null,
    address: pharmacy ? formattedAddress : 'India',
    phone: pharmacy?.phone || '',
    gstin: pharmacy?.gstin || null,
    drugLicenceNo: pharmacy?.drugLicenceNo || null,
    showGstin: b?.showGstin !== false,
    showDrugLicence: b?.showDrugLicence !== false,
    headerNote: b?.headerNote || null,
    footerNote: b?.footerNote || null,
    termsAndConditions: b?.termsAndConditions || null,
  };
}

export function buildPrintDocumentFromSale(
  sale: Sale,
  pharmacy: Pharmacy | null,
  origin?: string
): PrintableDocument {
  const brand = resolveBranding(pharmacy);
  const creditDue =
    typeof sale.creditDuePaise === 'number'
      ? sale.creditDuePaise
      : sale.paymentMode === 'credit'
        ? Math.max(0, sale.totalPaise - Math.min(sale.totalPaise, sale.amountPaidPaise))
        : 0;
  const collected =
    typeof sale.collectedPaise === 'number'
      ? sale.collectedPaise
      : Math.max(0, sale.totalPaise - creditDue);
  const statusLabel =
    sale.status === 'cancelled'
      ? 'CANCELLED'
      : sale.paymentStatus
        ? sale.paymentStatus.toUpperCase()
        : creditDue > 0
          ? collected > 0
            ? 'PARTIAL'
            : 'CREDIT'
          : 'PAID';

  const payments: PrintablePaymentLine[] =
    sale.paymentComponents && sale.paymentComponents.length > 0
      ? sale.paymentComponents.map((c) => ({
          label: c.mode.toUpperCase(),
          amountPaise: c.amountPaise,
          reference: c.reference,
        }))
      : [
          {
            label: sale.paymentMode.toUpperCase(),
            amountPaise: collected,
          },
        ];

  return {
    kind: 'sale_invoice',
    title: 'TAX INVOICE',
    docNumber: sale.invoiceNumber,
    dateIso: sale.createdAt,
    statusLabel,
    isCancelled: sale.status === 'cancelled',
    ...brand,
    counterpartyLabel: 'Customer',
    counterpartyName: sale.customerName || 'Walk-in Customer',
    counterpartyPhone: sale.customerPhone || null,
    counterpartyGstin: sale.customerGstin || null,
    referenceSummary:
      sale.supplyType === 'inter_state'
        ? `IGST Supply (${sale.placeOfSupplyState || 'Inter-state'})`
        : null,
    scheduleHNote: sale.scheduleH
      ? `Rx: ${sale.scheduleH.prescriberName} (Reg: ${sale.scheduleH.prescriberRegNo}) · ${sale.scheduleH.prescriptionDate}`
      : null,
    lines: sale.lines.map((l) => ({
      name: l.productNameSnapshot,
      subline: l.strengthSnapshot,
      batch: l.batchNumberSnapshot,
      expiry: formatExpiryDisplay(l.expiryDateSnapshot),
      hsn: l.hsnCodeSnapshot || undefined,
      qtyLabel: String(l.quantity),
      qty: l.quantity,
      unitRatePaise: l.unitPricePaise,
      gstPercent: l.gstPercent,
      gstPaise: l.gstPaise,
      totalPaise: l.lineTotalPaise,
    })),
    subtotalPaise: sale.subtotalPaise,
    discountPaise: sale.discountPaise,
    taxPaise: sale.gstPaise,
    roundOffPaise: sale.roundOffPaise,
    grandTotalPaise: sale.totalPaise,
    grandTotalLabel: 'Total Payable',
    payments,
    collectedPaise: collected,
    creditDuePaise: creditDue,
    changePaise: sale.changePaise,
    shareUrl:
      sale.shareToken && !sale.shareRevoked && origin
        ? `${origin}/i/${sale.shareToken}`
        : null,
  };
}

export function buildPrintDocumentFromSharedInvoice(
  data: SharedInvoiceData,
  shareUrl?: string
): PrintableDocument {
  const b = data.invoiceBranding;
  const collected = data.collectedPaise ?? data.amountPaidPaise;
  const creditDue = data.creditDuePaise ?? 0;
  const isCancelled = data.status === 'cancelled';

  return {
    kind: 'sale_invoice',
    title: 'TAX INVOICE',
    docNumber: data.invoiceNumber,
    dateIso: data.date,
    statusLabel: isCancelled
      ? 'CANCELLED'
      : (data.paymentStatus || (creditDue > 0 ? (collected > 0 ? 'partial' : 'credit') : 'paid')).toUpperCase(),
    isCancelled,
    pharmacyName: data.pharmacyName,
    tagline: b?.tagline || null,
    address: data.address,
    phone: data.phone,
    gstin: data.gstin || null,
    drugLicenceNo: data.drugLicenceNo || null,
    showGstin: b?.showGstin !== false,
    showDrugLicence: b?.showDrugLicence !== false,
    headerNote: b?.headerNote || null,
    footerNote: b?.footerNote || null,
    termsAndConditions: b?.termsAndConditions || null,
    counterpartyLabel: 'Customer',
    counterpartyName: data.customerName || 'Walk-in Customer',
    counterpartyPhone: data.customerPhoneMasked || null,
    counterpartyGstin: null,
    lines: data.items.map((l) => ({
      name: l.productName,
      subline: l.strength,
      batch: l.batchNumber,
      expiry: formatExpiryDisplay(l.expiryDate),
      qtyLabel: String(l.quantity),
      qty: l.quantity,
      unitRatePaise: l.unitPricePaise,
      gstPercent: l.gstPercent,
      gstPaise: l.gstPaise,
      totalPaise: l.lineTotalPaise,
    })),
    subtotalPaise: data.subtotalPaise,
    discountPaise: data.discountPaise,
    taxPaise: data.gstPaise,
    roundOffPaise: data.roundOffPaise,
    grandTotalPaise: data.totalPaise,
    grandTotalLabel: 'Total Payable',
    payments:
      data.paymentComponents && data.paymentComponents.length > 0
        ? data.paymentComponents.map((c) => ({
            label: c.mode.toUpperCase(),
            amountPaise: c.amountPaise,
            reference: c.reference,
          }))
        : [{ label: data.paymentMode.toUpperCase(), amountPaise: collected }],
    collectedPaise: collected,
    creditDuePaise: creditDue,
    changePaise: data.changePaise,
    shareUrl: shareUrl || null,
  };
}

export function buildPrintDocumentFromSalesReturn(
  ret: ReturnRecord,
  pharmacy: Pharmacy | null
): PrintableDocument {
  const brand = resolveBranding(pharmacy);
  return {
    kind: 'sales_return',
    title: 'SALES RETURN CREDIT NOTE',
    docNumber: ret.creditNoteNumber || ret.returnId.slice(0, 12).toUpperCase(),
    dateIso: ret.createdAt,
    statusLabel: (ret.inspectionStatus || 'pending').toUpperCase(),
    ...brand,
    counterpartyLabel: 'Customer',
    counterpartyName: ret.partyName || 'Walk-in Customer',
    referenceSummary: `Orig Invoice: ${ret.referenceNumber || ret.referenceId}`,
    lines: ret.lines.map((l) => ({
      name: l.productNameSnapshot,
      subline: l.disposition ? `Disp: ${l.disposition.replace('_', ' ')}` : undefined,
      batch: l.batchNumberSnapshot,
      qtyLabel: String(l.quantity),
      qty: l.quantity,
      unitRatePaise: l.unitPricePaise,
      gstPercent: l.gstPercent,
      gstPaise: l.taxAdjustedPaise,
      totalPaise: l.lineTotalPaise,
    })),
    taxPaise: ret.taxAdjustedPaise,
    grandTotalPaise: ret.totalPaise,
    grandTotalLabel: 'Credit Note Refund Total',
    payments: ret.refundMode
      ? [
          {
            label: `REFUND (${ret.refundMode.replace('_', ' ').toUpperCase()})`,
            amountPaise: ret.totalPaise,
          },
        ]
      : [],
    notes: ret.reason,
  };
}

export function buildPrintDocumentFromPurchaseReturn(
  ret: ReturnRecord,
  pharmacy: Pharmacy | null,
  supplier?: Supplier | null
): PrintableDocument {
  const brand = resolveBranding(pharmacy);
  return {
    kind: 'purchase_return',
    title: 'PURCHASE RETURN DEBIT NOTE',
    docNumber: ret.debitNoteNumber || ret.returnId.slice(0, 12).toUpperCase(),
    dateIso: ret.createdAt,
    statusLabel: 'POSTED',
    ...brand,
    counterpartyLabel: 'Supplier',
    counterpartyName: supplier?.name || ret.partyName || 'Supplier',
    counterpartyPhone: supplier?.phone || null,
    counterpartyGstin: supplier?.gstin || null,
    referenceSummary: `Orig Purchase: ${ret.referenceNumber || ret.referenceId}`,
    lines: ret.lines.map((l) => ({
      name: l.productNameSnapshot,
      batch: l.batchNumberSnapshot,
      qtyLabel: String(l.quantity),
      qty: l.quantity,
      unitRatePaise: l.unitPricePaise,
      gstPercent: l.gstPercent,
      gstPaise: l.taxAdjustedPaise,
      totalPaise: l.lineTotalPaise,
    })),
    taxPaise: ret.taxAdjustedPaise,
    grandTotalPaise: ret.totalPaise,
    grandTotalLabel: 'Debit Note Adjustment Total',
    payments: [
      {
        label: 'PAYABLE ADJUSTMENT',
        amountPaise: ret.totalPaise,
      },
    ],
    notes: ret.reason,
  };
}

export function buildPrintDocumentFromCustomerPayment(
  payment: CustomerPayment,
  customer: Customer | null | undefined,
  pharmacy: Pharmacy | null
): PrintableDocument {
  const brand = resolveBranding(pharmacy);
  const currentDue = customer?.creditBalancePaise ?? 0;
  return {
    kind: 'customer_payment',
    title: 'UDHAR PAYMENT RECEIPT',
    docNumber: payment.receiptNumber || payment.paymentId.slice(0, 10).toUpperCase(),
    dateIso: payment.createdAt,
    statusLabel: 'RECEIVED',
    ...brand,
    counterpartyLabel: 'Customer',
    counterpartyName: customer?.name || payment.customerNameSnapshot,
    counterpartyPhone: customer?.phone || null,
    counterpartyGstin: customer?.gstin || null,
    referenceSummary: `Current Udhar Due: ${formatPaise(currentDue)}`,
    lines: [
      {
        name: 'Udhar Ledger Settlement',
        subline: `Mode: ${payment.paymentMode.toUpperCase()}${payment.referenceNo ? ` · Ref: ${payment.referenceNo}` : ''}`,
        qtyLabel: '1',
        qty: 1,
        unitRatePaise: payment.amountPaise,
        totalPaise: payment.amountPaise,
      },
    ],
    grandTotalPaise: payment.amountPaise,
    grandTotalLabel: 'Amount Received',
    payments: [
      {
        label: payment.paymentMode.toUpperCase(),
        amountPaise: payment.amountPaise,
        reference: payment.referenceNo,
      },
    ],
    collectedPaise: payment.amountPaise,
    balanceAfterPaise: currentDue,
    notes: payment.notes || null,
  };
}

export function buildPrintDocumentFromSupplierPayment(
  payment: SupplierPayment,
  supplier: Supplier | null | undefined,
  pharmacy: Pharmacy | null
): PrintableDocument {
  const brand = resolveBranding(pharmacy);
  const remainingPayable = supplier?.payableBalancePaise ?? 0;
  return {
    kind: 'supplier_payment',
    title: 'SUPPLIER PAYMENT VOUCHER',
    docNumber: payment.voucherNumber || payment.paymentId.slice(0, 10).toUpperCase(),
    dateIso: payment.paymentDate || payment.createdAt,
    statusLabel: 'PAID',
    ...brand,
    counterpartyLabel: 'Supplier',
    counterpartyName: supplier?.name || payment.supplierNameSnapshot,
    counterpartyPhone: supplier?.phone || null,
    counterpartyGstin: supplier?.gstin || null,
    referenceSummary: `Remaining Payable: ${formatPaise(remainingPayable)}`,
    lines: [
      {
        name: 'Supplier Payable Settlement',
        subline: `Mode: ${payment.paymentMode.toUpperCase()}${payment.referenceNo ? ` · Ref: ${payment.referenceNo}` : ''}`,
        qtyLabel: '1',
        qty: 1,
        unitRatePaise: payment.amountPaise,
        totalPaise: payment.amountPaise,
      },
    ],
    grandTotalPaise: payment.amountPaise,
    grandTotalLabel: 'Amount Paid to Supplier',
    payments: [
      {
        label: payment.paymentMode.toUpperCase(),
        amountPaise: payment.amountPaise,
        reference: payment.referenceNo,
      },
    ],
    balanceAfterPaise: remainingPayable,
    notes: payment.notes || null,
  };
}

export function buildTestPrintDocument(pharmacy: Pharmacy | null): PrintableDocument {
  const brand = resolveBranding(pharmacy);
  return {
    kind: 'test_slip',
    title: 'PRINTER TEST SLIP (80MM / A4)',
    docNumber: `TEST-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}`,
    dateIso: new Date().toISOString(),
    statusLabel: 'TEST',
    ...brand,
    counterpartyLabel: 'Terminal',
    counterpartyName: 'Counter Billing Desk',
    referenceSummary: 'ESC/POS Character Alignment & GST Check',
    lines: [
      {
        name: 'Paracetamol IP 650mg Tab',
        subline: 'Strip of 15',
        batch: 'TST-001',
        expiry: '12/2027',
        qtyLabel: '2',
        qty: 2,
        unitRatePaise: 3250,
        gstPercent: 12,
        gstPaise: 696,
        totalPaise: 6500,
      },
      {
        name: 'ORS Oral Hydration Sachet',
        subline: '21.8g Pack',
        batch: 'TST-002',
        expiry: '06/2027',
        qtyLabel: '1',
        qty: 1,
        unitRatePaise: 2100,
        gstPercent: 5,
        gstPaise: 100,
        totalPaise: 2100,
      },
    ],
    subtotalPaise: 8600,
    discountPaise: 0,
    taxPaise: 796,
    roundOffPaise: 0,
    grandTotalPaise: 8600,
    grandTotalLabel: 'Test Total',
    payments: [{ label: 'CASH', amountPaise: 10000 }],
    collectedPaise: 8600,
    changePaise: 1400,
    notes: 'Test slip verifies 80mm margins, batch/expiry wrap, and INR alignment.',
  };
}
