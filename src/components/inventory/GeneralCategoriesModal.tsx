import React, { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Check, Edit2, Plus, Power, Tag, X } from 'lucide-react';
import type { GeneralItemCategory } from '../../types/pharmacy.ts';
import { slugifyCategoryId, validateGeneralCategoryInput } from '../../domain/generalItems.ts';

interface GeneralCategoriesModalProps {
  open: boolean;
  categories: GeneralItemCategory[];
  onClose: () => void;
  onSave: (nextCategories: GeneralItemCategory[]) => Promise<void>;
}

export const GeneralCategoriesModal: React.FC<GeneralCategoriesModalProps> = ({
  open,
  categories,
  onClose,
  onSave,
}) => {
  const [draft, setDraft] = useState<GeneralItemCategory[]>([]);
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft(
      [...categories]
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
        .map((c, idx) => ({ ...c, sortOrder: idx + 1 }))
    );
    setNewName('');
    setEditingId(null);
    setEditingName('');
    setError(null);
    setSaving(false);
  }, [open, categories]);

  if (!open) return null;

  const handleAdd = () => {
    setError(null);
    const check = validateGeneralCategoryInput(newName, draft);
    if (!check.valid) {
      setError(check.error);
      return;
    }
    const baseId = slugifyCategoryId(check.cleanName);
    const uniqueId = draft.some((c) => c.categoryId === baseId)
      ? `${baseId}_${Date.now().toString(36).slice(-4)}`
      : baseId;
    setDraft((prev) => [
      ...prev,
      {
        categoryId: uniqueId,
        name: check.cleanName,
        isDefault: false,
        status: 'active',
        sortOrder: prev.length + 1,
        createdAt: new Date().toISOString(),
      },
    ]);
    setNewName('');
  };

  const handleRenameCommit = (categoryId: string) => {
    setError(null);
    const check = validateGeneralCategoryInput(editingName, draft, categoryId);
    if (!check.valid) {
      setError(check.error);
      return;
    }
    setDraft((prev) =>
      prev.map((c) => (c.categoryId === categoryId ? { ...c, name: check.cleanName } : c))
    );
    setEditingId(null);
    setEditingName('');
  };

  const handleMove = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= draft.length) return;
    const copy = [...draft];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    setDraft(copy.map((c, i) => ({ ...c, sortOrder: i + 1 })));
  };

  const handleToggleStatus = (categoryId: string) => {
    const activeCount = draft.filter((c) => c.status === 'active').length;
    const target = draft.find((c) => c.categoryId === categoryId);
    if (!target) return;
    if (target.status === 'active' && activeCount <= 1) {
      setError('Keep at least one active category available.');
      return;
    }
    setError(null);
    setDraft((prev) =>
      prev.map((c) =>
        c.categoryId === categoryId
          ? { ...c, status: c.status === 'active' ? 'inactive' : 'active' }
          : c
      )
    );
  };

  const handleSave = async () => {
    setError(null);
    if (draft.filter((c) => c.status === 'active').length === 0) {
      setError('At least one category must stay active.');
      return;
    }
    setSaving(true);
    try {
      await onSave(draft.map((c, i) => ({ ...c, sortOrder: i + 1 })));
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to save categories.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Manage General Item Categories"
    >
      <div className="bg-white rounded-t-3xl sm:rounded-2xl border border-slate-200 shadow-xl w-full max-w-lg max-h-[92dvh] sm:max-h-[85vh] flex flex-col overflow-hidden pb-safe sm:pb-0">
        <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0">
          <span className="w-10 h-1 rounded-full bg-slate-300" aria-hidden="true" />
        </div>
        <div className="px-5 py-3.5 sm:py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-slate-100 flex items-center justify-center text-slate-700">
              <Tag className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">Manage Categories</h2>
              <p className="text-[11px] text-slate-500">
                Rename or reorder without changing existing product records.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-400 hover:text-slate-700 rounded-xl"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {error && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-medium">
              {error}
            </div>
          )}

          <div className="flex gap-2">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAdd();
                }
              }}
              placeholder="New category name (e.g. Dental Kits)"
              className="flex-1 px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
            <button
              type="button"
              onClick={handleAdd}
              className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold inline-flex items-center gap-1 min-h-[40px]"
            >
              <Plus className="w-4 h-4" />
              <span>Add</span>
            </button>
          </div>

          <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
            {draft.map((cat, idx) => (
              <div
                key={cat.categoryId}
                className={`px-3 py-2.5 flex items-center justify-between gap-2 ${
                  cat.status === 'inactive' ? 'bg-slate-50 opacity-70' : 'bg-white'
                }`}
              >
                <div className="flex-1 min-w-0">
                  {editingId === cat.categoryId ? (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        className="flex-1 px-2.5 py-1 border border-teal-500 rounded-lg text-xs"
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={() => handleRenameCommit(cat.categoryId)}
                        className="p-1.5 rounded-lg bg-teal-700 text-white"
                        aria-label="Save category name"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="p-1.5 rounded-lg bg-slate-100 text-slate-600"
                        aria-label="Cancel rename"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-semibold text-slate-900 truncate">{cat.name}</span>
                      {cat.isDefault && (
                        <span className="text-[10px] font-semibold text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                          Default
                        </span>
                      )}
                      {cat.status === 'inactive' && (
                        <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                          Inactive
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => handleMove(idx, -1)}
                    className="p-1.5 text-slate-500 hover:text-slate-900 disabled:opacity-30 rounded-lg hover:bg-slate-100"
                    aria-label={`Move ${cat.name} up`}
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === draft.length - 1}
                    onClick={() => handleMove(idx, 1)}
                    className="p-1.5 text-slate-500 hover:text-slate-900 disabled:opacity-30 rounded-lg hover:bg-slate-100"
                    aria-label={`Move ${cat.name} down`}
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(cat.categoryId);
                      setEditingName(cat.name);
                    }}
                    className="p-1.5 text-slate-500 hover:text-teal-700 rounded-lg hover:bg-teal-50"
                    aria-label={`Rename ${cat.name}`}
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleStatus(cat.categoryId)}
                    className={`p-1.5 rounded-lg ${
                      cat.status === 'active'
                        ? 'text-slate-500 hover:text-amber-700 hover:bg-amber-50'
                        : 'text-emerald-700 hover:bg-emerald-50'
                    }`}
                    aria-label={cat.status === 'active' ? `Deactivate ${cat.name}` : `Activate ${cat.name}`}
                    title={cat.status === 'active' ? 'Deactivate' : 'Activate'}
                  >
                    <Power className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 flex items-center justify-end gap-2 bg-slate-50 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-100 min-h-[44px]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white text-xs font-semibold min-h-[44px]"
          >
            {saving ? 'Saving...' : 'Save Categories'}
          </button>
        </div>
      </div>
    </div>
  );
};
