import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { usePharmacy } from '../services/store.tsx';
import { Purchase, ReturnRecord, Supplier } from '../types/pharmacy.ts';
import {
  computeSupplierPayableAging,
  formatPaise,
  getDefaultFutureExpiryInput,
} from '../domain/rules.ts';
import { doesRecordMatchBranch } from '../domain/inventoryErp.ts';
import {
  buildDebitNotePdfContent,
  buildSupplierPaymentReceiptPdfContent,
  downloadPdfFile,
} from '../lib/pdfExport.ts';
import { useI18n } from '../i18n/index.tsx';
import { PrintPreviewModal } from '../components/printing/PrintPreviewModal.tsx';
import {
  buildPrintDocumentFromPurchaseReturn,
  buildPrintDocumentFromSupplierPayment,
  PrintableDocument,
} from '../lib/printDocuments.ts';
import { ScannerModal } from '../components/scanner/ScannerModal.tsx';
import {
  MedicineReviewModal,
  MedicineReviewRequest,
} from '../components/scanner/MedicineReviewModal.tsx';
import { DraftLineForm, PurchaseOrderModal } from '../components/purchases/PurchaseOrderModal.tsx';
import { SupplierMasterModal } from '../components/purchases/SupplierMasterModal.tsx';
import { SupplierDetailPanel } from '../components/purchases/SupplierDetailPanel.tsx';
import { SupplierPaymentModal } from '../components/purchases/SupplierPaymentModal.tsx';
import { PurchaseReturnModal } from '../components/purchases/PurchaseReturnModal.tsx';
import { PurchaseDetailModal } from '../components/purchases/PurchaseDetailModal.tsx';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  FileCheck,
  FileEdit,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Truck,
  Wallet,
} from 'lucide-react';

type PurchaseTab = 'posted' | 'draft' | 'suppliers' | 'returns';

export const PurchasesPage: React.FC = () => {
  const {
    currentPharmacy,
    pharmacySettings,
    branches,
    selectedBranchId,
    purchases,
    products,
    batches,
    suppliers,
    supplierPayments,
    supplierLedger,
    returns,
    currentRole,
    dataLoading,
    postPurchase,
    savePurchaseDraft,
    upsertSupplier,
    recordSupplierPayment,
    createReturn,
    isOnline,
  } = usePharmacy();

  const defaultBranchId = pharmacySettings?.defaultBranchId ?? null;
  const activeBranch = useMemo(
    () => branches.find((b) => b.branchId === selectedBranchId) || null,
    [branches, selectedBranchId]
  );

  const [searchParams, setSearchParams] = useSearchParams();
  const initialPurchaseTab = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState<PurchaseTab>(
    initialPurchaseTab === 'draft' ||
      initialPurchaseTab === 'posted' ||
      initialPurchaseTab === 'suppliers'
      ? initialPurchaseTab
      : 'posted'
  );
  const [searchTerm, setSearchTerm] = useState('');
  const [supplierStatusFilter, setSupplierStatusFilter] = useState<'all' | 'active' | 'archived'>(
    'active'
  );

  // Page notices
  const [pageError, setPageError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<{
    message: string;
    pdfAction?: { label: string; onClick: () => void };
  } | null>(null);

  // PO / GRN modal state
  const [isPurchaseModalOpen, setIsPurchaseModalOpen] = useState(false);
  const [purchaseModalMode, setPurchaseModalMode] = useState<'draft' | 'grn'>('grn');
  const [editingPurchase, setEditingPurchase] = useState<Purchase | null>(null);
  const [prefillLine, setPrefillLine] = useState<DraftLineForm | null>(null);
  const [detailPurchase, setDetailPurchase] = useState<Purchase | null>(null);

  // Scanner & review modal state
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [reviewRequest, setReviewRequest] = useState<MedicineReviewRequest | null>(null);

  // Supplier master, detail & payment state
  const [isSupplierModalOpen, setIsSupplierModalOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [newlyCreatedSupplierId, setNewlyCreatedSupplierId] = useState<string | null>(null);
  const [selectedSupplierId, setSelectedSupplierId] = useState<string | null>(null);
  const [paySupplierTarget, setPaySupplierTarget] = useState<Supplier | null>(null);

  // Purchase Return / Debit Note modal state
  const [returnTargetPurchase, setReturnTargetPurchase] = useState<Purchase | null>(null);
  const { t } = useI18n();
  const [previewPrintDoc, setPreviewPrintDoc] = useState<{
    doc: PrintableDocument;
    onExportPdf?: () => void;
  } | null>(null);

  const canManage = currentRole === 'owner';

  useEffect(() => {
    const tabParam = searchParams.get('tab');
    if (tabParam === 'draft' || tabParam === 'posted' || tabParam === 'suppliers' || tabParam === 'returns') {
      setActiveTab(tabParam);
    }
  }, [searchParams]);

  // Deep-link ?productId= handler from Medicine Catalogue & Alerts
  useEffect(() => {
    const requestedProductId = searchParams.get('productId');
    if (!requestedProductId || currentRole !== 'owner' || dataLoading) return;

    const clearParam = () => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('productId');
          return next;
        },
        { replace: true }
      );
    };

    const prod = products.find((p) => p.productId === requestedProductId);
    if (!prod) {
      setPageError('Selected medicine was not found in your pharmacy catalogue.');
      clearParam();
      return;
    }
    if (prod.status !== 'active') {
      setPageError(`${prod.name} is archived and cannot be inwarded into stock.`);
      clearParam();
      return;
    }

    setPageError(null);
    setEditingPurchase(null);
    setPurchaseModalMode('grn');
    setPrefillLine({
      productId: prod.productId,
      batchNumber: '',
      mfgDate: '',
      expiryInput: getDefaultFutureExpiryInput(24),
      quantity: 10,
      freeQuantity: 0,
      purchasePriceRupees: ((prod.mrpPaise * 0.75) / 100).toFixed(2),
      sellingPriceRupees: (prod.mrpPaise / 100).toFixed(2),
      discountRupees: '0.00',
      gstPercent: ([0, 5, 12, 18].includes(prod.gstPercent) ? prod.gstPercent : 12) as
        | 0
        | 5
        | 12
        | 18,
    });
    setIsPurchaseModalOpen(true);
    clearParam();
  }, [searchParams, products, currentRole, dataLoading, setSearchParams]);

  const branchScopedPurchases = useMemo(
    () =>
      purchases.filter((p) =>
        doesRecordMatchBranch(p.branchId, selectedBranchId, defaultBranchId)
      ),
    [purchases, selectedBranchId, defaultBranchId]
  );

  const postedPurchases = useMemo(
    () =>
      branchScopedPurchases
        .filter((p) => p.status === 'posted')
        .filter((p) => {
          if (!searchTerm.trim()) return true;
          const q = searchTerm.trim().toLowerCase();
          return (
            p.supplierName.toLowerCase().includes(q) ||
            (p.supplierInvoiceNo || '').toLowerCase().includes(q) ||
            (p.grnNumber || '').toLowerCase().includes(q) ||
            (p.poNumber || '').toLowerCase().includes(q)
          );
        }),
    [branchScopedPurchases, searchTerm]
  );

  const draftPurchases = useMemo(
    () =>
      branchScopedPurchases
        .filter((p) => p.status === 'draft')
        .filter((p) => {
          if (!searchTerm.trim()) return true;
          const q = searchTerm.trim().toLowerCase();
          return (
            p.supplierName.toLowerCase().includes(q) ||
            (p.poNumber || '').toLowerCase().includes(q) ||
            (p.supplierInvoiceNo || '').toLowerCase().includes(q)
          );
        }),
    [branchScopedPurchases, searchTerm]
  );

  const filteredSuppliers = useMemo(
    () =>
      suppliers
        .filter((s) => supplierStatusFilter === 'all' || s.status === supplierStatusFilter)
        .filter((s) => {
          if (!searchTerm.trim()) return true;
          const q = searchTerm.trim().toLowerCase();
          return (
            s.name.toLowerCase().includes(q) ||
            (s.supplierCode || '').toLowerCase().includes(q) ||
            (s.gstin || '').toLowerCase().includes(q) ||
            (s.phone || '').toLowerCase().includes(q) ||
            (s.contactPerson || '').toLowerCase().includes(q)
          );
        }),
    [suppliers, supplierStatusFilter, searchTerm]
  );

  const branchScopedPurchaseReturns = useMemo(
    () =>
      returns.filter(
        (r) =>
          r.type === 'purchase_return' &&
          doesRecordMatchBranch(r.branchId, selectedBranchId, defaultBranchId)
      ),
    [returns, selectedBranchId, defaultBranchId]
  );

  const purchaseReturns = useMemo(
    () =>
      branchScopedPurchaseReturns.filter((r) => {
        if (!searchTerm.trim()) return true;
        const q = searchTerm.trim().toLowerCase();
        return (
          (r.debitNoteNumber || '').toLowerCase().includes(q) ||
          (r.referenceNumber || r.referenceId).toLowerCase().includes(q) ||
          (r.partyName || '').toLowerCase().includes(q) ||
          r.reason.toLowerCase().includes(q)
        );
      }),
    [branchScopedPurchaseReturns, searchTerm]
  );

  const selectedSupplier = useMemo(
    () => suppliers.find((s) => s.supplierId === selectedSupplierId) || null,
    [suppliers, selectedSupplierId]
  );

  const payablesOverview = useMemo(() => {
    let totalPayablePaise = 0;
    let totalOverduePaise = 0;
    let activeCount = 0;
    for (const s of suppliers) {
      if (s.status === 'active') activeCount += 1;
      totalPayablePaise += s.payableBalancePaise || 0;
      const supPurchases = purchases.filter((p) => p.supplierId === s.supplierId);
      const supPayments = supplierPayments.filter((p) => p.supplierId === s.supplierId);
      const supReturns = returns.filter(
        (r) => r.type === 'purchase_return' && r.supplierId === s.supplierId
      );
      const aging = computeSupplierPayableAging({
        openingBalancePaise: s.openingBalancePaise ?? 0,
        supplierCreatedAt: s.createdAt,
        purchases: supPurchases,
        payments: supPayments,
        returns: supReturns,
      });
      totalOverduePaise += aging.overdueTotalPaise;
    }
    return { activeCount, totalPayablePaise, totalOverduePaise };
  }, [suppliers, purchases, supplierPayments, returns]);

  const handleDownloadDebitNotePdf = (ret: ReturnRecord) => {
    const sup = ret.supplierId
      ? suppliers.find((s) => s.supplierId === ret.supplierId) || null
      : null;
    const { title, lines } = buildDebitNotePdfContent(ret, currentPharmacy, sup);
    downloadPdfFile(
      `debit-note-${(ret.debitNoteNumber || ret.returnId).replace(/\//g, '-')}.pdf`,
      title,
      lines
    );
  };

  if (!canManage) {
    return (
      <div className="max-w-lg mx-auto px-4 py-16 text-center">
        <div className="bg-white border border-red-200 rounded-2xl p-6 space-y-2">
          <h1 className="text-lg font-bold text-slate-900">Access Restricted</h1>
          <p className="text-xs text-slate-600">
            Supplier directory, purchase orders, and inward stock workflows are limited to the verified Pharmacy Owner.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 sm:py-6 pb-6 md:pb-8 space-y-5">
      <ScannerModal
        open={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onScan={(barcode) => {
          setIsScannerOpen(false);
          setReviewRequest({ rawBarcode: barcode });
        }}
        onCaptureStripPhoto={(imageBase64, pendingBarcode) => {
          setIsScannerOpen(false);
          setReviewRequest({
            rawBarcode: pendingBarcode,
            imageBase64,
            mimeType: 'image/jpeg',
          });
        }}
        onSelectMedicine={(selectedRecord, pendingBarcode) => {
          setIsScannerOpen(false);
          setReviewRequest({
            rawBarcode: pendingBarcode,
            selectedRecord,
          });
        }}
      />

      <MedicineReviewModal
        open={Boolean(reviewRequest)}
        request={reviewRequest}
        onClose={() => setReviewRequest(null)}
        onSelectForPurchase={(selection) => {
          const prod = products.find((p) => p.productId === selection.productId);
          const mrpNum =
            selection.mrpRupees !== undefined
              ? parseFloat(selection.mrpRupees)
              : prod
                ? prod.mrpPaise / 100
                : 0;
          setPrefillLine({
            productId: selection.productId,
            batchNumber: selection.batchNumber || '',
            mfgDate: selection.mfgDate || '',
            expiryInput: selection.expiryDate || getDefaultFutureExpiryInput(24),
            quantity: 10,
            freeQuantity: 0,
            purchasePriceRupees: mrpNum > 0 ? (mrpNum * 0.75).toFixed(2) : '0.00',
            sellingPriceRupees: mrpNum > 0 ? mrpNum.toFixed(2) : '0.00',
            discountRupees: '0.00',
            gstPercent: ([0, 5, 12, 18].includes(Number(prod?.gstPercent))
              ? Number(prod?.gstPercent)
              : 12) as 0 | 5 | 12 | 18,
          });
          setIsPurchaseModalOpen(true);
        }}
      />

      <PurchaseOrderModal
        open={isPurchaseModalOpen}
        editingPurchase={editingPurchase}
        initialMode={purchaseModalMode}
        prefillLine={prefillLine}
        suppliers={suppliers}
        products={products}
        existingPurchases={branchScopedPurchases}
        activeBranchLabel={activeBranch ? `${activeBranch.code} — ${activeBranch.name}` : null}
        isOnline={isOnline}
        newlyCreatedSupplierId={newlyCreatedSupplierId}
        onConsumeNewlyCreatedSupplier={() => setNewlyCreatedSupplierId(null)}
        onClose={() => {
          setIsPurchaseModalOpen(false);
          setEditingPurchase(null);
        }}
        onClearPrefill={() => setPrefillLine(null)}
        onOpenScanner={() => setIsScannerOpen(true)}
        onOpenNewSupplier={() => {
          setEditingSupplier(null);
          setIsSupplierModalOpen(true);
        }}
        onSaveDraft={async (payload) => {
          const savedId = await savePurchaseDraft(payload);
          setIsPurchaseModalOpen(false);
          setEditingPurchase(null);
          setActiveTab('draft');
          setSuccessNotice({
            message: 'Draft Purchase Order saved. Stock and supplier payable remain unchanged until GRN posting.',
          });
          return savedId;
        }}
        onPostGrn={async (payload, options) => {
          const res = await postPurchase(payload, options);
          setIsPurchaseModalOpen(false);
          setEditingPurchase(null);
          setActiveTab('posted');
          setSuccessNotice({
            message: `GRN ${res.grnNumber || res.purchaseId} posted. Stock inwarded and supplier payable updated.`,
          });
          return res;
        }}
      />

      <PurchaseDetailModal
        purchase={detailPurchase}
        supplier={
          detailPurchase?.supplierId
            ? suppliers.find((s) => s.supplierId === detailPurchase.supplierId) || null
            : null
        }
        canManage={canManage}
        onClose={() => setDetailPurchase(null)}
        onEditDraft={(pur) => {
          setEditingPurchase(pur);
          setPurchaseModalMode('draft');
          setIsPurchaseModalOpen(true);
        }}
        onConvertDraftToGrn={(pur) => {
          setEditingPurchase(pur);
          setPurchaseModalMode('grn');
          setIsPurchaseModalOpen(true);
        }}
        onCreateReturn={(pur) => setReturnTargetPurchase(pur)}
      />

      <SupplierMasterModal
        open={isSupplierModalOpen}
        editingSupplier={editingSupplier}
        existingSuppliers={suppliers}
        onClose={() => {
          setIsSupplierModalOpen(false);
          setEditingSupplier(null);
        }}
        onSave={async (payload) => {
          const id = await upsertSupplier(payload);
          if (isPurchaseModalOpen && !payload.supplierId) {
            setNewlyCreatedSupplierId(id);
          }
          setSuccessNotice({
            message: payload.supplierId
              ? `Supplier "${payload.name}" updated.`
              : `Supplier "${payload.name}" added to directory.`,
          });
        }}
      />

      <SupplierPaymentModal
        supplier={paySupplierTarget}
        postedPurchases={
          paySupplierTarget
            ? purchases.filter(
                (p) => p.status === 'posted' && p.supplierId === paySupplierTarget.supplierId
              )
            : []
        }
        onClose={() => setPaySupplierTarget(null)}
        onSubmit={async (payload) => {
          const target = paySupplierTarget!;
          const res = await recordSupplierPayment(payload);
          setSuccessNotice({
            message: `Payment ${res.voucherNumber || ''} (${formatPaise(
              payload.amountPaise
            )}) recorded for ${target.name}. Remaining payable: ${formatPaise(
              res.newPayableBalancePaise
            )}.`,
            pdfAction: {
              label: 'Download Voucher PDF',
              onClick: () => {
                const { title, lines } = buildSupplierPaymentReceiptPdfContent(
                  {
                    paymentId: res.paymentId,
                    pharmacyId: currentPharmacy?.pharmacyId || '',
                    supplierId: target.supplierId,
                    supplierNameSnapshot: target.name,
                    voucherNumber: res.voucherNumber,
                    paymentDate: payload.paymentDate,
                    amountPaise: payload.amountPaise,
                    paymentMode: payload.paymentMode,
                    referenceNo: payload.referenceNo ?? null,
                    notes: payload.notes ?? null,
                    idempotencyKey: '',
                    createdAt: new Date().toISOString(),
                    createdByUid: '',
                  },
                  { ...target, payableBalancePaise: res.newPayableBalancePaise },
                  currentPharmacy
                );
                downloadPdfFile(
                  `voucher-${(res.voucherNumber || res.paymentId).replace(/\//g, '-')}.pdf`,
                  title,
                  lines
                );
              },
            },
          });
        }}
      />

      <PurchaseReturnModal
        purchase={returnTargetPurchase}
        supplier={
          returnTargetPurchase?.supplierId
            ? suppliers.find((s) => s.supplierId === returnTargetPurchase.supplierId) || null
            : null
        }
        batches={batches}
        returns={returns}
        onClose={() => setReturnTargetPurchase(null)}
        onSubmit={async (payload) => {
          const res = await createReturn(payload);
          setActiveTab('returns');
          setSuccessNotice({
            message: `Debit Note ${res.debitNoteNumber || res.returnId} issued (${formatPaise(
              res.totalPaise
            )}). Stock and supplier ledger updated.`,
          });
        }}
      />

      {/* Alerts */}
      {pageError && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-2xl text-red-700 text-xs font-semibold flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <span>{pageError}</span>
          </div>
          <button type="button" onClick={() => setPageError(null)} className="hover:underline shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {successNotice && (
        <div className="p-4 bg-teal-50 border border-teal-200 rounded-2xl text-teal-900 text-xs font-semibold flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5 text-teal-700 shrink-0" />
            <span>{successNotice.message}</span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {successNotice.pdfAction && (
              <button
                type="button"
                onClick={successNotice.pdfAction.onClick}
                className="px-3 py-1.5 bg-white border border-teal-300 rounded-lg text-teal-800 hover:bg-teal-100 inline-flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{successNotice.pdfAction.label}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setSuccessNotice(null)}
              className="text-teal-800 hover:underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">{t('purchases.title')}</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {activeBranch ? `Branch: ${activeBranch.code} (${activeBranch.name}) · ` : ''}
            {t('purchases.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setEditingPurchase(null);
              setPurchaseModalMode('draft');
              setIsPurchaseModalOpen(true);
            }}
            className="px-3.5 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 min-h-[44px]"
          >
            <FileEdit className="w-4 h-4" />
            <span>New Draft PO</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingPurchase(null);
              setPurchaseModalMode('grn');
              setIsPurchaseModalOpen(true);
            }}
            className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 min-h-[44px]"
          >
            <Plus className="w-4 h-4" />
            <span>New Purchase / GRN</span>
          </button>
        </div>
      </div>

      {/* Navigation Tabs & Search Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl w-full lg:w-fit overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => setActiveTab('posted')}
            className={`flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 transition min-h-[40px] ${
              activeTab === 'posted' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileCheck className="w-3.5 h-3.5" />
            <span>Posted GRNs ({branchScopedPurchases.filter((p) => p.status === 'posted').length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('draft')}
            className={`flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 transition min-h-[40px] ${
              activeTab === 'draft' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileEdit className="w-3.5 h-3.5" />
            <span>Draft POs ({branchScopedPurchases.filter((p) => p.status === 'draft').length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('suppliers')}
            className={`flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 transition min-h-[40px] ${
              activeTab === 'suppliers' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>Suppliers &amp; Ledger ({suppliers.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('returns')}
            className={`flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 transition min-h-[40px] ${
              activeTab === 'returns' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Returns &amp; Debit Notes ({branchScopedPurchaseReturns.length})</span>
          </button>
        </div>

        <div className="relative w-full lg:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <label htmlFor="purchases-search" className="sr-only">
            Search purchases, suppliers, or debit notes
          </label>
          <input
            id="purchases-search"
            type="search"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search supplier, PO, GRN, invoice..."
            className="w-full pl-9 pr-3 py-2 bg-white border border-slate-300 rounded-xl text-xs"
          />
        </div>
      </div>

      {/* TAB 1: POSTED GRNs */}
      {activeTab === 'posted' && (
        <>
          <div className="md:hidden space-y-3">
            {postedPurchases.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-400">
                <Truck className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                <p className="font-medium">No posted GRNs found</p>
              </div>
            ) : (
              postedPurchases.map((pur) => {
                const paidUnits = pur.lines.reduce((s, l) => s + l.quantity, 0);
                return (
                  <div
                    key={pur.purchaseId}
                    className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2.5 text-xs shadow-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-sm text-teal-800">
                          {pur.grnNumber || pur.supplierInvoiceNo}
                        </div>
                        <div className="font-semibold text-slate-900 truncate">{pur.supplierName}</div>
                        <div className="text-[11px] text-slate-500">
                          {pur.purchaseDate} · {pur.lines.length} line(s) · {paidUnits} units
                        </div>
                      </div>
                      <div className="text-right tabular-nums shrink-0">
                        <div className="font-bold text-sm text-slate-900">{formatPaise(pur.totalPaise)}</div>
                        <div className="text-[11px] text-emerald-700">
                          ITC {formatPaise(pur.itcEligiblePaise ?? 0)}
                        </div>
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setDetailPurchase(pur)}
                        className="flex-1 min-h-[44px] px-3 py-2 border border-slate-200 text-slate-700 rounded-xl font-semibold inline-flex items-center justify-center gap-1"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>View</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setReturnTargetPurchase(pur)}
                        className="flex-1 min-h-[44px] px-3 py-2 border border-amber-300 bg-amber-50 text-amber-800 rounded-xl font-semibold inline-flex items-center justify-center gap-1"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Return / DN</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="hidden md:block bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto text-xs">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                  <th className="py-3 px-4">Invoice / Due Date</th>
                  <th className="py-3 px-4">GRN / PO #</th>
                  <th className="py-3 px-4">Supplier &amp; Invoice #</th>
                  <th className="py-3 px-4">Lines &amp; Qty</th>
                  <th className="py-3 px-4 text-right">GST / ITC</th>
                  <th className="py-3 px-4 text-right">Total Payable</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {postedPurchases.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-400">
                      <Truck className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                      <p className="font-medium">No posted GRNs found</p>
                    </td>
                  </tr>
                ) : (
                  postedPurchases.map((pur) => {
                    const paidUnits = pur.lines.reduce((s, l) => s + l.quantity, 0);
                    const freeUnits = pur.lines.reduce((s, l) => s + (l.freeQuantity ?? 0), 0);
                    return (
                      <tr key={pur.purchaseId} className="hover:bg-slate-50/70">
                        <td className="py-3.5 px-4 font-mono text-slate-700 whitespace-nowrap">
                          <div>{pur.purchaseDate}</div>
                          {pur.dueDate && (
                            <div className="text-[11px] text-slate-500">Due {pur.dueDate}</div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 font-mono">
                          <div className="font-semibold text-teal-800">{pur.grnNumber || '—'}</div>
                          {pur.poNumber && (
                            <div className="text-[11px] text-slate-500">{pur.poNumber}</div>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-slate-900">{pur.supplierName}</div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            Inv: {pur.supplierInvoiceNo}
                            {pur.supplierGstin ? ` · ${pur.supplierGstin}` : ''}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-slate-700 tabular-nums">
                          <div>{pur.lines.length} item(s)</div>
                          <div className="text-[11px] text-slate-500">
                            {paidUnits} paid{freeUnits > 0 ? ` + ${freeUnits} free` : ''}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-right tabular-nums">
                          <div className="text-slate-800">{formatPaise(pur.gstPaise ?? 0)}</div>
                          <div className="text-[11px] text-emerald-700">
                            ITC {formatPaise(pur.itcEligiblePaise ?? 0)}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-right font-bold text-slate-900 tabular-nums">
                          {formatPaise(pur.totalPaise)}
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setDetailPurchase(pur)}
                              className="px-2.5 py-1.5 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg font-semibold inline-flex items-center gap-1"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>View</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setReturnTargetPurchase(pur)}
                              className="px-2.5 py-1.5 border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded-lg font-semibold inline-flex items-center gap-1"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>Return / DN</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
        </>
      )}

      {/* TAB 2: DRAFT POs */}
      {activeTab === 'draft' && (
        <>
          <div className="md:hidden space-y-3">
            {draftPurchases.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-400">
                <FileEdit className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                <p className="font-medium">No draft purchase orders</p>
              </div>
            ) : (
              draftPurchases.map((pur) => (
                <div
                  key={pur.purchaseId}
                  className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2.5 text-xs shadow-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-mono font-bold text-sm text-amber-800">
                        {pur.poNumber || 'Draft PO'}
                      </div>
                      <div className="font-semibold text-slate-900 truncate">{pur.supplierName}</div>
                      <div className="text-[11px] text-slate-500">
                        {pur.purchaseDate} · {pur.lines.length} line(s)
                      </div>
                    </div>
                    <div className="font-bold text-sm text-slate-900 tabular-nums shrink-0">
                      {formatPaise(pur.totalPaise)}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setDetailPurchase(pur)}
                      className="min-h-[44px] px-3 py-2 border border-slate-200 text-slate-700 rounded-xl font-semibold"
                    >
                      View
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingPurchase(pur);
                        setPurchaseModalMode('draft');
                        setIsPurchaseModalOpen(true);
                      }}
                      className="flex-1 min-h-[44px] px-3 py-2 border border-slate-300 text-slate-800 rounded-xl font-semibold inline-flex items-center justify-center gap-1"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Edit PO</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingPurchase(pur);
                        setPurchaseModalMode('grn');
                        setIsPurchaseModalOpen(true);
                      }}
                      className="flex-1 min-h-[44px] px-3 py-2 bg-teal-700 text-white rounded-xl font-semibold"
                    >
                      Convert to GRN
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="hidden md:block bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto text-xs">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                  <th className="py-3 px-4">PO Date</th>
                  <th className="py-3 px-4">PO Number</th>
                  <th className="py-3 px-4">Supplier</th>
                  <th className="py-3 px-4">Ordered Lines</th>
                  <th className="py-3 px-4 text-right">Estimated Total</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {draftPurchases.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-slate-400">
                      <FileEdit className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                      <p className="font-medium">No draft purchase orders</p>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPurchase(null);
                          setPurchaseModalMode('draft');
                          setIsPurchaseModalOpen(true);
                        }}
                        className="mt-3 px-4 py-2 bg-teal-700 text-white rounded-xl font-semibold"
                      >
                        Create Draft PO
                      </button>
                    </td>
                  </tr>
                ) : (
                  draftPurchases.map((pur) => (
                    <tr key={pur.purchaseId} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-4 font-mono text-slate-700 whitespace-nowrap">
                        <div>{pur.purchaseDate}</div>
                        {pur.dueDate && (
                          <div className="text-[11px] text-slate-500">Est. Due {pur.dueDate}</div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 font-mono font-semibold text-amber-800">
                        {pur.poNumber || 'Draft PO'}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-slate-900">{pur.supplierName}</div>
                        {pur.notes && <div className="text-[11px] text-slate-500">{pur.notes}</div>}
                      </td>
                      <td className="py-3.5 px-4 text-slate-700">
                        {pur.lines.map((l) => `${l.productNameSnapshot} ×${l.quantity}`).join(', ')}
                      </td>
                      <td className="py-3.5 px-4 text-right font-bold text-slate-900 tabular-nums">
                        {formatPaise(pur.totalPaise)}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDetailPurchase(pur)}
                            className="px-2.5 py-1.5 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg font-semibold"
                          >
                            View
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPurchase(pur);
                              setPurchaseModalMode('draft');
                              setIsPurchaseModalOpen(true);
                            }}
                            className="px-2.5 py-1.5 border border-slate-300 hover:bg-slate-50 text-slate-800 rounded-lg font-semibold inline-flex items-center gap-1"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Edit PO</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPurchase(pur);
                              setPurchaseModalMode('grn');
                              setIsPurchaseModalOpen(true);
                            }}
                            className="px-3 py-1.5 bg-teal-700 hover:bg-teal-800 text-white rounded-lg font-semibold whitespace-nowrap shrink-0"
                          >
                            Convert to GRN
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        </>
      )}

      {/* TAB 3: SUPPLIERS & LEDGER */}
      {activeTab === 'suppliers' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-4 bg-white rounded-2xl border border-slate-200">
              <div className="text-slate-500 font-semibold">Active Suppliers</div>
              <div className="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                {payablesOverview.activeCount}
              </div>
            </div>
            <div className="p-4 bg-white rounded-2xl border border-slate-200">
              <div className="text-slate-500 font-semibold">Total Payables Outstanding</div>
              <div className="text-xl font-bold text-amber-700 tabular-nums mt-0.5">
                {formatPaise(payablesOverview.totalPayablePaise)}
              </div>
            </div>
            <div className="p-4 bg-white rounded-2xl border border-slate-200">
              <div className="text-slate-500 font-semibold">Overdue Payables (FIFO)</div>
              <div className="text-xl font-bold text-red-700 tabular-nums mt-0.5">
                {formatPaise(payablesOverview.totalOverduePaise)}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-slate-200 text-xs">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
              {(['active', 'all', 'archived'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setSupplierStatusFilter(f)}
                  className={`px-3 py-1.5 rounded-lg font-semibold capitalize whitespace-nowrap shrink-0 ${
                    supplierStatusFilter === f ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => {
                setEditingSupplier(null);
                setIsSupplierModalOpen(true);
              }}
              className="px-3.5 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-xl font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
            >
              <Plus className="w-4 h-4" />
              <span>Add Supplier</span>
            </button>
          </div>

          <div className="md:hidden space-y-3">
            {filteredSuppliers.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-400">
                <Building2 className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                <p className="font-medium">No matching suppliers</p>
              </div>
            ) : (
              filteredSuppliers.map((sup) => (
                <div
                  key={sup.supplierId}
                  className={`bg-white rounded-2xl border p-4 space-y-2.5 text-xs shadow-xs ${
                    selectedSupplierId === sup.supplierId ? 'border-teal-400 bg-teal-50/30' : 'border-slate-200'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-slate-900 truncate">{sup.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {[sup.contactPerson, sup.phone].filter(Boolean).join(' · ') || sup.supplierCode}
                      </div>
                    </div>
                    <div className="text-right tabular-nums shrink-0">
                      <div className="text-[10px] uppercase font-semibold text-slate-400">Payable</div>
                      <div
                        className={`font-bold text-sm ${
                          sup.payableBalancePaise > 0 ? 'text-amber-700' : 'text-emerald-700'
                        }`}
                      >
                        {formatPaise(sup.payableBalancePaise)}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedSupplierId((prev) =>
                          prev === sup.supplierId ? null : sup.supplierId
                        )
                      }
                      className="flex-1 min-h-[44px] px-3 py-2 bg-slate-100 text-slate-800 rounded-xl font-semibold"
                    >
                      {selectedSupplierId === sup.supplierId ? 'Hide Ledger' : 'Ledger & Aging'}
                    </button>
                    <button
                      type="button"
                      aria-label={`Edit ${sup.name}`}
                      onClick={() => {
                        setEditingSupplier(sup);
                        setIsSupplierModalOpen(true);
                      }}
                      className="min-w-[44px] min-h-[44px] px-3 py-2 border border-slate-200 text-slate-700 rounded-xl inline-flex items-center justify-center"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    {sup.payableBalancePaise > 0 && (
                      <button
                        type="button"
                        onClick={() => setPaySupplierTarget(sup)}
                        className="flex-1 min-h-[44px] px-3 py-2 bg-teal-700 text-white rounded-xl font-semibold inline-flex items-center justify-center gap-1"
                      >
                        <Wallet className="w-3.5 h-3.5" />
                        <span>Pay</span>
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="hidden md:block bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto text-xs">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                    <th className="py-3 px-4">Supplier &amp; Code</th>
                    <th className="py-3 px-4">Contact / GSTIN / DL</th>
                    <th className="py-3 px-4">Terms</th>
                    <th className="py-3 px-4 text-right">Total Purchased</th>
                    <th className="py-3 px-4 text-right">Payable Balance</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredSuppliers.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-slate-400">
                        <Building2 className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                        <p className="font-medium">No matching suppliers</p>
                      </td>
                    </tr>
                  ) : (
                    filteredSuppliers.map((sup) => (
                      <tr
                        key={sup.supplierId}
                        className={`hover:bg-slate-50/70 ${
                          selectedSupplierId === sup.supplierId ? 'bg-teal-50/50' : ''
                        }`}
                      >
                        <td className="py-3.5 px-4">
                          <div className="font-bold text-slate-900">{sup.name}</div>
                          <div className="text-[11px] text-slate-500">
                            {[
                              sup.supplierCode,
                              sup.status === 'archived' ? 'Archived' : 'Active',
                              sup.address,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-slate-600">
                          <div>
                            {[sup.contactPerson, sup.phone].filter(Boolean).join(' · ') || '—'}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">
                            {[
                              sup.gstin ? `GSTIN ${sup.gstin}` : 'Unregistered',
                              sup.drugLicenceNo && `DL ${sup.drugLicenceNo}`,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 tabular-nums text-slate-700">
                          {sup.paymentTermsDays ?? 0} days
                        </td>
                        <td className="py-3.5 px-4 text-right tabular-nums font-semibold text-slate-800">
                          {formatPaise(sup.totalPurchasedPaise)}
                        </td>
                        <td className="py-3.5 px-4 text-right tabular-nums font-bold">
                          <span className={sup.payableBalancePaise > 0 ? 'text-amber-700' : 'text-emerald-700'}>
                            {formatPaise(sup.payableBalancePaise)}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedSupplierId((prev) =>
                                  prev === sup.supplierId ? null : sup.supplierId
                                )
                              }
                              className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg font-semibold whitespace-nowrap shrink-0"
                            >
                              {selectedSupplierId === sup.supplierId ? 'Hide Ledger' : 'Ledger & Aging'}
                            </button>
                            <button
                              type="button"
                              aria-label={`Edit ${sup.name}`}
                              onClick={() => {
                                setEditingSupplier(sup);
                                setIsSupplierModalOpen(true);
                              }}
                              className="p-1.5 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            {sup.payableBalancePaise > 0 && (
                              <button
                                type="button"
                                onClick={() => setPaySupplierTarget(sup)}
                                className="px-2.5 py-1.5 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 rounded-lg font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                              >
                                <Wallet className="w-3.5 h-3.5" />
                                <span>Pay</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {selectedSupplier && (
            <SupplierDetailPanel
              supplier={selectedSupplier}
              pharmacy={currentPharmacy}
              purchases={purchases}
              payments={supplierPayments}
              ledgerEntries={supplierLedger}
              returns={returns}
              canManage={canManage}
              onClose={() => setSelectedSupplierId(null)}
              onEditSupplier={(sup) => {
                setEditingSupplier(sup);
                setIsSupplierModalOpen(true);
              }}
              onPaySupplier={(sup) => setPaySupplierTarget(sup)}
              onCreateReturn={(pur) => setReturnTargetPurchase(pur)}
              onPrintVoucher={(pay, sup) => {
                setPreviewPrintDoc({
                  doc: buildPrintDocumentFromSupplierPayment(pay, sup, currentPharmacy),
                  onExportPdf: () => {
                    const { title, lines } = buildSupplierPaymentReceiptPdfContent(
                      pay,
                      sup,
                      currentPharmacy
                    );
                    downloadPdfFile(
                      `voucher-${(pay.voucherNumber || pay.paymentId).replace(/\//g, '-')}.pdf`,
                      title,
                      lines
                    );
                  },
                });
              }}
            />
          )}
        </div>
      )}

      {/* TAB 4: RETURNS & DEBIT NOTES */}
      {activeTab === 'returns' && (
        <>
          <div className="md:hidden space-y-3">
            {purchaseReturns.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-400">
                <RotateCcw className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                <p className="font-medium">No purchase returns or debit notes issued</p>
              </div>
            ) : (
              purchaseReturns.map((ret) => (
                <div
                  key={ret.returnId}
                  className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2.5 text-xs shadow-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-mono font-bold text-sm text-teal-800">
                        {ret.debitNoteNumber || ret.returnId}
                      </div>
                      <div className="font-semibold text-slate-900 truncate">{ret.partyName || 'Supplier'}</div>
                      <div className="text-[11px] text-slate-500">
                        Ref {ret.referenceNumber || ret.referenceId}
                      </div>
                    </div>
                    <div className="text-right tabular-nums shrink-0">
                      <div className="font-bold text-sm text-slate-900">{formatPaise(ret.totalPaise)}</div>
                      <div className="text-[11px] text-amber-700">
                        ITC Rev {formatPaise(ret.itcReversalPaise ?? 0)}
                      </div>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const sup = ret.supplierId
                          ? suppliers.find((s) => s.supplierId === ret.supplierId) || null
                          : null;
                        setPreviewPrintDoc({
                          doc: buildPrintDocumentFromPurchaseReturn(ret, currentPharmacy, sup),
                          onExportPdf: () => handleDownloadDebitNotePdf(ret),
                        });
                      }}
                      className="flex-1 min-h-[44px] px-3 py-2 border border-teal-200 bg-teal-50 text-teal-800 rounded-xl font-semibold inline-flex items-center justify-center gap-1"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>{t('purchases.debitNotePrint')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadDebitNotePdf(ret)}
                      className="flex-1 min-h-[44px] px-3 py-2 border border-slate-200 text-slate-700 rounded-xl font-semibold inline-flex items-center justify-center gap-1"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>PDF</span>
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="hidden md:block bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto text-xs">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                  <th className="py-3 px-4">Debit Note # / Date</th>
                  <th className="py-3 px-4">Original Invoice / GRN</th>
                  <th className="py-3 px-4">Supplier &amp; Items</th>
                  <th className="py-3 px-4">Settlement &amp; Reason</th>
                  <th className="py-3 px-4 text-right">Tax Adj / ITC Rev</th>
                  <th className="py-3 px-4 text-right">Debit Total</th>
                  <th className="py-3 px-4 text-right">Document</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {purchaseReturns.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-400">
                      <RotateCcw className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                      <p className="font-medium">No purchase returns or debit notes issued</p>
                    </td>
                  </tr>
                ) : (
                  purchaseReturns.map((ret) => (
                    <tr key={ret.returnId} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-4">
                        <div className="font-mono font-bold text-teal-800">
                          {ret.debitNoteNumber || ret.returnId}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {new Date(ret.createdAt).toLocaleDateString('en-IN', {
                            timeZone: 'Asia/Kolkata',
                          })}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-700">
                        {ret.referenceNumber || ret.referenceId}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-slate-900">{ret.partyName || 'Supplier'}</div>
                        <div className="text-[11px] text-slate-500">
                          {ret.lines
                            .map((l) => `${l.productNameSnapshot} (${l.batchNumberSnapshot}) ×${l.quantity}`)
                            .join(', ')}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-slate-700">
                        <div className="uppercase font-semibold text-[11px]">
                          {ret.refundMode.replace(/_/g, ' ')}
                        </div>
                        <div className="text-[11px] text-slate-500">{ret.reason}</div>
                      </td>
                      <td className="py-3.5 px-4 text-right tabular-nums">
                        <div>Tax: {formatPaise(ret.taxAdjustedPaise ?? 0)}</div>
                        <div className="text-[11px] text-amber-700">
                          ITC Rev: {formatPaise(ret.itcReversalPaise ?? 0)}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-right font-bold text-slate-900 tabular-nums">
                        {formatPaise(ret.totalPaise)}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              const sup = ret.supplierId
                                ? suppliers.find((s) => s.supplierId === ret.supplierId) || null
                                : null;
                              setPreviewPrintDoc({
                                doc: buildPrintDocumentFromPurchaseReturn(
                                  ret,
                                  currentPharmacy,
                                  sup
                                ),
                                onExportPdf: () => handleDownloadDebitNotePdf(ret),
                              });
                            }}
                            className="px-2.5 py-1.5 border border-teal-200 bg-teal-50 hover:bg-teal-100 text-teal-800 rounded-lg font-semibold inline-flex items-center gap-1 min-h-[36px]"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>{t('purchases.debitNotePrint')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDownloadDebitNotePdf(ret)}
                            className="px-2.5 py-1.5 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg font-semibold inline-flex items-center gap-1 min-h-[36px]"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Debit Note PDF</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        </>
      )}

      <PrintPreviewModal
        open={Boolean(previewPrintDoc)}
        onClose={() => setPreviewPrintDoc(null)}
        document={previewPrintDoc?.doc ?? null}
        pharmacy={currentPharmacy}
        onExportPdf={previewPrintDoc?.onExportPdf}
      />
    </div>
  );
};
