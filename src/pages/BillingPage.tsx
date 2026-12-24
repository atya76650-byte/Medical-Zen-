import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CreditCard,
  ShieldAlert,
  CheckCircle2,
  Clock,
  Calendar,
  LogOut,
  ArrowLeft,
  RefreshCw,
  Mail,
  History,
  Check,
  Store,
} from 'lucide-react';
import { usePharmacy } from '../services/store.tsx';
import { useFirebaseAuth } from '../services/firebaseAuth.tsx';
import {
  PLAN_CATALOG,
  getSubscriptionBlockCopy,
  type EffectiveSubscriptionStatus,
  type SubscriptionPlanId,
} from '../domain/subscription.ts';
import {
  getPharmacySubscriptionStatusRemote,
  type PharmacySubscriptionStatusResponse,
} from '../services/repositories/adminRepository.ts';

function statusBadgeStyle(status: EffectiveSubscriptionStatus): string {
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

function formatDateDisplay(iso: string | null | undefined): string {
  if (!iso) return 'Not set';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Not set';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatInrFromPaise(paise: number | null | undefined): string {
  if (typeof paise !== 'number') return '—';
  return `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
}

export const BillingPage: React.FC<{ blocked?: boolean }> = ({ blocked = false }) => {
  const navigate = useNavigate();
  const {
    currentPharmacy,
    pharmacies,
    switchPharmacy,
    currentRole,
    subscriptionAccess,
    isDemoMode,
  } = usePharmacy();
  const { firebaseUser, signOut } = useFirebaseAuth();

  const [details, setDetails] = useState<PharmacySubscriptionStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDetails = async () => {
    if (!currentPharmacy || isDemoMode) return;
    setLoading(true);
    setError(null);
    try {
      const res = await getPharmacySubscriptionStatusRemote(currentPharmacy.pharmacyId);
      setDetails(res);
    } catch (err: any) {
      setError(err?.message || 'Unable to load latest subscription history right now.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDetails();
  }, [
    currentPharmacy?.pharmacyId,
    currentPharmacy?.subscriptionStatus,
    currentPharmacy?.planId,
    currentPharmacy?.membershipExpiresAt,
    currentPharmacy?.trialEndsAt,
    currentPharmacy?.updatedAt,
    isDemoMode,
  ]);

  // Live store subscriptionAccess reflects real-time Firestore pharmacy listener updates immediately
  const effectiveStatus = currentPharmacy
    ? subscriptionAccess.effectiveStatus
    : details?.effectiveStatus || subscriptionAccess.effectiveStatus;
  const activePlanId: SubscriptionPlanId = currentPharmacy
    ? subscriptionAccess.planId
    : details?.planId || subscriptionAccess.planId;
  const activePlan = PLAN_CATALOG[activePlanId];
  const isOperational = currentPharmacy
    ? subscriptionAccess.isOperational
    : details?.isOperational ?? subscriptionAccess.isOperational;
  const blockCopy = !isOperational ? getSubscriptionBlockCopy(subscriptionAccess.blockReason) : null;

  const paidPlans: SubscriptionPlanId[] = ['starter', 'professional', 'enterprise'];

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {!blocked && (
              <button
                type="button"
                onClick={() => navigate('/')}
                className="px-3 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-xl flex items-center gap-1.5 min-h-[44px] shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>{isOperational ? 'Back to Home' : 'View Records (Read-Only)'}</span>
              </button>
            )}
            <div>
              <h1 className="text-xl font-extrabold text-slate-900 tracking-tight flex items-center gap-2">
                <CreditCard className="w-5 h-5 text-teal-700" />
                <span>Subscription &amp; Billing</span>
              </h1>
              <p className="text-xs text-slate-500">
                SaaS plan entitlements are separate from your pharmacy owner account ({currentRole || 'owner'}).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {pharmacies.length > 1 && currentPharmacy && (
              <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-xl px-2.5 py-1.5 min-h-[44px]">
                <Store className="w-3.5 h-3.5 text-slate-400" />
                <select
                  aria-label="Switch pharmacy"
                  value={currentPharmacy.pharmacyId}
                  onChange={(e) => switchPharmacy(e.target.value)}
                  className="text-xs font-semibold text-slate-700 bg-transparent focus:outline-none"
                >
                  {pharmacies.map((p) => (
                    <option key={p.pharmacyId} value={p.pharmacyId}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              onClick={() => void loadDetails()}
              disabled={loading || isDemoMode}
              className="px-3 py-2 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold rounded-xl flex items-center gap-1.5 min-h-[44px]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>

            {blocked && (
              <button
                type="button"
                onClick={() => void signOut()}
                className="px-3 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 min-h-[44px]"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            )}
          </div>
        </div>

        {/* Status Banner when non-operational */}
        {blockCopy && (
          <div
            role="alert"
            className="bg-white border border-rose-200 rounded-2xl p-5 shadow-xs flex flex-col sm:flex-row sm:items-start gap-4"
          >
            <div className="w-11 h-11 rounded-xl bg-rose-50 text-rose-600 border border-rose-200 flex items-center justify-center shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div className="space-y-1.5 flex-1">
              <h2 className="text-base font-bold text-slate-900">{blockCopy.title}</h2>
              <p className="text-xs text-slate-600 leading-relaxed">{blockCopy.description}</p>
              {(details?.suspendedReason || currentPharmacy?.suspendedReason) && (
                <p className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-100 rounded-lg px-3 py-1.5 inline-block mt-1">
                  Reason: {details?.suspendedReason || currentPharmacy?.suspendedReason}
                </p>
              )}
              <p className="text-[11px] text-slate-500 pt-1">
                Signed in as <strong>{firebaseUser?.email}</strong>. Your authentication account stays active and all pharmacy records remain preserved.
              </p>
            </div>
          </div>
        )}

        {/* Current Subscription Card */}
        {currentPharmacy && (
          <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {currentPharmacy.name}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2.5">
                  <h2 className="text-2xl font-extrabold text-slate-900">{activePlan.name}</h2>
                  <span
                    className={`px-2.5 py-0.5 text-xs font-bold uppercase tracking-wider rounded-full border ${statusBadgeStyle(
                      effectiveStatus
                    )}`}
                  >
                    {effectiveStatus.replace('_', ' ')}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Pharmacy ID: <code className="font-mono text-slate-700">{currentPharmacy.pharmacyId}</code>
                </p>
              </div>

              <div className="text-left sm:text-right">
                <div className="text-xs text-slate-500 font-medium">Payment Status</div>
                <div className="text-sm font-bold text-slate-900 capitalize mt-0.5">
                  {(details?.paymentStatus || currentPharmacy.paymentStatus || 'trial').replace('_', ' ')}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
              <div className="bg-slate-50 rounded-xl p-3.5 border border-slate-200/80">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                  <Calendar className="w-3.5 h-3.5 text-teal-700" />
                  <span>Start Date</span>
                </div>
                <div className="text-sm font-bold text-slate-900 mt-1 tabular-nums">
                  {formatDateDisplay(details?.membershipStartAt || currentPharmacy.membershipStartAt || currentPharmacy.createdAt)}
                </div>
              </div>

              <div className="bg-slate-50 rounded-xl p-3.5 border border-slate-200/80">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                  <Clock className="w-3.5 h-3.5 text-teal-700" />
                  <span>Expiry Date</span>
                </div>
                <div className="text-sm font-bold text-slate-900 mt-1 tabular-nums">
                  {formatDateDisplay(details?.membershipExpiresAt || subscriptionAccess.expiresAtIso)}
                </div>
              </div>

              <div className="bg-slate-50 rounded-xl p-3.5 border border-slate-200/80">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                  <CheckCircle2 className="w-3.5 h-3.5 text-teal-700" />
                  <span>Account &amp; Branch Limit</span>
                </div>
                <div className="text-sm font-bold text-slate-900 mt-1">
                  Single Owner ·{' '}
                  {activePlan.maxBranches === null ? 'Unlimited branches' : `${activePlan.maxBranches} branch`}
                </div>
              </div>
            </div>

            <div className="bg-teal-50 border border-teal-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-xs text-teal-900">
                <Mail className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold">Need activation, plan upgrade, or renewal?</div>
                  <p className="text-teal-800 mt-0.5">
                    Subscriptions are activated strictly by Medical Zen Platform Administration after verification. Quote your Pharmacy ID{' '}
                    <code className="font-mono font-bold">{currentPharmacy.pharmacyId}</code> when contacting{' '}
                    <span className="font-semibold">billing@medicalzen.in</span>.
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Plan Comparison */}
        <div className="space-y-3">
          <h2 className="text-base font-bold text-slate-900">Available Subscription Plans</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {paidPlans.map((planKey) => {
              const plan = PLAN_CATALOG[planKey];
              const isCurrent = activePlanId === planKey && effectiveStatus === 'active';
              return (
                <div
                  key={planKey}
                  className={`bg-white rounded-2xl p-5 border flex flex-col justify-between space-y-4 ${
                    isCurrent
                      ? 'border-teal-600 ring-2 ring-teal-600/20 shadow-sm'
                      : 'border-slate-200'
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-base font-bold text-slate-900">{plan.name}</h3>
                      {isCurrent && (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-teal-100 text-teal-800">
                          Current
                        </span>
                      )}
                    </div>
                    <div className="flex items-baseline gap-1">
                      <span className="text-2xl font-extrabold text-slate-900 tabular-nums">
                        {plan.priceMonthlyInr !== null ? `₹${plan.priceMonthlyInr}` : 'Custom'}
                      </span>
                      {plan.priceMonthlyInr !== null && (
                        <span className="text-xs text-slate-500">/ month</span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500">{plan.tagline}</p>
                    <ul className="space-y-1.5 text-xs text-slate-700 pt-2 border-t border-slate-100">
                      {plan.features.map((feat) => (
                        <li key={feat} className="flex items-start gap-2">
                          <Check className="w-3.5 h-3.5 text-teal-600 shrink-0 mt-0.5" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="pt-2 text-[11px] text-slate-500 font-medium border-t border-slate-100">
                    {isCurrent
                      ? 'Active on this pharmacy.'
                      : 'Request this plan through billing@medicalzen.in — only platform admins can activate plans.'}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Subscription & Payment History (Owners only) */}
        {currentRole === 'owner' && !isDemoMode && (
          <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
            <div className="flex items-center gap-2 font-bold text-sm text-slate-900">
              <History className="w-4 h-4 text-teal-700" />
              <span>Membership &amp; Renewal History</span>
            </div>

            {error && (
              <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3">
                {error}
              </p>
            )}

            {!loading && (!details?.history || details.history.length === 0) ? (
              <p className="text-xs text-slate-500">
                No subscription activation or renewal events recorded yet.
              </p>
            ) : (
              <>
                <div className="md:hidden divide-y divide-slate-100">
                  {(details?.history || []).map((h) => (
                    <div key={h.eventId} className="py-3 space-y-1 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-900 capitalize">
                          {h.action.replace('_', ' ')} · {h.newPlanId || '—'}
                        </span>
                        <span className="font-bold tabular-nums text-slate-800">
                          {formatInrFromPaise(h.paymentAmountPaise)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                        <span className="capitalize">
                          Status: {h.newStatus.replace('_', ' ')}
                        </span>
                        <span className="tabular-nums">{formatDateDisplay(h.createdAt)}</span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                        <span className="tabular-nums">
                          Expires: {formatDateDisplay(h.membershipExpiresAt)}
                        </span>
                        {h.paymentReference && (
                          <span className="font-mono text-slate-600">{h.paymentReference}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 uppercase text-[10px]">
                        <th className="py-2 pr-3">Date</th>
                        <th className="py-2 pr-3">Action</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 pr-3">Plan</th>
                        <th className="py-2 pr-3">Amount</th>
                        <th className="py-2 pr-3">Expiry</th>
                        <th className="py-2">Reference</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(details?.history || []).map((h) => (
                        <tr key={h.eventId}>
                          <td className="py-2.5 pr-3 whitespace-nowrap text-slate-700 tabular-nums">
                            {formatDateDisplay(h.createdAt)}
                          </td>
                          <td className="py-2.5 pr-3 font-semibold text-slate-900 capitalize">
                            {h.action.replace('_', ' ')}
                          </td>
                          <td className="py-2.5 pr-3 capitalize text-slate-700">
                            {h.newStatus.replace('_', ' ')}
                          </td>
                          <td className="py-2.5 pr-3 capitalize text-slate-700">
                            {h.newPlanId || '—'}
                          </td>
                          <td className="py-2.5 pr-3 tabular-nums text-slate-700">
                            {formatInrFromPaise(h.paymentAmountPaise)}
                          </td>
                          <td className="py-2.5 pr-3 whitespace-nowrap tabular-nums text-slate-700">
                            {formatDateDisplay(h.membershipExpiresAt)}
                          </td>
                          <td className="py-2.5 text-slate-600 font-mono">
                            {h.paymentReference || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
