import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ShieldCheck,
  ShieldAlert,
  Search,
  RefreshCw,
  ArrowLeft,
  Building2,
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  CalendarPlus,
  X,
  History,
  FileText,
  Users,
  AlertCircle,
  Ban,
} from 'lucide-react';
import { usePharmacy } from '../services/store.tsx';
import { useFirebaseAuth } from '../services/firebaseAuth.tsx';
import {
  PLAN_CATALOG,
  filterAdminPharmacies,
  type EffectiveSubscriptionStatus,
  type SubscriptionAdminAction,
} from '../domain/subscription.ts';
import type {
  AdminPharmacyRecord,
  SubscriptionPaymentStatus,
  PlatformAuditLog,
  SubscriptionPlanId,
  UserProfile,
} from '../types/pharmacy.ts';
import {
  adminGetPharmacyDetailsRemote,
  adminListPharmaciesRemote,
  adminListPlatformAuditLogsRemote,
  adminListUsersRemote,
  adminUpdatePharmacyMembershipRemote,
  type AdminPharmacyDetailsResponse,
} from '../services/repositories/adminRepository.ts';

function statusBadge(status: EffectiveSubscriptionStatus): string {
  switch (status) {
    case 'active':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'trial':
      return 'bg-teal-50 text-teal-800 border-teal-200';
    case 'pending_approval':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'suspended':
    case 'invalid':
      return 'bg-rose-50 text-rose-800 border-rose-200';
    case 'inactive':
    case 'expired':
    default:
      return 'bg-slate-100 text-slate-700 border-slate-300';
  }
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function toDateInputValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function addDaysIso(baseIso: string | null | undefined, days: number): string {
  const baseMs = baseIso ? Date.parse(baseIso) : NaN;
  const start = Number.isFinite(baseMs) && baseMs > Date.now() ? baseMs : Date.now();
  return new Date(start + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export const AdminDashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const { isPlatformAdmin, adminCheckLoading, currentPharmacy } = usePharmacy();
  const { firebaseUser } = useFirebaseAuth();

  const [tab, setTab] = useState<'pharmacies' | 'users' | 'audit'>('pharmacies');
  const [pharmacies, setPharmacies] = useState<AdminPharmacyRecord[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [auditLogs, setAuditLogs] = useState<PlatformAuditLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<EffectiveSubscriptionStatus | 'all'>('all');
  const [planFilter, setPlanFilter] = useState<SubscriptionPlanId | 'all'>('all');

  // Detail Drawer state
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminPharmacyDetailsResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailTab, setDetailTab] = useState<'manage' | 'members' | 'history' | 'audit'>('manage');
  const [mutating, setMutating] = useState(false);

  // Form state for subscription edits
  const [formPlan, setFormPlan] = useState<SubscriptionPlanId>('starter');
  const [formPaymentStatus, setFormPaymentStatus] = useState<SubscriptionPaymentStatus>('paid');
  const [formStartDate, setFormStartDate] = useState('');
  const [formExpiryDate, setFormExpiryDate] = useState('');
  const [formAmountInr, setFormAmountInr] = useState('');
  const [formPaymentRef, setFormPaymentRef] = useState('');
  const [formReason, setFormReason] = useState('');
  const [formNotes, setFormNotes] = useState('');

  const loadAll = async () => {
    if (!isPlatformAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const [phRes, audRes, usrRes] = await Promise.all([
        adminListPharmaciesRemote({ limit: 200 }),
        adminListPlatformAuditLogsRemote(),
        adminListUsersRemote(),
      ]);
      setPharmacies(phRes.pharmacies);
      setAuditLogs(audRes.logs);
      setUsers(usrRes.users);
    } catch (err: any) {
      setError(err?.message || 'Failed to load platform administration data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isPlatformAdmin) {
      void loadAll();
    }
  }, [isPlatformAdmin]);

  const openPharmacy = async (pharmacyId: string) => {
    setSelectedId(pharmacyId);
    setDetailTab('manage');
    setDetailLoading(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await adminGetPharmacyDetailsRemote(pharmacyId);
      setDetail(res);
      setFormPlan(res.pharmacy.planId);
      setFormPaymentStatus(res.pharmacy.paymentStatus);
      setFormStartDate(
        toDateInputValue(res.pharmacy.membershipStartAt) || new Date().toISOString().slice(0, 10)
      );
      setFormExpiryDate(
        toDateInputValue(res.pharmacy.membershipExpiresAt) || addDaysIso(null, 30)
      );
      setFormAmountInr('');
      setFormPaymentRef('');
      setFormReason('');
      setFormNotes(res.pharmacy.adminNotes || '');
    } catch (err: any) {
      setError(err?.message || 'Failed to load pharmacy details.');
    } finally {
      setDetailLoading(false);
    }
  };

  const applyAction = async (
    action: SubscriptionAdminAction,
    overrides?: { expiryDate?: string; planId?: SubscriptionPlanId }
  ) => {
    if (!detail) return;
    setMutating(true);
    setError(null);
    setFeedback(null);
    try {
      const targetExpiry = overrides?.expiryDate ?? formExpiryDate;
      const startIso = formStartDate ? new Date(`${formStartDate}T00:00:00.000Z`).toISOString() : null;
      const expiryIso = targetExpiry ? new Date(`${targetExpiry}T23:59:59.999Z`).toISOString() : null;
      const parsedAmountPaise =
        formAmountInr.trim() !== '' && Number.isFinite(Number(formAmountInr))
          ? Math.round(Number(formAmountInr) * 100)
          : null;

      await adminUpdatePharmacyMembershipRemote({
        pharmacyId: detail.pharmacy.pharmacyId,
        action,
        planId: overrides?.planId ?? formPlan,
        membershipStartAt: action === 'update_notes' ? undefined : startIso,
        membershipExpiresAt:
          action === 'update_notes' || action === 'suspend' || action === 'deactivate'
            ? undefined
            : expiryIso,
        paymentStatus: action === 'update_notes' ? undefined : formPaymentStatus,
        paymentAmountPaise: parsedAmountPaise,
        paymentReference: formPaymentRef.trim() || null,
        reason: formReason.trim() || null,
        adminNotes: formNotes,
      });

      setFeedback(`Action "${action.replace('_', ' ')}" applied and logged successfully.`);
      await Promise.all([openPharmacy(detail.pharmacy.pharmacyId), loadAll()]);
    } catch (err: any) {
      setError(err?.message || `Failed to run action "${action}".`);
    } finally {
      setMutating(false);
    }
  };

  const filtered = useMemo(
    () => filterAdminPharmacies(pharmacies, { query: search, statusFilter, planFilter }),
    [pharmacies, search, statusFilter, planFilter]
  );

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        u.email.toLowerCase().includes(q) ||
        u.uid.toLowerCase().includes(q) ||
        (u.displayName || '').toLowerCase().includes(q) ||
        (u.activePharmacyId || '').toLowerCase().includes(q)
    );
  }, [users, userSearch]);

  const counts = useMemo(() => {
    const out = {
      total: pharmacies.length,
      active: 0,
      trial: 0,
      pending_approval: 0,
      suspended: 0,
      expired: 0,
    };
    for (const p of pharmacies) {
      if (p.effectiveStatus === 'active') out.active++;
      else if (p.effectiveStatus === 'trial') out.trial++;
      else if (p.effectiveStatus === 'pending_approval') out.pending_approval++;
      else if (p.effectiveStatus === 'suspended' || p.effectiveStatus === 'inactive') out.suspended++;
      else if (p.effectiveStatus === 'expired') out.expired++;
    }
    return out;
  }, [pharmacies]);

  if (adminCheckLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6 text-slate-600 text-sm">
        Verifying platform administrator authorization...
      </div>
    );
  }

  if (!isPlatformAdmin) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border border-rose-200 rounded-2xl p-6 text-center space-y-4 shadow-xs">
          <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 border border-rose-200 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h1 className="text-lg font-bold text-slate-900">Platform Admin Access Required</h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              This console is restricted to authorized Medical Zen Platform Super Admins verified against server-side records.
              Pharmacy Owners cannot access or modify platform SaaS subscriptions.
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate(currentPharmacy ? '/' : '/')}
            className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl min-h-[44px]"
          >
            Return to App
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2.5 sm:py-0 sm:min-h-14 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5">
            {currentPharmacy && (
              <button
                type="button"
                onClick={() => navigate('/')}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[44px]"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Home</span>
              </button>
            )}
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div>
                <h1 className="text-sm font-bold text-slate-900 leading-tight">
                  Platform Super Admin
                </h1>
                <p className="text-[10px] text-slate-500 leading-tight truncate max-w-[180px] sm:max-w-none">
                  {firebaseUser?.email}
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-start sm:items-center gap-2 w-full sm:w-auto min-w-0">
            <div className="flex-1 sm:flex-none min-w-0 flex flex-wrap bg-slate-100 p-0.5 rounded-xl border border-slate-200 gap-0.5">
              <button
                type="button"
                onClick={() => setTab('pharmacies')}
                className={`px-2.5 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold rounded-lg transition whitespace-nowrap shrink-0 min-h-[38px] ${
                  tab === 'pharmacies' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Pharmacies ({pharmacies.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('users')}
                className={`px-2.5 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold rounded-lg transition whitespace-nowrap shrink-0 min-h-[38px] ${
                  tab === 'users' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Users ({users.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('audit')}
                className={`px-2.5 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold rounded-lg transition whitespace-nowrap shrink-0 min-h-[38px] ${
                  tab === 'audit' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Audit Logs
              </button>
            </div>
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              aria-label="Refresh admin records"
              className="px-3 py-1.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[44px] shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-5">
        {error && (
          <div role="alert" className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
            <span>{error}</span>
          </div>
        )}

        {feedback && (
          <div role="status" className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700" />
            <span>{feedback}</span>
          </div>
        )}

        {/* KPI Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {[
            { label: 'Total Pharmacies', value: counts.total, tone: 'text-slate-900' },
            { label: 'Active Paid', value: counts.active, tone: 'text-emerald-700' },
            { label: 'Trial', value: counts.trial, tone: 'text-teal-700' },
            { label: 'Pending', value: counts.pending_approval, tone: 'text-amber-700' },
            { label: 'Suspended / Inactive', value: counts.suspended, tone: 'text-rose-700' },
            { label: 'Expired', value: counts.expired, tone: 'text-slate-600' },
          ].map((k) => (
            <div key={k.label} className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-xs">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                {k.label}
              </div>
              <div className={`text-2xl font-extrabold mt-1 tabular-nums ${k.tone}`}>
                {k.value}
              </div>
            </div>
          ))}
        </div>

        {tab === 'pharmacies' ? (
          <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
            {/* Search & Filters */}
            <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search by pharmacy name, owner email, pharmacy ID, or city..."
                  className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-slate-800 min-h-[40px]"
                />
              </div>

              <select
                aria-label="Filter by subscription status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as EffectiveSubscriptionStatus | 'all')}
                className="px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-700 min-h-[40px]"
              >
                <option value="all">All Statuses</option>
                <option value="active">Active</option>
                <option value="trial">Trial</option>
                <option value="pending_approval">Pending Approval</option>
                <option value="suspended">Suspended</option>
                <option value="inactive">Inactive</option>
                <option value="expired">Expired</option>
                <option value="invalid">Invalid Record</option>
              </select>

              <select
                aria-label="Filter by plan"
                value={planFilter}
                onChange={(e) => setPlanFilter(e.target.value as SubscriptionPlanId | 'all')}
                className="px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-700 min-h-[40px]"
              >
                <option value="all">All Plans</option>
                <option value="trial">Trial</option>
                <option value="starter">Starter</option>
                <option value="professional">Professional</option>
                <option value="enterprise">Enterprise</option>
              </select>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="py-3 px-4">Pharmacy</th>
                    <th className="py-3 px-4">Owner Email</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Plan</th>
                    <th className="py-3 px-4">Expires</th>
                    <th className="py-3 px-4">Staff</th>
                    <th className="py-3 px-4 text-right">Manage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-500">
                        {loading ? 'Loading pharmacies...' : 'No pharmacies match your search or filters.'}
                      </td>
                    </tr>
                  ) : (
                    filtered.map((p) => (
                      <tr key={p.pharmacyId} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <div className="font-bold text-slate-900">{p.name}</div>
                          <div className="text-[11px] font-mono text-slate-500">{p.pharmacyId}</div>
                        </td>
                        <td className="py-3 px-4 text-slate-700">{p.ownerEmail || '—'}</td>
                        <td className="py-3 px-4">
                          <span
                            className={`px-2 py-0.5 text-[10px] font-bold uppercase rounded-full border ${statusBadge(
                              p.effectiveStatus
                            )}`}
                          >
                            {p.effectiveStatus.replace('_', ' ')}
                          </span>
                        </td>
                        <td className="py-3 px-4 capitalize font-semibold text-slate-800">
                          {PLAN_CATALOG[p.planId]?.name || p.planId}
                        </td>
                        <td className="py-3 px-4 tabular-nums text-slate-700">
                          {fmtDate(p.membershipExpiresAt)}
                        </td>
                        <td className="py-3 px-4 tabular-nums text-slate-700">
                          {p.activeMemberCount}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => void openPharmacy(p.pharmacyId)}
                            className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg"
                          >
                            Manage
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : tab === 'users' ? (
          <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2 font-bold text-sm text-slate-900">
                <Users className="w-4 h-4 text-slate-700" />
                <span>Registered &amp; Arrived Users</span>
              </div>
              <div className="relative w-full sm:w-80">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Search by email, name, UID, or pharmacy ID..."
                  className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-slate-800 min-h-[40px]"
                />
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="py-3 px-4">User</th>
                    <th className="py-3 px-4">Email</th>
                    <th className="py-3 px-4">Auth Provider</th>
                    <th className="py-3 px-4">Pharmacy &amp; Role</th>
                    <th className="py-3 px-4">First Arrived</th>
                    <th className="py-3 px-4">Last Seen</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredUsers.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-slate-500">
                        {loading
                          ? 'Loading users...'
                          : 'No verified user logins recorded yet. Users are added automatically when they sign in.'}
                      </td>
                    </tr>
                  ) : (
                    filteredUsers.map((u) => (
                      <tr key={u.uid} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <div className="font-bold text-slate-900">
                            {u.displayName || 'Unnamed User'}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">{u.uid}</div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-slate-800">{u.email}</div>
                          {u.emailVerified && (
                            <span className="text-[10px] font-semibold text-emerald-700">
                              Verified
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-700">
                          {u.providerIds.length > 0 ? u.providerIds.join(', ') : '—'}
                        </td>
                        <td className="py-3 px-4">
                          {u.activePharmacyId ? (
                            <div>
                              <span className="capitalize font-semibold text-slate-900">
                                {u.activeRole || 'member'}
                              </span>
                              <div className="text-[11px] font-mono text-slate-500">
                                {u.activePharmacyId}
                              </div>
                            </div>
                          ) : (
                            <span className="text-slate-400">Not onboarded yet</span>
                          )}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap text-slate-600 tabular-nums">
                          {fmtDateTime(u.createdAt)}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap text-slate-600 tabular-nums">
                          {fmtDateTime(u.lastLoginAt)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex items-center gap-2 font-bold text-sm text-slate-900">
              <History className="w-4 h-4 text-slate-700" />
              <span>Platform Administrative Audit Trail</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="py-3 px-4">Timestamp</th>
                    <th className="py-3 px-4">Pharmacy</th>
                    <th className="py-3 px-4">Action</th>
                    <th className="py-3 px-4">Actor</th>
                    <th className="py-3 px-4">Change Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {auditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-500">
                        No administrative audit events recorded yet.
                      </td>
                    </tr>
                  ) : (
                    auditLogs.map((log) => (
                      <tr key={log.logId}>
                        <td className="py-3 px-4 whitespace-nowrap text-slate-600 tabular-nums">
                          {fmtDateTime(log.createdAt)}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{log.pharmacyName || log.pharmacyId}</div>
                          <div className="text-[10px] font-mono text-slate-500">{log.pharmacyId}</div>
                        </td>
                        <td className="py-3 px-4 font-semibold text-slate-800 capitalize">
                          {log.action.replace(/_/g, ' ')}
                        </td>
                        <td className="py-3 px-4 text-slate-700">{log.actorEmail || log.actorUid}</td>
                        <td className="py-3 px-4 text-slate-600">
                          {log.before?.subscriptionStatus || '—'} → <strong>{log.after?.subscriptionStatus || '—'}</strong>
                          {log.after?.planId ? ` · Plan: ${log.after.planId}` : ''}
                          {log.reason ? ` · Reason: ${log.reason}` : ''}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>

      {/* Selected Pharmacy Drawer / Modal */}
      {selectedId && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="Manage pharmacy subscription"
        >
          <div className="w-full max-w-2xl bg-white h-full overflow-y-auto shadow-2xl flex flex-col">
            <div className="p-5 border-b border-slate-200 flex items-start justify-between gap-3 sticky top-0 bg-white z-10">
              <div>
                <div className="flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-teal-700" />
                  <h2 className="text-base font-extrabold text-slate-900">
                    {detail?.pharmacy.name || 'Loading pharmacy...'}
                  </h2>
                </div>
                <p className="text-xs font-mono text-slate-500 mt-0.5">{selectedId}</p>
              </div>
              <button
                type="button"
                aria-label="Close panel"
                onClick={() => {
                  setSelectedId(null);
                  setDetail(null);
                }}
                className="p-2 rounded-xl hover:bg-slate-100 text-slate-500 min-w-[44px] min-h-[44px] flex items-center justify-center shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {detailLoading || !detail ? (
              <div className="p-8 text-center text-sm text-slate-500">Loading pharmacy details...</div>
            ) : (
              <div className="p-5 space-y-5 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-2.5 py-1 text-xs font-bold uppercase rounded-full border ${statusBadge(
                      detail.pharmacy.effectiveStatus
                    )}`}
                  >
                    {detail.pharmacy.effectiveStatus.replace('_', ' ')}
                  </span>
                  <span className="px-2.5 py-1 text-xs font-semibold rounded-full bg-slate-100 text-slate-800 border border-slate-200 capitalize">
                    Plan: {PLAN_CATALOG[detail.pharmacy.planId]?.name || detail.pharmacy.planId}
                  </span>
                  <span className="px-2.5 py-1 text-xs text-slate-600">
                    Owner: <strong>{detail.pharmacy.ownerEmail || detail.pharmacy.ownerUid}</strong>
                  </span>
                </div>

                {/* Sub-tabs */}
                <div className="flex items-center gap-1 border-b border-slate-200 overflow-x-auto no-scrollbar">
                  {[
                    { id: 'manage', label: 'Subscription Controls', icon: ShieldCheck },
                    { id: 'members', label: `Staff (${detail.members.length})`, icon: Users },
                    { id: 'history', label: `History (${detail.membershipHistory.length})`, icon: History },
                    { id: 'audit', label: `Audit (${detail.auditLogs.length})`, icon: FileText },
                  ].map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setDetailTab(item.id as any)}
                        className={`px-3 py-2 text-xs font-semibold flex items-center gap-1.5 border-b-2 transition ${
                          detailTab === item.id
                            ? 'border-slate-900 text-slate-900'
                            : 'border-transparent text-slate-500 hover:text-slate-800'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>

                {detailTab === 'manage' && (
                  <div className="space-y-5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Subscription Plan
                        </label>
                        <select
                          value={formPlan}
                          onChange={(e) => setFormPlan(e.target.value as SubscriptionPlanId)}
                          className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold"
                        >
                          <option value="trial">Free Trial (1 owner, 1 branch)</option>
                          <option value="starter">Starter — ₹299/mo (1 owner, 1 branch)</option>
                          <option value="professional">Professional — ₹499/mo (1 owner, 1 branch)</option>
                          <option value="enterprise">Enterprise — Custom (Unlimited)</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Payment Status
                        </label>
                        <select
                          value={formPaymentStatus}
                          onChange={(e) => setFormPaymentStatus(e.target.value as SubscriptionPaymentStatus)}
                          className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold"
                        >
                          <option value="trial">Trial</option>
                          <option value="pending">Pending</option>
                          <option value="paid">Paid</option>
                          <option value="complimentary">Complimentary</option>
                          <option value="overdue">Overdue</option>
                          <option value="refunded">Refunded</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Start Date
                        </label>
                        <input
                          type="date"
                          value={formStartDate}
                          onChange={(e) => setFormStartDate(e.target.value)}
                          className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Expiry Date
                        </label>
                        <input
                          type="date"
                          value={formExpiryDate}
                          onChange={(e) => setFormExpiryDate(e.target.value)}
                          className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Payment Amount (INR, optional)
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={formAmountInr}
                          onChange={(e) => setFormAmountInr(e.target.value)}
                          placeholder="e.g. 499.00"
                          className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Payment Reference (optional)
                        </label>
                        <input
                          type="text"
                          value={formPaymentRef}
                          onChange={(e) => setFormPaymentRef(e.target.value)}
                          placeholder="UPI / NEFT / Invoice ref"
                          className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Reason (visible on suspension/status history)
                      </label>
                      <input
                        type="text"
                        value={formReason}
                        onChange={(e) => setFormReason(e.target.value)}
                        placeholder="e.g. Payment verified via bank transfer"
                        className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Internal Administrative Notes (private to Platform Admins)
                      </label>
                      <textarea
                        rows={3}
                        value={formNotes}
                        onChange={(e) => setFormNotes(e.target.value)}
                        placeholder="Add verification notes, follow-ups, or billing exceptions..."
                        className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs"
                      />
                    </div>

                    {/* Quick Renewal Shortcuts */}
                    <div className="flex flex-wrap gap-2">
                      {[
                        { label: 'Renew +30 days', days: 30 },
                        { label: 'Renew +90 days', days: 90 },
                        { label: 'Renew +1 year', days: 365 },
                      ].map((opt) => (
                        <button
                          key={opt.days}
                          type="button"
                          disabled={mutating}
                          onClick={() =>
                            void applyAction('renew', {
                              expiryDate: addDaysIso(detail.pharmacy.membershipExpiresAt, opt.days),
                            })
                          }
                          className="px-3 py-1.5 bg-teal-50 hover:bg-teal-100 border border-teal-200 text-teal-800 text-xs font-semibold rounded-lg flex items-center gap-1"
                        >
                          <CalendarPlus className="w-3.5 h-3.5" />
                          <span>{opt.label}</span>
                        </button>
                      ))}
                    </div>

                    {/* Primary Admin Action Buttons */}
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-slate-100">
                      <button
                        type="button"
                        disabled={mutating}
                        onClick={() => void applyAction('activate')}
                        className="py-2.5 px-3 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 min-h-[42px]"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Activate</span>
                      </button>

                      <button
                        type="button"
                        disabled={mutating}
                        onClick={() => void applyAction('assign_plan')}
                        className="py-2.5 px-3 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 min-h-[42px]"
                      >
                        <ShieldCheck className="w-4 h-4" />
                        <span>Assign Plan</span>
                      </button>

                      <button
                        type="button"
                        disabled={mutating}
                        onClick={() => void applyAction('reactivate')}
                        className="py-2.5 px-3 bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 min-h-[42px]"
                      >
                        <PlayCircle className="w-4 h-4" />
                        <span>Reactivate</span>
                      </button>

                      <button
                        type="button"
                        disabled={mutating}
                        onClick={() => void applyAction('suspend')}
                        className="py-2.5 px-3 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 min-h-[42px]"
                      >
                        <PauseCircle className="w-4 h-4" />
                        <span>Suspend</span>
                      </button>

                      <button
                        type="button"
                        disabled={mutating}
                        onClick={() => void applyAction('deactivate')}
                        className="py-2.5 px-3 bg-rose-700 hover:bg-rose-800 disabled:opacity-50 text-white text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 min-h-[42px]"
                      >
                        <Ban className="w-4 h-4" />
                        <span>Deactivate</span>
                      </button>

                      <button
                        type="button"
                        disabled={mutating}
                        onClick={() => void applyAction('update_notes')}
                        className="py-2.5 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 min-h-[42px]"
                      >
                        <FileText className="w-4 h-4" />
                        <span>Save Notes</span>
                      </button>
                    </div>
                  </div>
                )}

                {detailTab === 'members' && (
                  <div className="divide-y divide-slate-100">
                    <p className="text-[11px] text-slate-500 pb-2">
                      Pharmacy owner workspace access is managed separately from SaaS billing.
                    </p>
                    {detail.members.length === 0 ? (
                      <p className="py-6 text-center text-xs text-slate-500">
                        No pharmacy owner membership records found for this pharmacy yet.
                      </p>
                    ) : (
                      detail.members.map((m) => (
                        <div key={m.id} className="py-2.5 flex items-center justify-between text-xs">
                          <div>
                            <div className="font-semibold text-slate-900">{m.email}</div>
                            <div className="text-[10px] font-mono text-slate-500">{m.uid}</div>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="capitalize font-semibold text-slate-700">{m.role}</span>
                            <span
                              className={`px-2 py-0.5 text-[10px] font-bold uppercase rounded-full ${
                                m.status === 'active'
                                  ? 'bg-emerald-50 text-emerald-800'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {m.status}
                            </span>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {detailTab === 'history' && (
                  <div className="space-y-2.5">
                    {detail.membershipHistory.length === 0 ? (
                      <p className="text-xs text-slate-500">No history events yet.</p>
                    ) : (
                      detail.membershipHistory.map((h) => (
                        <div key={h.eventId} className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs space-y-1">
                          <div className="flex items-center justify-between font-semibold text-slate-900">
                            <span className="capitalize">{h.action.replace('_', ' ')}</span>
                            <span className="text-[11px] text-slate-500 tabular-nums">
                              {fmtDateTime(h.createdAt)}
                            </span>
                          </div>
                          <div className="text-slate-700">
                            {h.previousStatus} → <strong>{h.newStatus}</strong> · Plan: {h.newPlanId || '—'} · Expires: {fmtDate(h.membershipExpiresAt)}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            By {h.actorEmail || h.actorUid}
                            {h.paymentReference ? ` · Ref: ${h.paymentReference}` : ''}
                            {h.reason ? ` · Reason: ${h.reason}` : ''}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {detailTab === 'audit' && (
                  <div className="space-y-2.5">
                    {detail.auditLogs.length === 0 ? (
                      <p className="text-xs text-slate-500">No audit entries for this pharmacy yet.</p>
                    ) : (
                      detail.auditLogs.map((a) => (
                        <div key={a.logId} className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs space-y-1">
                          <div className="flex items-center justify-between font-semibold text-slate-900">
                            <span className="capitalize">{a.action.replace(/_/g, ' ')}</span>
                            <span className="text-[11px] text-slate-500 tabular-nums">
                              {fmtDateTime(a.createdAt)}
                            </span>
                          </div>
                          <div className="text-slate-700">
                            {a.before?.subscriptionStatus || '—'} → <strong>{a.after?.subscriptionStatus || '—'}</strong>
                            {a.notes ? ` · Notes: ${a.notes}` : ''}
                          </div>
                          <div className="text-[11px] text-slate-500">Actor: {a.actorEmail || a.actorUid}</div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
