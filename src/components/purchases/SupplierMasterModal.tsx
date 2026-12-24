import React, { useEffect, useMemo, useState } from 'react';
import { Supplier } from '../../types/pharmacy.ts';
import {
  findPotentialDuplicateSupplier,
  formatPaise,
  isValidGstin,
  parseRupeesToPaise,
} from '../../domain/rules.ts';
import { AlertTriangle, X } from 'lucide-react';

interface SupplierMasterModalProps {
  open: boolean;
  editingSupplier: Supplier | null;
  existingSuppliers: Supplier[];
  onClose: () => void;
  onSave: (payload: {
    supplierId?: string;
    supplierCode?: string | null;
    name: string;
    contactPerson?: string | null;
    phone?: string | null;
    email?: string | null;
    address?: string | null;
    gstin?: string | null;
    drugLicenceNo?: string | null;
    paymentTermsDays?: number;
    leadTimeDays?: number;
    openingBalancePaise?: number;
    notes?: string | null;
    status: 'active' | 'archived';
  }) => Promise<void>;
}

export const SupplierMasterModal: React.FC<SupplierMasterModalProps> = ({
  open,
  editingSupplier,
  existingSuppliers,
  onClose,
  onSave,
}) => {
  const [supplierCode, setSupplierCode] = useState('');
  const [name, setName] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [gstin, setGstin] = useState('');
  const [drugLicenceNo, setDrugLicenceNo] = useState('');
  const [paymentTermsDays, setPaymentTermsDays] = useState('30');
  const [leadTimeDays, setLeadTimeDays] = useState('7');
  const [openingBalanceRupees, setOpeningBalanceRupees] = useState('0.00');
  const [notes, setNotes] = useState('');
  const [status, setStatus] = useState<'active' | 'archived'>('active');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (editingSupplier) {
      setSupplierCode(editingSupplier.supplierCode || '');
      setName(editingSupplier.name);
      setContactPerson(editingSupplier.contactPerson || '');
      setPhone(editingSupplier.phone || '');
      setEmail(editingSupplier.email || '');
      setAddress(editingSupplier.address || '');
      setGstin(editingSupplier.gstin || '');
      setDrugLicenceNo(editingSupplier.drugLicenceNo || '');
      setPaymentTermsDays(String(editingSupplier.paymentTermsDays ?? 30));
      setLeadTimeDays(String(editingSupplier.leadTimeDays ?? 7));
      setOpeningBalanceRupees(((editingSupplier.openingBalancePaise ?? 0) / 100).toFixed(2));
      setNotes(editingSupplier.notes || '');
      setStatus(editingSupplier.status);
    } else {
      setSupplierCode('');
      setName('');
      setContactPerson('');
      setPhone('');
      setEmail('');
      setAddress('');
      setGstin('');
      setDrugLicenceNo('');
      setPaymentTermsDays('30');
      setLeadTimeDays('7');
      setOpeningBalanceRupees('0.00');
      setNotes('');
      setStatus('active');
    }
  }, [open, editingSupplier]);

  const duplicateMatch = useMemo(() => {
    if (!open) return null;
    if (!name.trim() && !phone.trim() && !gstin.trim() && !supplierCode.trim()) return null;
    return findPotentialDuplicateSupplier(
      existingSuppliers,
      {
        name: name.trim(),
        phone: phone.trim() || null,
        gstin: gstin.trim() || null,
        supplierCode: supplierCode.trim() || null,
      },
      editingSupplier?.supplierId
    );
  }, [open, existingSuppliers, name, phone, gstin, supplierCode, editingSupplier?.supplierId]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (name.trim().length < 2) {
      setError('Supplier name must be at least 2 characters.');
      return;
    }

    const cleanGstin = gstin.trim().toUpperCase();
    if (cleanGstin && !isValidGstin(cleanGstin)) {
      setError('Enter a valid 15-character GSTIN or leave it blank.');
      return;
    }

    const parsedTerms = Math.max(0, Math.min(365, parseInt(paymentTermsDays, 10) || 0));
    const parsedLeadTime = Math.max(1, Math.min(180, parseInt(leadTimeDays, 10) || 7));

    let openingBalancePaise: number | undefined;
    if (!editingSupplier) {
      try {
        openingBalancePaise = parseRupeesToPaise(openingBalanceRupees || '0');
      } catch {
        setError('Enter a valid opening balance amount in rupees.');
        return;
      }
      if (openingBalancePaise < 0) {
        setError('Opening balance cannot be negative.');
        return;
      }
    }

    if (duplicateMatch) {
      const reasonLabel =
        duplicateMatch.reason === 'supplierCode'
          ? 'supplier code'
          : duplicateMatch.reason === 'gstin'
            ? 'GSTIN'
            : duplicateMatch.reason === 'phone'
              ? 'phone number'
              : 'normalized supplier name';
      setError(
        `Potential duplicate (${reasonLabel}): already matches "${duplicateMatch.matchedSupplier.name}". Edit that supplier record instead.`
      );
      return;
    }

    setIsSaving(true);
    try {
      await onSave({
        supplierId: editingSupplier?.supplierId,
        supplierCode: supplierCode.trim() ? supplierCode.trim().toUpperCase() : null,
        name: name.trim(),
        contactPerson: contactPerson.trim() || null,
        phone: phone.trim() || null,
        email: email.trim() || null,
        address: address.trim() || null,
        gstin: cleanGstin || null,
        drugLicenceNo: drugLicenceNo.trim() || null,
        paymentTermsDays: parsedTerms,
        leadTimeDays: parsedLeadTime,
        ...(editingSupplier ? {} : { openingBalancePaise }),
        notes: notes.trim() || null,
        status,
      });
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to save supplier.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="supplier-modal-title"
        className="w-full max-w-2xl bg-white rounded-2xl shadow-2xl border border-slate-200 my-auto overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 bg-slate-900 text-white">
          <h3 id="supplier-modal-title" className="text-sm font-semibold">
            {editingSupplier ? `Edit Supplier · ${editingSupplier.name}` : 'Add Supplier to Directory'}
          </h3>
          <button
            type="button"
            aria-label="Close supplier modal"
            onClick={onClose}
            className="min-w-[40px] min-h-[40px] flex items-center justify-center text-slate-400 hover:text-white p-1 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form noValidate onSubmit={handleSubmit} className="p-6 space-y-4 text-xs max-h-[82vh] overflow-y-auto">

          {duplicateMatch && !error && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 font-medium flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                Matches existing supplier <strong>{duplicateMatch.matchedSupplier.name}</strong> (
                {duplicateMatch.reason === 'name'
                  ? 'same normalized business name'
                  : `same ${duplicateMatch.reason}`}
                ). Select or edit the existing supplier instead of creating a duplicate.
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="sup-name-input" className="block font-semibold text-slate-700 mb-1">
                Supplier Business Name *
              </label>
              <input
                id="sup-name-input"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Apex Pharma Distributors"
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
              />
            </div>
            <div>
              <label htmlFor="sup-code-input" className="block font-semibold text-slate-700 mb-1">
                Supplier Code
              </label>
              <input
                id="sup-code-input"
                type="text"
                value={supplierCode}
                onChange={(e) => setSupplierCode(e.target.value.toUpperCase())}
                placeholder="e.g. SUP-APX01"
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono uppercase"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="sup-contact-input" className="block font-semibold text-slate-700 mb-1">
                Contact Person
              </label>
              <input
                id="sup-contact-input"
                type="text"
                value={contactPerson}
                onChange={(e) => setContactPerson(e.target.value)}
                placeholder="e.g. Rajesh Kulkarni"
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
              />
            </div>
            <div>
              <label htmlFor="sup-phone-input" className="block font-semibold text-slate-700 mb-1">
                Phone
              </label>
              <input
                id="sup-phone-input"
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="10-digit mobile / STD"
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono"
              />
            </div>
            <div>
              <label htmlFor="sup-email-input" className="block font-semibold text-slate-700 mb-1">
                Email
              </label>
              <input
                id="sup-email-input"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="billing@supplier.in"
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="sup-gstin-input" className="block font-semibold text-slate-700 mb-1">
                GSTIN (15-char for ITC eligibility)
              </label>
              <input
                id="sup-gstin-input"
                type="text"
                maxLength={15}
                value={gstin}
                onChange={(e) => setGstin(e.target.value.toUpperCase())}
                placeholder="e.g. 27AAACA5512D1Z4"
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono uppercase"
              />
            </div>
            <div>
              <label htmlFor="sup-dl-input" className="block font-semibold text-slate-700 mb-1">
                Drug Licence No.
              </label>
              <input
                id="sup-dl-input"
                type="text"
                value={drugLicenceNo}
                onChange={(e) => setDrugLicenceNo(e.target.value)}
                placeholder="e.g. MH-MZ-20B-4410"
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono"
              />
            </div>
          </div>

          <div>
            <label htmlFor="sup-address-input" className="block font-semibold text-slate-700 mb-1">
              Address
            </label>
            <input
              id="sup-address-input"
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Warehouse / billing address"
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label htmlFor="sup-terms-input" className="block font-semibold text-slate-700 mb-1">
                Payment Terms (Days)
              </label>
              <input
                id="sup-terms-input"
                type="number"
                min={0}
                max={365}
                value={paymentTermsDays}
                onChange={(e) => setPaymentTermsDays(e.target.value)}
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="sup-leadtime-input" className="block font-semibold text-slate-700 mb-1">
                Lead Time (Days)
              </label>
              <input
                id="sup-leadtime-input"
                type="number"
                min={1}
                max={180}
                value={leadTimeDays}
                onChange={(e) => setLeadTimeDays(e.target.value)}
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="sup-opening-input" className="block font-semibold text-slate-700 mb-1">
                Opening Payable (₹)
              </label>
              {editingSupplier ? (
                <div className="p-2.5 bg-slate-100 border border-slate-200 rounded-xl text-slate-600 tabular-nums">
                  {formatPaise(editingSupplier.openingBalancePaise ?? 0)} · Locked after creation
                </div>
              ) : (
                <input
                  id="sup-opening-input"
                  type="text"
                  value={openingBalanceRupees}
                  onChange={(e) => setOpeningBalanceRupees(e.target.value)}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl tabular-nums text-right"
                />
              )}
            </div>
            <div>
              <label htmlFor="sup-status-select" className="block font-semibold text-slate-700 mb-1">
                Account Status
              </label>
              <select
                id="sup-status-select"
                value={status}
                onChange={(e) => setStatus(e.target.value as 'active' | 'archived')}
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
              >
                <option value="active">Active</option>
                <option value="archived">Archived</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="sup-notes-input" className="block font-semibold text-slate-700 mb-1">
              Notes
            </label>
            <textarea
              id="sup-notes-input"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Dispatch schedules, bank details, or cold-chain instructions"
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
            />
          </div>

          {error && (
            <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-medium flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              disabled={isSaving}
              onClick={onClose}
              className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50 min-h-[44px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving || Boolean(duplicateMatch)}
              className="flex-1 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold min-h-[44px]"
            >
              {isSaving
                ? 'Saving Supplier...'
                : editingSupplier
                  ? 'Save Supplier Changes'
                  : 'Create Supplier'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
