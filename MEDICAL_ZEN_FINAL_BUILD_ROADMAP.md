# Medical Zen — Final Build & Launch-Readiness Roadmap

**Baseline:** Restored semi-Spark / semi-Blaze snapshot (`2026-12-19T08:47:01.761534Z`)  
**Target Firebase Project:** `magnificent-handbook-15wls`  
**Named Firestore Database:** `ai-studio-remixremixmedica-e58a6c6c-7327-4ef7-8c05-31ef88cab16f`  
**Region:** `asia-northeast1`  
**Guiding Principle:** Fix build blockers and P0 security exposures first, lock down architecture & verification harnesses before commercial features, and never claim live/production readiness without automated + emulator + manual evidence.

> **Decision Gate Required Before Phase 1 Execution:** Confirm the target production backend commitment — **(A) Blaze Cloud Functions v2 (recommended: preserves existing 40-test transactional backend & strict `allow write: if false` rules)** vs **(B) Spark-only constraint** (which requires major redesign and cannot offer equivalent atomic server-side financial integrity without external privileged compute).

---

## Roadmap Overview (Dependency Order)

| Phase | Title | Priority | Prerequisite |
|---|---|---|---|
| **Phase 0** | Architecture Decision, Build Repair & Environment Verification | **P0** | **Local Complete** (live checks `UNVERIFIED`, emulator `BLOCKED`) |
| **Phase 1** | Express Security Hardening, Auth, AI Quota & Caching Security | **P0** | **Local Complete** (181/181 unit tests pass) |
| **Phase 2** | Dependency Security & Reproducible Builds | **P0** | Phase 0 |
| **Phase 3** | Emulator Test Harness Repair & Security Test Suite | **P1** | Phases 0, 1 |
| **Phase 4** | Branch Isolation, Rules Hardening & Subscription Enforcement | **P1** | **Local Complete** (Phase 1C & 1D Verified) |
| **Phase 5** | Public Share, Barcode & OCR Contract Unification | **P1** | Phases 1, 3 |
| **Phase 6** | Pagination, Query Scalability & Accurate Reporting / GST / Schedule H | **P1–P2** | Phase 4 |
| **Phase 7** | Privacy Hygiene, Error Redaction & Logout / Session Isolation | **P2** | **Pending** (Phase 1E Audit Gaps Flagged: `src/firebase.ts` PII in logs) |
| **Phase 8** | Legal, DPDP Act 2023 Compliance & Cloud Storage Exports | **P1** | **Pending** (Phase 1E Audit Gaps Flagged: Terms/Privacy routes & consent fields) |
| **Phase 9** | Automated Payment Gateway & SaaS Billing Lifecycle | **P1** | Phases 4, 8 |
| **Phase 10** | Platform Admin Scalability, Offline Read Policy & UX Polish | **P2** | Phases 6, 9 |
| **Phase 11** | Full Release Readiness, Staging Rehearsal & Production Cutover | **Gate** | Phases 0–10 |

---

## Phase 0 — Architecture Decision, Build Repair & Environment Verification

- **Status:** **COMPLETE (local codebase & builds)** — see `PHASE_0_IMPLEMENTATION_REPORT.md`. Live Firebase billing/deployment/rules/indexes remain **UNVERIFIED**; emulator tests remain **BLOCKED** (Java missing in container).
- **Objective:** Make the codebase compile cleanly, wire up the missing `logScanAuditEvent` export, include all omitted tests in `npm run test:unit`, align emulator DB IDs, audit dependencies, and document live Firebase facts (`UNVERIFIED` items).
- **Files Modified:**
  - `src/types/pharmacy.ts` (added `ScanAuditEventPayload`, `ScanStaffDecision`)
  - `src/services/store.tsx` (wired & exposed `logScanAudit` using `logScanAuditRemote`)
  - `src/services/medicineCatalogService.ts` (added `parsedPayload`, `verification`, `comparison` on `LookupResult` and `symbology`/`existingBatches` on `runMedicineIdentificationPipeline`)
  - `functions/src/index.ts` (exported `logScanAuditEvent` from `./operations`)
  - `package.json` (added all **10** omitted non-emulator unit-test files to `test:unit`, now covering all 30 unit-test files)
  - `scripts/run-emulator-tests.mjs` & `tests/firebase.emulator.test.ts` (fixed stale DB ID → `ai-studio-remixremixmedica-e58a6c6c-7327-4ef7-8c05-31ef88cab16f`)
- **Prerequisites:** User approval of Phase 0 + Spark/Blaze confirmation (Blaze Cloud Functions v2 approved as intended target; billing **not** enabled yet).
- **Risks:** Forgetting to deploy updated `functions/src/index.ts` leaves `logScanAuditEvent` unavailable in cloud even after local fix.
- **Acceptance Criteria:**
  - [x] `npm run lint` (`tsc --noEmit`) exits `0` with zero errors.
  - [x] `npm run build` succeeds (`vite build` + `esbuild server.ts`).
  - [x] `npm --prefix functions run build` succeeds and exports `logScanAuditEvent` (`function`).
  - [x] All **167/167** unit tests pass from `npm run test:unit` (30 files) + **40/40** from `npm --prefix functions test` (4 files).
  - [x] `npx eslint firestore.rules` exits `0` with zero errors.
  - [x] Zero remaining references to stale DB ID in code/config.
  - [ ] Live Firebase plan, deployed functions, live rules, and live indexes documented (still **UNVERIFIED** — requires Firebase Console / authenticated CLI check).
- **Automated Tests Verified:** Root `test:unit` (167/167), functions `test` (40/40), `tsc --noEmit`, `compile_applet`, `lint_applet`, `npx eslint firestore.rules`.
- **Blocked / Manual Verification Remaining:** `npm run test:emulator` is **BLOCKED** (`java` missing in container). Check Firebase Console (`magnificent-handbook-15wls`) for billing tier, deployed Cloud Functions in `asia-northeast1`, active rules/indexes version, and `GEMINI_API_KEY` secret/budget alerts.

---

## Phase 1 — Express Security Hardening, Auth & AI Cost Controls

- **Objective:** Close every P0 vulnerability in `server.ts`, `server/aiService.ts`, and `server/aiControls.ts` so no anonymous caller can invoke Gemini, scrape the 250k index, overwrite quotas, or crash Express.
- **Files / Modules Likely to Change:**
  - `server.ts` (add `app.disable('x-powered-by')`, `trust proxy`, security headers, `/i/**` `no-referrer`/`no-store`/`noindex`, per-route JSON body limits, centralized JSON error handler, `/api/*` 404 JSON catch-all, auth + membership middleware, per-IP/per-user rate limiting)
  - `server/auth.ts` (new: Firebase ID token verification using Google RS256 public keys / JWKS without requiring `firebase-admin` service accounts, email-verified check, tenant membership check)
  - `server/barcodeCache.ts` (new: bounded LRU cache, e.g. 2,000 entries + TTL)
  - `server/errorHandler.ts` (new: sanitized JSON error responses — never leak raw `err?.message` or stack traces)
  - `server/aiService.ts` (sanitize upstream errors, enforce authenticated `pharmacyId`, remove fallback error leaks)
  - `server/aiControls.ts` (fix `refundSlot` timestamp removal, reject invalid/missing `pharmacyId` instead of `'default_pharmacy'`, add per-user + global daily caps, prepare durable Firestore/persistent store interface)
  - `src/lib/aiApi.ts`, `src/services/medicineCatalogService.ts`, `src/components/scanner/*` (attach Bearer ID token on every `/api/*` call via shared `apiClient.ts`)
- **Prerequisites:** Phase 0.
- **Risks:** Breaking unauthenticated client fetches if any UI caller forgets to attach the Firebase ID token; Cloud Run restarts reset in-memory rate limits until backed by durable store.
- **Acceptance Criteria:**
  - All `/api/*` endpoints return `401` without valid verified Firebase ID token.
  - `POST /api/ai/controls` returns `403` for non-owners/non-admins.
  - Cross-tenant `pharmacyId` returns `403`.
  - Gemini barcode Search grounding passes through `aiControlsManager`.
  - Malformed JSON and oversized payloads return sanitized JSON `400`/`413` (no HTML stack traces).
  - `/i/*` responses include `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`.
  - `barcodeCache` never exceeds 2,000 entries.
- **Automated Tests Required:** `server/auth.test.ts`, `server/barcodeCache.test.ts`, `server/securityRegression.test.ts`, updated `server/aiControls.test.ts`.
- **Manual Verification Required:** Exercise barcode scan, photo OCR, voice search, catalogue assist, AI insights, and AI settings in browser while signed in; confirm anonymous `curl` requests return `401`.

---

## Phase 2 — Dependency Security & Reproducible Builds

- **Objective:** Remediate all 16 production vulnerabilities in `functions/` (`1 critical`, `4 high`, `11 moderate`) and establish deterministic supply-chain auditing for both root and `functions/`.
- **Files / Modules Likely to Change:**
  - `functions/package.json`, `functions/package-lock.json`
  - `functions/src/*.ts` (only if `zod` major upgrade requires schema compatibility adjustments)
  - Root `bun.lock` / CI workflow audit command
- **Prerequisites:** Phase 0.
- **Risks:** Upgrading `zod` from v3 to v4 in `functions/` is a breaking change — evaluate keeping patched latest v3 vs full v4 migration and test every callable schema thoroughly.
- **Acceptance Criteria:**
  - Zero `critical` or `high` vulnerabilities in `npm --prefix functions audit --omit=dev` (or documented upstream exception if none exists).
  - `functions` compiles and passes all tests cleanly.
  - Single documented root lockfile/audit command verified.
- **Automated Tests Required:** `npm --prefix functions test`, `npm --prefix functions run build`, `npm --prefix functions audit --omit=dev`, root unit tests & build.
- **Manual Verification Required:** Smoke-test key callable payloads against emulator once Phase 3 is ready.

---

## Phase 3 — Emulator Test Harness Repair & Security Test Suite

- **Objective:** Align the emulator harness to the real named database ID and build a comprehensive, isolated `demo-medicalzen` security & regression suite covering every rule and callable boundary.
- **Files / Modules Likely to Change:**
  - `scripts/run-emulator-tests.mjs` (fix stale DB ID → read from `firebase-applet-config.json` or match `ai-studio-remixremixmedica-e58a6c6c-7327-4ef7-8c05-31ef88cab16f`)
  - `tests/firebase.emulator.test.ts` (fix stale DB ID; guard strictly against non-demo project IDs)
  - `tests/p1.security.emulator.test.ts` (new: cross-tenant, role matrix, branch isolation, subscription expiry, share links, audit logs, trial abuse, storage rules)
  - `tests/emulatorTestHelpers.ts` (new: reusable isolated fixtures)
- **Prerequisites:** Phases 0, 1; JDK 21+ available in local/CI test runner.
- **Risks:** Container environment currently lacks Java — tests must run in a JDK-enabled runner/CI; never fall back to running against production.
- **Acceptance Criteria:**
  - Zero references to stale `ai-studio-medicalzen-b8f43809-898e-402c-bcd0-6612d15039ec` anywhere.
  - All emulator tests pass against `demo-medicalzen` with exact named DB ID.
  - Covers direct `get` AND collection `list` queries (not just writes).
- **Automated Tests Required:** `npm run test:emulator`.
- **Manual Verification Required:** Review test matrix output confirming negative tests genuinely fail when rules are violated.

---

## Phase 4 — Branch Isolation, Rules Hardening & Subscription Enforcement

- **Status:** **BRANCH ISOLATION REPAIRED (Phase 1C)** — `assertTxBranchAccess` and `assertMemberBranchAccess` updated in `functions/src/inventoryTransactions.ts` and `inventoryErp.ts` to reject null/omitted branch IDs for branch-restricted staff (`allowedBranchIds`). All 40 Cloud Functions tests and 181 unit tests passing.
- **Objective:** Eliminate cross-branch data leakage and write bypasses, tighten Firestore rule validations, and enforce subscription state consistently across backend and rules.
- **Files / Modules Likely to Change:**
  - `firestore.rules` (add `allowedBranchIds` checks on branch-scoped collections; tighten `membershipHistory` and `platformAuditLogs` field types/sizes; add `'expire'` action if applicable; evaluate read-only grace vs lock for expired/suspended pharmacies; address `users/{uid}` self-editable `activeRole`)
  - `functions/src/inventoryTransactions.ts` (fix `assertTxBranchAccess` so branch-restricted staff CANNOT bypass by passing null/empty `branchId`)
  - `functions/src/inventoryErp.ts` (audit `assertMemberBranchAccess` for identical null-branch edge cases)
  - `functions/src/operations.ts` (ensure all branch-scoped operations validate branch assignment)
  - `functions/src/pharmacyRegistration.ts` (server-side guard against unlimited trial creation per verified UID)
  - `storage.rules` (confirm alignment with named DB ID)
- **Prerequisites:** Phase 3 (emulator test suite ready to prove fixes).
- **Risks:** Restrictive Firestore queries require matching `where('branchId', ...)` constraints in client `subscribe*` calls (`src/services/repositories/*`) and composite indexes in `firestore.indexes.json` — otherwise legitimate branch staff receive `permission-denied` or missing-index errors!
- **Acceptance Criteria:**
  - Branch A-only staff cannot read Branch B docs via `get` or `list`.
  - Branch A-only staff cannot transact with `branchId: null` or `branchId: branchB`.
  - Expired/suspended pharmacies cannot mutate data and follow explicit documented read-access policy.
  - Invalid/oversized `membershipHistory` and `platformAuditLogs` creates are rejected.
  - Trial creation abuse blocked.
- **Automated Tests Required:** Phase 3 emulator suite (expanded with branch matrix + null-branch bypass + audit payload bounds + expired subscription tests) + `npx eslint firestore.rules`.
- **Manual Verification Required:** Sign in as Owner, Branch-A Pharmacist, Branch-A Cashier, and Expired Pharmacy Owner; verify POS, Inventory, Sales, Reports, and Billing screens.

---

## Phase 5 — Public Share, Barcode & OCR Contract Unification

- **Objective:** Secure public invoice sharing and remove the fragile divergence between Express and Cloud Functions barcode/OCR implementations.
- **Files / Modules Likely to Change:**
  - `functions/src/index.ts` (add rate limiting to `getSharedInvoice`; add `checkRateLimit` + `verifySubscriptionActive` to `rotateShareLink`; add `checkRateLimit` to `revokeShareLink`; bound `identifyFromPhoto` `imageBase64` size; unify model/schema with `server/aiService.ts`; replace placeholder Open Food Facts `User-Agent`; implement or remove unused `upcitemdbApiKey`)
  - `server/aiService.ts` & `server.ts` (align OCR response schema and model strategy)
  - `src/pages/PublicSharePage.tsx` (verify constant error copy for revoked/expired/invalid tokens)
- **Prerequisites:** Phases 1, 3.
- **Risks:** Changing OCR JSON shapes breaks `MedicineReviewModal.tsx` unless both sides update atomically.
- **Acceptance Criteria:**
  - `getSharedInvoice` rate-limits burst callers and never leaks full phone/address/notes/internal IDs.
  - Expired pharmacies cannot rotate share links (but can still revoke for security).
  - Unbounded base64 uploads rejected before calling Gemini.
  - Single canonical OCR/barcode schema verified by contract tests.
- **Automated Tests Required:** Unit tests for share rate limiting, token masking, OCR payload bounds, and schema validation; emulator tests for `/i/:token`.
- **Manual Verification Required:** Create, view, rotate, expire, and revoke a shared invoice link; verify privacy headers via browser DevTools Network tab.

---

## Phase 6 — Pagination, Query Scalability & Accurate Reporting / GST / Schedule H

- **Objective:** Eliminate silent query truncation (`limit(250/300/500)`) so pharmacy reports, GST tax summaries, Schedule H statutory registers, and stock alerts are 100% accurate beyond starter volumes.
- **Files / Modules Likely to Change:**
  - `src/services/repositories/salesRepository.ts`, `purchaseRepository.ts`, `inventoryRepository.ts`, `expenseRepository.ts`, `auditRepository.ts` (add cursor-based pagination, date-range queries, and truncation warnings/banners if ever capped)
  - `src/services/store.tsx` (reduce eager 24-listener load to route-scoped/lazy subscriptions where appropriate)
  - `src/pages/ReportsPage.tsx`, `SalesPage.tsx`, `PurchasesPage.tsx`, `InventoryPage.tsx`, `AlertsPage.tsx`, `src/components/reports/ScheduleHRegisterPanel.tsx`
  - `firestore.indexes.json` (add composite indexes for date-range & branch-scoped paginated queries)
  - `functions/src/index.ts` (`dailyExpiryDigest`: paginate pharmacies and batch sweeps)
- **Prerequisites:** Phase 4 (branch-scoped queries finalized).
- **Risks:** Firestore composite index deployment delay; increased query complexity.
- **Acceptance Criteria:**
  - Zero silent truncation in reports, GST export, Schedule H register, or stock alerts.
  - Paginated UI for Sales, Purchases, Inventory, Customers, Suppliers, Audit Logs.
  - `dailyExpiryDigest` processes >1,000 pharmacies/batches safely with checkpointing/pagination.
- **Automated Tests Required:** Domain aggregation tests with >1,000 synthetic records; emulator query/index tests.
- **Manual Verification Required:** Seed 600+ products/batches/sales in emulator; verify pagination and exact GST/Schedule H totals match expected sums.

---

## Phase 7 — Privacy Hygiene, Error Redaction & Logout / Session Isolation

- **Objective:** Stop leaking PII in client/server logs and cleanly clear pharmacy/branch session state on sign-out for shared counter devices.
- **Files / Modules Likely to Change:**
  - `src/firebase.ts` (`handleFirestoreError` — strip email/userId/providerInfo from `console.error` and thrown Error JSON)
  - `src/services/repositories/firestoreUtils.ts` (`buildSyncError` — same PII redaction)
  - `src/services/firebaseAuth.tsx` (`signOut()` — clear `mz_selected_pharmacy_id` and `mz_selected_branch_id`)
  - `src/services/store.tsx` (reset in-memory state cleanly on user change/sign-out)
  - `src/services/legacySessionMigration.ts` (add tests + safe error handling)
- **Prerequisites:** Phase 0.
- **Risks:** Slightly less verbose debug errors in console (mitigate with opaque error codes + operation names).
- **Acceptance Criteria:**
  - Zero email/UID/providerInfo/tokens printed in `console.error` or thrown Error messages.
  - Switching users on the same browser tab clears prior pharmacy/branch selection immediately.
- **Automated Tests Required:** Updated `firestoreUtils.test.ts`, new logout-cleanup unit test, `legacySessionMigration.test.ts`.
- **Manual Verification Required:** Sign in as User A (select Branch 2), sign out, sign in as User B; confirm zero leftover state or console PII.

---

## Phase 8 — Legal, DPDP Act 2023 Compliance & Cloud Storage Exports

- **Objective:** Meet Indian regulatory expectations for pharmacy SaaS storing customer names, phones, and Schedule H prescription references.
- **Files / Modules Likely to Change:**
  - `src/pages/PrivacyPolicyPage.tsx`, `src/pages/TermsOfServicePage.tsx` (new public routes in `src/App.tsx`)
  - `src/components/auth/PharmacyOnboarding.tsx` & `AuthGate.tsx` (explicit consent acceptance timestamp recorded)
  - `functions/src/exports.ts` (new: owner-only pharmacy JSON/CSV data export writer into `/exports/{pharmacyId}/...`, or explicit documented removal of unused `storage.rules` path)
  - Account/pharmacy offboarding & data-retention workflow docs
- **Prerequisites:** Phase 7.
- **Risks:** Legal copy must be reviewed by qualified counsel before commercial launch.
- **Acceptance Criteria:**
  - Public Privacy Policy & Terms routes live and linked from Auth/Footer/Settings.
  - Consent version + timestamp stored on onboarding.
  - Documented DPDP data-export, correction, and deletion SOP (implemented via Owner Export or verified support SLA).
- **Automated Tests Required:** Route rendering tests; Storage rules emulator test for `/exports/{pharmacyId}/**` (owner allowed, pharmacist/cashier/other tenant denied).
- **Manual Verification Required:** Review legal links, consent checkbox flow, and exported archive completeness.

---

## Phase 9 — Automated Payment Gateway & SaaS Billing Lifecycle

- **Objective:** Enable paying pharmacies to subscribe, renew, upgrade, and receive GST invoices automatically without manual email activation (preserving Platform Admin override controls).
- **Files / Modules Likely to Change:**
  - `functions/src/billing.ts` (new: Razorpay order/subscription creation, HMAC-SHA256 webhook verification with replay/idempotency protection, automatic activation/renewal/grace-period handling, `membershipHistory` + `platformAuditLogs` writes)
  - `src/pages/BillingPage.tsx` (self-serve checkout + GST invoice download + grace-period banner)
  - `src/domain/subscription.ts` (add `grace_period`, webhook transition tests)
  - `.env.example` / Firebase Secrets (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` — never in client/git)
- **Prerequisites:** Phases 4, 8.
- **Risks:** Double-activation on webhook retry, spoofed webhook requests, tax compliance for SaaS invoices.
- **Acceptance Criteria:**
  - Server verifies every webhook signature via HMAC-SHA256 on raw body.
  - Idempotent event processing prevents double renewals.
  - Client cannot mark itself `active` or `paid`.
  - Grace period & dunning notices clearly communicated before lockout.
- **Automated Tests Required:** Webhook signature verification, replay/idempotency, upgrade/downgrade, expiry, and failure-path unit tests.
- **Manual Verification Required:** Complete end-to-end Razorpay **Test Mode** checkout, renewal, failed payment, refund, and admin override.

---

## Phase 10 — Platform Admin Scalability, Offline Read Policy & UX Polish

- **Objective:** Prepare the Platform Admin console and field UX for multi-hundred pharmacy scale.
- **Files / Modules Likely to Change:**
  - `functions/src/platformAdmin.ts` (paginated `adminListPharmacies`, summary counters doc per pharmacy/platform instead of full scans, remove direct client write fallbacks once Blaze deployment is confirmed)
  - `src/services/repositories/adminRepository.ts` (remove `isFunctionUnavailableError` write fallback in production once Cloud Functions are mandatory)
  - `src/firebase.ts` (optional `persistentLocalCache` for read-only resilience — keep financial writes strictly online-only)
  - `src/i18n/` (complete Hindi/English review of new screens)
  - `PROJECT_REVIEW_REPORT.md` (update or archive stale pre-Stage-14 doc)
- **Prerequisites:** Phases 6, 9.
- **Risks:** Multi-tab IndexedDB lock edge cases on shared browser profiles if offline persistence is enabled carelessly (use `persistentMultipleTabManager`).
- **Acceptance Criteria:**
  - Admin console loads smoothly with 1,000+ synthetic pharmacies without full-collection scans.
  - Offline banner remains crystal clear; zero silent failed/queued sales.
  - Printer hardware smoke test documented (USB/Bluetooth/Serial/80mm/A4).
- **Automated Tests Required:** Admin pagination & counter accuracy tests; i18n key parity test.
- **Manual Verification Required:** Thermal printer test slip & invoice print; Hindi/English toggle walk-through; flaky-network disconnect/reconnect check.

---

## Phase 11 — Full Release Readiness, Staging Rehearsal & Production Cutover

- **Objective:** Final objective GO/NO-GO gate before onboarding real paying pharmacies.
- **Checklist / Acceptance Criteria:**
  - [ ] Zero P0 or P1 open findings.
  - [ ] `npm run lint`, `npm run build`, `npm --prefix functions run build`, `npm run test:unit`, `npm --prefix functions test`, `npm run test:emulator`, and `npx eslint firestore.rules` ALL pass with saved logs.
  - [ ] Dependency audit clean (0 critical/high in root & `functions/`).
  - [ ] Firebase Console verified: Blaze budget alerts configured, `firestore.rules` + `storage.rules` + `firestore.indexes.json` + Cloud Functions deployed to `asia-northeast1` (`magnificent-handbook-15wls`).
  - [ ] App Check enforcement plan tested (`FUNCTIONS_ENFORCE_APPCHECK=true`) in staging before production flip.
  - [ ] Automated Firestore export backups scheduled + **tested restore drill** into a disposable project.
  - [ ] Monitoring & alerting active (5xx rate, Gemini quota/spend alerts, `dailyExpiryDigest` failure alert, webhook failure alert).
  - [ ] Incident response, rollback, and support runbooks written.
  - [ ] Legal counsel sign-off on Privacy Policy, Terms, and DPDP compliance.
- **Automated Tests Required:** Full CI matrix above.
- **Manual Verification Required:** End-to-end staging smoke test across Owner, Pharmacist (Branch A), Cashier (Branch A), Unverified User, Platform Admin, and Public `/i/:token` viewer using isolated test data only.
