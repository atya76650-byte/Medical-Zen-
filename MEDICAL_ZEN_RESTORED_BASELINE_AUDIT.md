# Medical Zen — Restored Baseline Audit

**Audit Type:** Strictly Read-Only Baseline Inspection & Launch-Readiness Assessment  
**Snapshot Context:** Restored semi-Spark / semi-Blaze baseline (snapshot timestamp `2026-12-19T08:47:01.761534Z`)  
**Target Firebase Project ID:** `magnificent-handbook-15wls`  
**Target Named Firestore Database:** `ai-studio-remixremixmedica-e58a6c6c-7327-4ef7-8c05-31ef88cab16f`  
**Functions / Runtime Region:** `asia-northeast1`  
**Emulator Project ID:** `demo-medicalzen`  
**Overall Launch Readiness Decision:** **NO-GO (Critical Security, Build, and Operational Blockers)**

> **Note on Verification Honesty:** No production Firebase project queries, Cloud Function deployments, rule deployments, or live billing lookups were performed. Source files in `functions/`, `firestore.rules`, `storage.rules`, and `firestore.indexes.json` do **not** prove what is deployed in production. Any live cloud/billing/deployment state is explicitly marked **`UNVERIFIED`**. Zero secrets, API keys, tokens, or private credentials are printed in this report.

---

## 1. Executive Summary

The restored Medical Zen repository is a **hybrid (semi-Spark / semi-Blaze) architecture** combining:
1. A **React 19 + TypeScript + Vite 8 SPA** (`src/`) with PWA support (`vite-plugin-pwa`).
2. A **Node.js + Express 4 full-stack server** (`server.ts`, `server/`) running **without** `firebase-admin`, serving the built SPA, hosting a 253,973+ Indian medicine gzipped CSV reference index (`server-data/indian_medicines_250k.csv.gz`), performing external barcode lookups, and calling Gemini AI APIs (`gemini-4-hydrogen`, `gemini-3.5-transcribe`).
3. A **Firebase Cloud Functions v2 codebase** (`functions/src/`, using `firebase-admin` ^12.7.0, requiring **Blaze** to deploy/run in cloud) that owns **all** authoritative writes to pharmacy business collections (`products`, `batches`, `purchases`, `sales`, `stockMovements`, `inventoryAdjustments`, `stockTransfers`, `customers`, `customerLedger`, `customerPayments`, `suppliers`, `supplierLedger`, `supplierPayments`, `returns`, `heldBills`, `operatingExpenses`, `invitations`, `branches`, `auditLogs`, `settings`).
4. **Strict Firestore Security Rules** (`firestore.rules`, 787 lines) that deny direct client writes to all business collections (`allow write: if false`) while permitting **two Spark-compatible client write flows**: (a) initial trial pharmacy + canonical owner membership + initial settings creation in an atomic batch, and (b) platform super-admin subscription/history/platform-audit updates.

**Critical baseline realities verified right now:**
- **TypeScript build is currently broken (`npm run lint` / `tsc --noEmit` fails with 10 errors)** due to missing `ScanAuditEventPayload`, `ScanStaffDecision`, `logScanAudit`, and `LookupResult` fields across `MedicineReviewModal.tsx`, `inventoryRepository.ts`, `types/pharmacy.ts`, `store.tsx`, and `medicineCatalogService.ts`.
- **Previous P0 Express hardening and P1-B emulator tests do NOT exist in this restored snapshot.** Every `/api/*` endpoint in `server.ts` is completely **unauthenticated** and **unrate-limited**, including `POST /api/ai/controls` (anonymous quota manipulation) and Gemini-backed barcode/OCR/voice/insights endpoints.
- **Branch-level isolation is incomplete** both in `firestore.rules` (zero `allowedBranchIds` checks) and in `functions/src/inventoryTransactions.ts:321` (`assertTxBranchAccess` returns early when `branchId` is null/omitted).
- **Automated unit tests are strong** (`128/128` root unit tests + `21/21` omitted root/function domain tests + `40/40` functions unit tests = **189 passing tests**), **but** Firebase Emulator tests cannot execute here (`java: not found`) **and** both `scripts/run-emulator-tests.mjs:5` and `tests/firebase.emulator.test.ts:54` hardcode a **stale, wrong database ID** (`ai-studio-medicalzen-b8f43809-898e-402c-bcd0-6612d15039ec`).
- **`functions/` has 16 production npm audit vulnerabilities** (`1 critical`, `4 high`, `11 moderate`), including `websocket-driver <=0.8.2` (critical), `ws`, `body-parser`, `node-forge`, and `zod <4.6.6`.

---

## 2. Actual Restored Architecture Diagram & Description

```text
+-----------------------------------------------------------------------+
|  Browser (React 19 + TypeScript + Vite 8 + Tailwind + vite-plugin-pwa)|
|  - Memory-only Firestore cache (no IndexedDB persistence enabled)     |
|  - Firebase Auth (Email/Password + Google popup/redirect)             |
|  - Direct Firestore reads via onSnapshot (up to 24 listeners/owner)   |
|  - Direct Firestore client writes ONLY for:                           |
|      * users/{uid} arrival profile                                    |
|      * user_medicines/{id} personal cabinet                           |
|      * Initial pharmacy/owner-membership/settings (fallback)          |
|      * Platform admin subscription updates (fallback)                 |
+-------------+--------------------------+------------------------------+
              |                          |
   HTTPS /api/* (NO AUTH!)        httpsCallable (asia-northeast1)
              |                          |
              v                          v
+-----------------------------+   +-------------------------------------+
| Express 4 Server (server.ts)|   | Cloud Functions v2 (functions/src/) |
| - NO firebase-admin         |   | - Uses firebase-admin ^12.7.0       |
| - NO auth / rate limiting   |   | - Requires Blaze plan to run in GCP |
| - 250k CSV.gz in-memory idx |   | - Authoritative transactions for:   |
| - Barcode lookup + Gemini   |   |   POS, Purchases, ERP, Returns,     |
| - Photo OCR / Voice / AI    |   |   Ledgers, Expenses, Catalogue,     |
|   (gemini-4-hydrogen,       |   |   Staff, Branches, Admin, Share     |
|    gemini-3.5-transcribe)   |   | - Legacy identifyFromPhoto uses     |
| - JSON file ai-controls.json|   |   gemini-2.5-flash                  |
|   (ephemeral on Cloud Run)  |   | - DEPLOYMENT STATUS: UNVERIFIED     |
+-------------+---------------+   +------------------+------------------+
              |                                      |
              | (external APIs)                      | (Admin SDK)
              v                                      v
+-----------------------------+   +-------------------------------------+
| OpenFDA / OpenFoodFacts /   |   | Firebase Project:                   |
| OpenProducts / OpenBeauty / |   |   magnificent-handbook-15wls        |
| UPCitemDB / Gemini API      |   | Named Firestore DB:                 |
|                             |   |   ai-studio-remixremixmedica-       |
|                             |   |   e58a6c6c-7327-4ef7-8c05-          |
|                             |   |   31ef88cab16f                      |
|                             |   | Firebase Auth + Cloud Storage       |
|                             |   | LIVE RULES/INDEXES: UNVERIFIED      |
+-----------------------------+   +-------------------------------------+
```

### Key Architectural Reality
- **Root dependencies (`package.json`)**: `react: ^19.0.1`, `react-router-dom: ^7.18.4`, `vite: ^8.3.0`, `express: ^4.21.2`, `firebase: ^13.4.0`, `@google/genai: ^2.4.0`, `zod: ^4.6.7`, `typescript: ^7.0.2`. Root uses `bun.lock` (no `package-lock.json`).
- **Functions dependencies (`functions/package.json`)**: `node: 20`, `firebase-admin: ^12.7.0`, `firebase-functions: ^5.1.1`, `@google/genai: ^2.4.0`, `zod: ^3.24.2`, `typescript: ^5.4.5`. Functions uses `functions/package-lock.json`.
- **Dual AI/Barcode Execution Paths**: Both Express (`server.ts` / `server/aiService.ts`) and Cloud Functions (`functions/src/index.ts`) implement barcode lookup and photo OCR with **different models, schemas, quotas, and auth controls**.
- **No `firebase-admin` in root**: Verified via grep across `server.ts`, `server/`, `src/`, and `package.json` (`NONE`).

---

## 3. Repository & Snapshot Baseline Check

| Check | Status | Verified Evidence |
|---|---|---|
| Snapshot includes `server/auth.ts`, `errorHandler.ts`, `barcodeCache.ts` | Absent (Reverted) | Only `aiControls.ts`, `aiControls.test.ts`, `aiService.ts`, `medicineIndex.ts`, `medicineIndex.test.ts` exist in `server/`. |
| Snapshot includes P1-B emulator files | Absent (Reverted) | Only `tests/firebase.emulator.test.ts` exists in `tests/`. |
| `firebase-applet-config.json` | Present | Matches `magnificent-handbook-15wls` and `ai-studio-remixremixmedica-e58a6c6c-7327-4ef7-8c05-31ef88cab16f`. |
| `firebase.json` | Present | Targets exact named database ID `ai-studio-remixremixmedica-e58a6c6c-7327-4ef7-8c05-31ef88cab16f`, `nodejs20` functions, CSP/security headers for Hosting. |
| `.firebaserc` | Present | Default project `magnificent-handbook-15wls`. |
| `server-data/indian_medicines_250k.csv.gz` | Present | ~6.56 MB compressed reference dataset. |
| `server-data/ai-controls.json` | Present | 1,522 B local file storing AI control policies/usage. |
| Root `package-lock.json` | Missing | Only `bun.lock` exists (`npm audit` fails with `ENOLOCK`). |
| `functions/package-lock.json` | Present | 16 production vulnerabilities reported by `npm --prefix functions audit --omit=dev`. |
| `docs/` | Present | `branch-migration.md`, `catalogue-migration.md`. |
| `PROJECT_REVIEW_REPORT.md` | Present (Stale) | Pre-dates Stages 14–16 and restored regressions; claims 11 tests only. Not trusted for current status. |

---

## 4. Answers to the 10 Spark / Blaze Feasibility Questions

| # | Question | Verified Answer |
|---|---|---|
| 1 | Which features currently require Firebase Blaze (Cloud Functions v2 / Scheduler / Secrets)? | **All authoritative mutations** (`createPharmacy` primary path, `inviteStaff`, `claimInvitations`, `changeMemberRole`, `removeMember`, `updatePharmacy`, `upsertProduct`, `linkBarcode`, `lookupBarcode`, `identifyFromPhoto`, `postPurchase`, `postSale`, `cancelSale`, `changeBatchStatus`, `revokeShareLink`, `rotateShareLink`, `getSharedInvoice`, `verifyDatabaseRoundTrip`, `searchMedicines`, `addFromCatalogue`, `createManualMedicine`, `bulkImportPharmacyProducts`, `savePurchaseDraft`, `upsertBranch`, `updatePharmacySettings`, `upsertCustomer`, `recordCustomerPayment`, `upsertSupplier`, `recordSupplierPayment`, `createReturn`, `inspectSalesReturn`, `parkHeldBill`, `deleteHeldBill`, `recordOperatingExpense`, `voidOperatingExpense`, `logScanAuditEvent` [unexported], `confirmProductPackaging`, `adjustInventoryStock`, `dispatchStockTransfer`, `receiveStockTransfer`, `cancelStockTransfer`, `setMemberBranchAccess`, `approveReorderDraftPos`, `runBranchMigration`, all `admin*` callables, `getPharmacySubscriptionStatus`) **plus** scheduled `dailyExpiryDigest` and `defineSecret()`. |
| 2 | Which features currently work on Firebase Spark (no Cloud Functions)? | Firebase Auth (Email/Password + Google), direct Firestore reads (`onSnapshot` listeners), `users/{uid}` profile sync, `user_medicines/{id}` personal cabinet, initial trial pharmacy creation fallback (`pharmacyRepository.ts:186-282`), canonical owner self-heal (`ensureCanonicalOwnerDocsRemote`), Platform Admin fallback (`adminRepository.ts:129-523`), and Express routes (`/api/*`) inside AI Studio hosting. |
| 3 | Is the live Firebase project currently on Spark or Blaze? | **`UNVERIFIED`** — Billing plan cannot be inspected from repo files alone. |
| 4 | Are the Cloud Functions in `functions/src/` currently deployed to `asia-northeast1`? | **`UNVERIFIED`** — Source compiles cleanly (`tsc --noEmit` passes), but deployment status cannot be verified offline. |
| 5 | Are `firestore.rules`, `storage.rules`, and `firestore.indexes.json` currently deployed to production? | **`UNVERIFIED`** — Files are valid locally (`npx eslint firestore.rules` passes), but live production state is unknown. |
| 6 | Can Medical Zen run **100% securely** on Spark without Blaze and without `firebase-admin` in Express? | **No, not with current multi-tenant financial integrity guarantees.** Without server-side atomic transactions (`firebase-admin` in Cloud Functions or a privileged backend), Firestore Security Rules cannot safely execute sequential invoice counters, multi-batch FEFO deductions, idempotency enforcement, cross-document ledger updates, secret share-token lookups, or tamper-proof subscription/plan limits for paying multi-staff pharmacies. |
| 7 | Can Express (`server.ts`) safely proxy privileged Firestore writes without `firebase-admin`? | **Only via Firebase REST API + user ID token** (which still obeys `firestore.rules` and therefore cannot bypass `allow write: if false`). Without `firebase-admin`, Express cannot act as a trusted financial writer. |
| 8 | What happens if Cloud Functions are NOT deployed (Spark-only runtime)? | Users can sign in, create a trial pharmacy (via client fallback), read existing data, and hit Express `/api/*` endpoints — **but every POS sale, purchase, return, payment, staff invite, branch write, settings save, public share invoice view (`/i/:token`), and `medicineCatalogue` search fails.** |
| 9 | Which backend path is cheaper / cleaner for commercial launch? | **Deploying the existing Cloud Functions v2 codebase (Blaze pay-as-you-go with strict budget alerts + fixed rate limits + query caps)** is vastly cleaner and preserves the already-tested 40-test transactional backend (`inventoryTransactions.ts`, `operations.ts`, `inventoryErp.ts`, `platformAdmin.ts`), rather than rewriting all financial invariants into Spark-only client code. (If Spark-only is a hard mandate, features requiring atomic server integrity cannot safely launch commercially without platform/architecture concessions.) |
| 10 | Does the current Express server (`server.ts`) leak or require Blaze? | Express does **not** require Blaze (it uses `process.env.GEMINI_API_KEY` directly in AI Studio/Cloud Run), **but** it currently runs with zero authentication, zero rate limiting, and ephemeral JSON file quota storage (`server-data/ai-controls.json`), making it unsafe for public traffic. |

---

## 5. Complete Feature Inventory Table

Allowed status values: `WORKING`, `PARTIALLY WORKING`, `BROKEN`, `MOCKED`, `NOT IMPLEMENTED`, `BLOCKED`, `UNVERIFIED`.

| Feature | Current status | Implementation location | Backend dependency | Security status | Test status | Required work |
|---|---|---|---|---|---|---|
| Firebase Auth (Google + Email/Password + Verification + Reset + Linking) | `WORKING` (UI/code verified; live config `UNVERIFIED`) | `src/firebase.ts`, `src/services/firebaseAuth.tsx`, `src/pages/LoginPage.tsx`, `src/components/auth/AuthGate.tsx` | Firebase Auth (Spark) | Partial: `signOut()` doesn't clear `mz_selected_pharmacy_id` / `mz_selected_branch_id`; PII logged in `handleFirestoreError` & `buildSyncError` | Unit tested indirectly (`userProfile.test.ts`); no live/emulator auth test run | Clear tenant sessionStorage on logout; redact PII from error logs/throws |
| User Arrival Directory (`users/{uid}`) | `WORKING` | `src/services/repositories/userRepository.ts`, `firestore.rules:520-532` | Direct Firestore (Spark) | Medium: `activePharmacyId` & `activeRole` are self-editable enum values not checked against actual `memberships` | Unit tested (`userProfile.test.ts` 3/3 pass) | Validate/ignore self-reported `activeRole` for authorization; consider server-side profile sync |
| Pharmacy Onboarding & Initial Trial Creation | `PARTIALLY WORKING` | `src/components/auth/PharmacyOnboarding.tsx`, `src/services/repositories/pharmacyRepository.ts:186-282`, `functions/src/pharmacyRegistration.ts`, `firestore.rules:125-313` | Cloud Function `createPharmacy` + Spark batch fallback | Medium: rules allow any verified user to create unlimited 32-day trial pharmacies (no rate/duplicate cap in rules) | Unit tested (`pharmacyRegistration.test.ts` 3/3 pass); emulator blocked | Confirm Cloud Function deployment or harden trial-creation abuse prevention; fix emulator DB ID |
| Canonical Owner Self-Heal | `PARTIALLY WORKING` | `src/services/repositories/pharmacyRepository.ts:284-326`, `src/domain/canonicalOwner.ts`, `firestore.rules:46-61` | Direct Firestore (Spark) | Medium: email fallback when `ownerUid` is absent/empty | Unit tested (`canonicalOwner.test.ts` 4/4 pass) | Audit migration need; sunset email fallback once all pharmacies have `ownerUid` |
| Staff Invitations, Roles & Removal | `BLOCKED` (if Functions undeployed) / `UNVERIFIED` live | `functions/src/index.ts:139-333`, `src/services/repositories/pharmacyRepository.ts:374-414` | Cloud Functions (Blaze) | Good in Functions (`verifyMember`, owner-only, `PLAN_STAFF_LIMITS`, `verifySubscriptionActive`) | No unit test covering `inviteStaff`/`claimInvitations` directly; emulator blocked | Verify deployment; add unit tests & revoke-session handling for removed staff |
| Multi-Branch CRUD & Member Branch Access | `PARTIALLY WORKING` | `functions/src/operations.ts`, `functions/src/inventoryErp.ts:1175-1243`, `src/pages/SettingsPage.tsx`, `firestore.rules:686-690` | Cloud Functions (Blaze) + Firestore reads | **CRITICAL GAP**: zero `allowedBranchIds` checks in `firestore.rules`; `assertTxBranchAccess` returns early when `branchId` is null/empty | Unit tested (`inventoryErp.test.ts` pass); lacks null-branch bypass test | Enforce branch checks in `firestore.rules` AND require/derive `branchId` for restricted members in Functions |
| Branch Migration Utility | `UNVERIFIED` live | `functions/src/inventoryErp.ts`, `docs/branch-migration.md`, `src/services/repositories/pharmacyRepository.ts:425-438` | Cloud Functions (Blaze) | Owner-only check in Functions (verify in emulator) | Unit tested (`inventoryErp.test.ts` test #11 pass) | Verify live execution on staging/emulator data |
| Product Catalogue (Authoritative `medicineCatalogue`) | `UNVERIFIED` live | `functions/src/catalogue.ts`, `src/lib/catalogueApi.ts`, `src/pages/MedicineSearchPage.tsx`, `firestore.rules:770-772` | Cloud Functions (Blaze) | Good: locked down in rules; member-checked & rate-limited in Functions | Unit tested (`addFromCatalogue` in `inventoryTransactions.test.ts`) | Verify catalogue seeding/deployment; fix client silent `limit(500)` on `products` |
| 253k Indian Medicine Reference Index | `PARTIALLY WORKING` | `server/medicineIndex.ts`, `server.ts:390-466`, `server-data/indian_medicines_250k.csv.gz` | Express Server (AI Studio) | **P0**: Zero auth & zero rate limiting on `/api/catalog/*`; raw `err?.message` leaked | Unit tested (`medicineIndex.test.ts` pass) | Add auth + rate limiting + sanitized error responses |
| Barcode Lookup (Express + Functions Dual Path) | `PARTIALLY WORKING` | `server.ts:49-340`, `functions/src/index.ts:603-681`, `src/services/medicineCatalogService.ts` | Express (no auth) OR Cloud Function (Blaze) | **P0**: Express routes unauthenticated, invoke Gemini Search grounding, unbounded `barcodeCache` Map; Functions missing UPCitemDB integration + placeholder User-Agent | Domain GS1/matcher tests pass; no Express route security tests | Require auth/membership/rate limit, bound cache (LRU), unify Express vs Functions contract, route through `aiControlsManager` |
| Photo OCR Strip Scan | `BROKEN` (TS compile error in `MedicineReviewModal.tsx`!) | `src/components/scanner/MedicineReviewModal.tsx`, `server/aiService.ts:177-388`, `functions/src/index.ts:690-772` | Express (`gemini-4-hydrogen`) OR Functions (`gemini-2.5-flash`) | **P0**: Express route unauthenticated; Functions `imageBase64` unbounded; `logScanAuditEvent` unexported | Fails `tsc --noEmit` (10 errors) | Fix TypeScript mismatches (`ScanAuditEventPayload`, `LookupResult`, `logScanAudit`), export `logScanAuditEvent`, unify model/schema, add auth |
| AI Catalogue Assist | `PARTIALLY WORKING` | `server/aiService.ts:394-635`, `server.ts:350`, `src/lib/aiApi.ts:84-107` | Express + Gemini (`gemini-4-hydrogen`) | **P0**: Zero auth/membership check; `err?.message` exposed in fallbackReason | Domain matcher tested; no Express API test | Require auth + membership + owner/pharmacist check; sanitize upstream error text |
| Bilingual Voice Search Transcription | `PARTIALLY WORKING` | `server/aiService.ts:641-818`, `server.ts:356`, `src/lib/aiApi.ts:109-125` | Express + Gemini (`gemini-3.5-transcribe` + `gemini-4-hydrogen`) | **P0**: Zero auth; `err?.message` exposed; audio upload relies on global 10MB body parser | Not unit tested end-to-end | Require auth + per-route body limit + rate limit + sanitized error handling |
| AI Business Insights Summary | `PARTIALLY WORKING` | `server/aiService.ts:824-976`, `server.ts:362`, `src/lib/aiApi.ts:127-146` | Express + Gemini (`gemini-4-hydrogen`) | **P0**: Zero auth; `err?.message` exposed | Deterministic engine tested; AI endpoint untested | Require auth + membership; sanitize error strings |
| AI Controls & Usage Quotas | `BROKEN` (Security) | `server/aiControls.ts`, `server.ts:368-385`, `server-data/ai-controls.json` | Express local JSON file | **P0 CRITICAL**: Anyone anonymously can read `/api/ai/usage` and overwrite quotas/budgets via `POST /api/ai/controls`; ephemeral file storage on Cloud Run; `recent.pop()` bug on `refundSlot` | `server/aiControls.test.ts` pass | Require verified owner/admin auth; move storage to Firestore; add per-user + global caps; fix `refundSlot` |
| POS Billing, Split Tenders, Udhar, Hold Bills | `UNVERIFIED` live (domain/tx strong) | `src/pages/POSPage.tsx`, `functions/src/inventoryTransactions.ts`, `functions/src/operations.ts`, `src/domain/posHelpers.ts` | Cloud Functions (Blaze) | Good tx math & idempotency in Functions; bypass risk via null `branchId` | Unit + tx tests pass (`inventoryTransactions.test.ts`, `posHelpers.test.ts`); emulator blocked | Verify Cloud Functions deployment; fix null `branchId` bypass; fix `sales` `limit(300)` truncation |
| Sales History, Invoice Detail, Cancel Sale | `UNVERIFIED` live | `src/pages/SalesPage.tsx`, `src/pages/InvoiceDetailPage.tsx`, `functions/src/inventoryTransactions.ts` | Cloud Functions (Blaze) + Firestore reads | Rules enforce `isMember`, lack `allowedBranchIds`; client truncates at `limit(300)` | Tx tests pass | Add pagination/filtering, branch rule enforcement |
| Purchases, Draft POs, Suppliers, Ledger & Payments | `UNVERIFIED` live | `src/pages/PurchasesPage.tsx`, `functions/src/operations.ts`, `functions/src/inventoryTransactions.ts` | Cloud Functions (Blaze) + Firestore reads | Rules restrict reads to `isOwnerOrPharmacist` (good); lack branch rules | Unit + tx tests pass | Add pagination (`limit(250)`/`300`/`500` caps); verify deployment |
| Inventory, Batches, Adjustments & Stock Transfers | `UNVERIFIED` live | `src/pages/InventoryPage.tsx`, `functions/src/inventoryErp.ts`, `src/domain/inventoryErp.ts` | Cloud Functions (Blaze) + Firestore reads | Rules restrict adjustments to owner/pharmacist; products/batches/transfers visible to all members across branches | Unit + ERP tests pass | Add branch enforcement & pagination (`limit(500)`) |
| Customers, Udhar Ledger & Payments | `UNVERIFIED` live | `src/services/repositories/salesRepository.ts`, `functions/src/operations.ts` | Cloud Functions (Blaze) + Firestore reads | All active members (incl. cashiers) can list all customers (`limit(500)`) across branches | Unit tests pass | Scope branch visibility; consider masking PII for cashiers |
| Sales & Purchase Returns + Inspection | `UNVERIFIED` live | `functions/src/operations.ts`, `src/services/repositories/salesRepository.ts` | Cloud Functions (Blaze) + Firestore reads | Good server checks; client truncates at `limit(250)` | Unit tests pass | Add pagination; verify live deployment |
| Operating Expenses | `UNVERIFIED` live | `functions/src/operations.ts`, `src/services/repositories/expenseRepository.ts` | Cloud Functions (Blaze) + Firestore reads | Rules restrict to `isOwnerOrPharmacist` | Unit tests pass | Verify live deployment; add pagination |
| Alerts & Expiry Monitoring | `PARTIALLY WORKING` | `src/pages/AlertsPage.tsx`, `functions/src/index.ts:1001-1037` (`dailyExpiryDigest`) | Firestore reads + Cloud Scheduler (Blaze) | `dailyExpiryDigest` iterates all pharmacies/batches unpaginated; client `batches` capped at `limit(500)` | Domain intelligence tests pass | Paginate scheduler sweep; avoid silent truncation |
| Reports, Schedule H Register & GST | `PARTIALLY WORKING` | `src/pages/ReportsPage.tsx`, `src/components/reports/ScheduleHRegisterPanel.tsx`, `src/domain/reportsEngine.ts`, `src/domain/taxRules.ts` | Client-side over Firestore listeners | Client computes reports from capped snapshots (`sales` 300, `batches` 500, `purchases` 250) → **silently incomplete figures for active stores!** | Domain tests pass (`reportsEngine.test.ts`, `taxRules.test.ts`) | Implement date-range/paginated queries or server-side aggregation before claiming tax/statutory accuracy |
| Public Shared Invoice (`/i/:token`) | `PARTIALLY WORKING` | `src/pages/PublicSharePage.tsx`, `functions/src/index.ts:840-998`, `firebase.json:34-40` | Cloud Functions (Blaze) | **Medium/High**: `getSharedInvoice` has **NO rate limiting** (despite comment!); `revokeShareLink` & `rotateShareLink` skip `checkRateLimit` and `verifySubscriptionActive`; Express doesn't set `/i/**` `no-referrer`/`no-store`/`noindex` headers (only `firebase.json` does) | No unit/emulator tests for share endpoints | Add rate limiting, Express `/i/**` headers, subscription check on rotate/revoke, audit log |
| Printing (A4 / 80mm Thermal / ESC/POS / PDF) | `WORKING` (client logic verified) | `src/lib/escpos.ts`, `src/lib/pdfExport.ts`, `src/lib/printDocuments.ts`, `src/lib/printerService.ts` | Client-only (Browser / WebUSB / Serial / BT) | No `dangerouslySetInnerHTML`/`document.write`/`window.open` detected | Unit tests pass (`escpos.test.ts`, `printerService.test.ts`) | Manual hardware testing with thermal printer |
| Personal Medicine Cabinet (`user_medicines`) | `WORKING` | `src/services/medicineCatalogService.ts:655-740`, `firestore.rules:540-573` | Direct Firestore (Spark) | Good strict owner-only rules & schema validation | Not tested in emulator | Verify indexes (`userId + addedAt DESC`) & emulator rules |
| Cloud Storage Exports (`/exports/{pharmacyId}/**`) | `NOT IMPLEMENTED` | `storage.rules:1-20` (no producer in `src/`, `server/`, or `functions/src/`) | Cloud Storage | Rules are strict (`allow write: if false`, verified owner read only) | No tests | Implement export writer or remove unused expectation from docs |
| SaaS Billing & Subscription Enforcement | `PARTIALLY WORKING` | `src/pages/BillingPage.tsx`, `src/domain/subscription.ts`, `functions/src/platformAdmin.ts` | Cloud Functions (Blaze) + Firestore rules | **Gap**: `firestore.rules` has **NO** subscription expiry/suspension check (expired/suspended tenants still read all tenant data directly via Firestore!); `adminRepository.ts` falls back to direct client writes | Unit tests pass (`subscription.test.ts`, `platformAdmin.test.ts`) | Enforce read restrictions or clarify read-only retention policy; verify `dailyExpiryDigest` sweep |
| Payment Gateway (Razorpay/Stripe/Cashfree/UPI) | `NOT IMPLEMENTED` | Zero gateway code anywhere (manual email activation via `billing@medicalzen.in`) | None | N/A | N/A | Integrate Razorpay (or Indian PG) with server-verified webhooks + GST SaaS invoicing |
| Platform Super Admin Console (`/admin`) | `PARTIALLY WORKING` | `src/pages/AdminDashboardPage.tsx`, `src/services/repositories/adminRepository.ts`, `functions/src/platformAdmin.ts` | Cloud Functions (Blaze) + Spark fallback | Medium: `adminListPharmacies` loads up to 500 pharmacies + 2000 members + 2000 branches per request; `firestore.rules` validation of `membershipHistory` & `platformAuditLogs` omits field type/length checks on `reason`/`notes`/maps | Unit tests pass (`platformAdmin.test.ts`) | Tighten rules validation; paginate admin queries; consider removing direct client fallback if Functions deployed |
| Scan Audit Logging (`logScanAuditEvent`) | `BROKEN` | `functions/src/operations.ts:2900`, `src/services/repositories/inventoryRepository.ts:284`, `src/components/scanner/MedicineReviewModal.tsx` | Cloud Functions (Blaze) — **UNEXPORTED!** | Never exported in `functions/src/index.ts`; frontend types missing | `operations.test.ts` #40 passes; frontend fails `tsc --noEmit` | Export from `functions/src/index.ts` and restore missing types/context methods |
| Offline Persistence / PWA | `PARTIALLY WORKING` | `vite.config.ts:1-102`, `src/firebase.ts:40` | Vite PWA / Workbox | App shell cached (`registerType: 'prompt'`), `/api/*` & `/i/*` excluded. **NO Firestore IndexedDB persistence enabled** (`getFirestore` uses memory cache only). Offline mutations fail loudly (good for integrity). | No offline E2E test | Decide read-only offline cache policy; keep financial writes strictly online-only |
| Localization (i18n EN/HI) | `WORKING` (files present) | `src/i18n/` | Client (`localStorage`) | Low risk | Verified via unit/UI code presence; manual full-app audit pending | Manual review of Hindi strings across new screens |
| Demo Mode (`?demo=1`) | `WORKING` (safely disabled in prod) | `src/lib/demoMode.ts`, `src/lib/demoFixtures.ts` | Client-only | Good: `isDemoModeAllowed` hard-returns `false` when `PROD === true` | Unit tests pass (`demoMode.test.ts` 3/3 pass) | Keep hard prod guard |
| Legacy `sessionStorage` Migration | `PARTIALLY WORKING` | `src/services/legacySessionMigration.ts`, `src/pages/SettingsPage.tsx:1616` | Cloud Functions (Blaze) | Calls `upsertProductRemote`, `linkBarcodeRemote`, `savePurchaseDraftRemote`, `postPurchaseRemote` | No unit test | Test migration rollback/idempotency; ensure users know backup option |
| Legal / Compliance (Privacy Policy, Terms, DPDP Act, Consent, Account Deletion, Data Export) | `NOT IMPLEMENTED` | Zero routes/pages in `src/pages/` or `src/App.tsx` (only invoice branding `termsAndConditions` text) | None | **Launch Blocker** for India (DPDP Act 2023) & SaaS commercial launch | N/A | Add Privacy Policy, Terms, DPDP consent, data export, retention/deletion workflows |

---

## 6. Security & Data-Leakage Findings (P0–P3)

### P0 — Critical Blockers (Fix Before ANY Public Exposure)

#### P0-1: 100% Unauthenticated & Unrate-Limited Express API Surface (`server.ts`)
- **Evidence**: `server.ts` lines `306` (`POST /api/lookupExternalBarcode`), `325` (`POST /api/lookupBarcode`), `344` (`POST /api/identifyFromPhoto`), `350` (`POST /api/ai/catalogue-assist`), `356` (`POST /api/ai/transcribe-search`), `362` (`POST /api/ai/insights`), `368` (`GET /api/ai/usage`), `373` (`POST /api/ai/controls`), `390` (`GET /api/catalog/stats`), `395` (`GET /api/catalog/search`), `420` (`POST /api/catalog/matchBrand`). Zero `Authorization` header verification, zero `verifyIdToken` / membership check, zero rate limiting.
- **Impact**: Anonymous internet callers can exhaust Gemini API spend (including `gemini-4-hydrogen` Google Search grounding at `server.ts:247`, bypassing `aiControlsManager`), read AI usage stats, **overwrite AI budgets/toggles for any `pharmacyId` via `POST /api/ai/controls`**, and scrape the entire 250k+ Indian medicine index.
- **Recommended Correction**: Require verified Firebase ID token + email verification + active pharmacy membership (owner role for `POST /api/ai/controls`) on every `/api/*` route, add Express per-IP/per-user rate limiting, and route barcode Gemini fallback through `aiControlsManager`.
- **Dependencies**: Auth token verification strategy without `firebase-admin` (or using Firebase Auth REST `accounts:lookup` / verified JWT RS256 public keys via Google JWKS + Firestore REST membership lookup with caller's ID token).
- **How to Test**: Automated Express integration tests asserting `401` without token, `403` for non-member/wrong-pharmacy/non-owner, and `429` on burst calls.

#### P0-2: Broken TypeScript Compilation & Unexported `logScanAuditEvent`
- **Evidence**: `npm run lint` (`tsc --noEmit`) fails with **10 errors** in `src/components/scanner/MedicineReviewModal.tsx` (lines 27, 28, 168, 320–323, 345, 373) and `src/services/repositories/inventoryRepository.ts` (line 11). `functions/src/operations.ts:2900` defines `logScanAuditEvent`, but `functions/src/index.ts:1058-1072` fails to export it.
- **Impact**: Broken developer/CI build check, dead scan-audit runtime calls, mismatched `LookupResult` contract.
- **Recommended Correction**: Restore missing types (`ScanAuditEventPayload`, `ScanStaffDecision`), wire `logScanAudit` in `store.tsx`, reconcile `LookupResult` fields in `medicineCatalogService.ts` / `MedicineReviewModal.tsx`, and export `logScanAuditEvent` from `functions/src/index.ts`.
- **Dependencies**: None (immediate fix).
- **How to Test**: `npm run lint` exits `0`; `npm run build` succeeds; `functions` build succeeds with `logScanAuditEvent` exported.

#### P0-3: Missing Express Hardening, Global 10MB Parser, Unbounded Cache & Stack/Error Leaks
- **Evidence**: `server.ts:24` (`app.use(express.json({ limit: '10mb' }))` globally), `server.ts:49` (`const barcodeCache = new Map<string, CacheEntry>()` with no max size/eviction), `server.ts:416` & `server.ts:466` (raw `err?.message`), `server/aiService.ts:383, 631, 813, 968` (raw `err?.message`), missing `app.disable('x-powered-by')`, missing `trust proxy`, missing security headers (`nosniff`, `Referrer-Policy`, `HSTS`, `Permissions-Policy`), missing `/i/**` `no-referrer`/`no-store`/`noindex` headers in Express, missing centralized JSON error handler (HTML stack traces on malformed JSON/payload-too-large), missing `/api/*` 404 JSON catch-all.
- **Impact**: Memory-exhaustion DoS (unbounded Map + 10MB bodies on every route), fingerprinting, referrer leakage of `/i/:token` invoice share tokens on AI Studio/Cloud Run hosting, internal error disclosure.
- **Recommended Correction**: Apply per-route body limits, replace `barcodeCache` with bounded LRU (e.g., 2,000 entries), add security headers + `/i/**` privacy headers, disable `x-powered-by`, configure `trust proxy`, add JSON 404 + centralized JSON error middleware, and sanitize all error messages.
- **Dependencies**: None.
- **How to Test**: Unit/HTTP regression tests sending malformed JSON, oversized body, >2,000 cache keys, `/i/test` header assertions, and `/api/nonexistent` 404 JSON check.

#### P0-4: Critical & High Vulnerabilities in `functions/` Dependencies + Missing Root `package-lock.json`
- **Evidence**: `npm --prefix functions audit --omit=dev` reports **16 vulnerabilities (1 critical, 4 high, 11 moderate)**: `websocket-driver <=0.8.2` (**critical**), `ws 8.0.0 - 8.22.2` (**high**), `body-parser <1.20.9` (**high**), `node-forge <=1.4.3` (**high**), `zod <4.6.6` (**high**), `fast-xml-parser`, `semver`, `uuid`. Root lacks `package-lock.json` (uses `bun.lock`).
- **Impact**: Known DoS/security advisories in Cloud Functions runtime dependencies; inconsistent `zod` major versions (`3.24.2` in functions vs `4.6.7` in root).
- **Recommended Correction**: Run audited upgrades in `functions/` (`npm audit fix` + planned `zod` upgrade/verification), verify `functions` build and tests after every bump, and establish deterministic root dependency audit workflow (`bun audit` or lockfile).
- **Dependencies**: Test suite verification.
- **How to Test**: Re-run `npm --prefix functions audit --omit=dev`, `npm --prefix functions run build`, and `npm --prefix functions test`.

### P1 — High Severity (Fix Before Commercial Onboarding)

#### P1-1: Branch-Level Authorization Bypass (Firestore Rules + `assertTxBranchAccess`)
- **Evidence**: Zero `allowedBranchIds` checks exist anywhere in `firestore.rules` (787 lines). In `functions/src/inventoryTransactions.ts:321-338`, `assertTxBranchAccess` has `if (!branchId) return;`, allowing any branch-restricted member to bypass branch authorization simply by omitting `branchId`.
- **Impact**: Cross-branch data leakage on direct Firestore reads and cross-branch write bypass in Cloud Functions transactions.
- **Recommended Correction**: Enforce `allowedBranchIds` checks inside `firestore.rules` (for `sales`, `batches`, `stockTransfers`, `customers`, `customerLedger`, `heldBills`, etc.) AND reject missing/null `branchId` for branch-restricted staff in `assertTxBranchAccess` and `assertMemberBranchAccess`.
- **How to Test**: Emulator security matrix (staff restricted to Branch A attempting read/write on Branch B and with omitted `branchId`).

#### P1-2: Unverified / Stale Database ID in Emulator Test Harness + Java Missing
- **Evidence**: `scripts/run-emulator-tests.mjs:5` and `tests/firebase.emulator.test.ts:54` hardcode `ai-studio-medicalzen-b8f43809-898e-402c-bcd0-6612d15039ec`, whereas `firebase.json:3`, `storage.rules:11`, and `firebase-applet-config.json` target `ai-studio-remixremixmedica-e58a6c6c-7327-4ef7-8c05-31ef88cab16f`. Also `java: not found` in current container.
- **Impact**: Emulator tests cannot run here, and even on a Java-enabled machine they validate the **wrong database ID**.
- **Recommended Correction**: Read `firestoreDatabaseId` from `firebase-applet-config.json` (or align constant) and run full emulator security tests in CI/local env with JDK installed.
- **Dependencies**: JDK 21+ in test runner.
- **How to Test**: Execute `npm run test:emulator` against `demo-medicalzen`.

#### P1-3: Unrate-Limited Public Share Endpoint & Missing Subscription Check on Share Mutations
- **Evidence**: `functions/src/index.ts:899-998` (`getSharedInvoice`) performs no rate limiting despite comment `"Public, rate limited, no login required"`. `revokeShareLink` (`840`) and `rotateShareLink` (`861`) omit `checkRateLimit` and `verifySubscriptionActive`.
- **Impact**: Enumeration/abuse/Firestore-read billing spikes on `/i/:token`; expired/suspended tenants can still rotate share links.
- **Recommended Correction**: Add IP/token-hash rate limiting on `getSharedInvoice` (plus constant-shape `not-found` responses), add `checkRateLimit` + `verifySubscriptionActive` on `rotateShareLink` (keep `revokeShareLink` available even if expired for safety).
- **How to Test**: Unit + emulator tests covering burst calls and expired-subscription rotation block.

#### P1-4: Ephemeral Local File AI Controls + Refund Bug + Missing Global Caps
- **Evidence**: `server/aiControls.ts:149` writes to `server-data/ai-controls.json`; `server/aiControls.ts:371` calls `recent.pop()` blindly when `refundSlot: true`; `normalizePharmacyId` (`line 156`) collapses invalid/empty IDs to `'default_pharmacy'`. Zero per-user rate limit or global daily spend cap.
- **Impact**: Quotas reset on Cloud Run container restarts/scale-out; concurrent requests corrupt per-minute refund counts; missing `pharmacyId` shares one bucket across callers.
- **Recommended Correction**: Replace JSON file with durable store (Firestore or Redis/KV when available), fix `refundSlot` timestamp removal, reject invalid `pharmacyId` instead of defaulting, and enforce per-user + global daily caps.
- **How to Test**: Unit tests for concurrency, `refundSlot` targeting exact timestamp, missing `pharmacyId` rejection, and global cap trip.

#### P1-5: Firestore Rules Subscription Enforcement Gap & Admin Audit Schema Looseness
- **Evidence**: `firestore.rules` has **zero** `subscriptionStatus` checks on tenant reads (expired/suspended pharmacies retain full direct read access to all records). `isValidMembershipHistoryCreate` (`firestore.rules:420-467`) and `isValidPlatformAuditLogCreate` (`469-506`) do not constrain field types/lengths for `reason`, `notes`, `paymentReference`, `paymentAmountPaise`, `previousStatus`, `newStatus`, `before`, `after`. Also `isValidNewPharmacy` (`125-222`) allows unlimited 32-day trial pharmacy creation per user.
- **Impact**: Non-paying/suspended tenants can still read everything via Firestore client SDK; unbounded trial creation; oversized audit payloads.
- **Recommended Correction**: Decide read-only export grace policy vs hard read lock; tighten field validation in `membershipHistory` and `platformAuditLogs`; rate-limit/cap trial creation per verified UID (server-side).
- **How to Test**: Emulator rules tests.

#### P1-6: Missing Legal, Privacy, DPDP Act 2023 & Payment Gateway Readiness
- **Evidence**: Zero `/privacy`, `/terms`, consent capture, data-export/account-deletion flows, or payment gateway integration (`Razorpay`/`Stripe`/etc.) exist anywhere in `src/pages/` or `src/App.tsx`.
- **Impact**: Commercial launch blocker under India's Digital Personal Data Protection Act (DPDP 2023) and inability to automate paid SaaS onboarding/renewals/GST invoicing.
- **Recommended Correction**: Add legal pages, DPDP consent/notice, retention/deletion SOP, and server-verified payment gateway integration with webhooks.

#### P1-7: Unbounded `identifyFromPhoto` Payload in Cloud Functions & Model Divergence
- **Evidence**: `functions/src/index.ts:684-688` accepts `imageBase64: z.string()` with no max length and calls legacy `ai.models.generateContent` (`gemini-2.5-flash`) with a different JSON contract than `server/aiService.ts` (`gemini-4-hydrogen` via `ai.interactions.create`). Also `lookupBarcode` (`functions/src/index.ts:643`) sends placeholder `User-Agent: MedicalZen/0.1 (contact@yourdomain.com)` and never uses declared `upcitemdbApiKey`.
- **Impact**: Memory/DoS risk on Cloud Function callable; inconsistent OCR output; wasted secret declaration.
- **Recommended Correction**: Add strict Zod byte/length validation, unify OCR contract & model choice across runtime paths, replace placeholder User-Agent, and remove unused secret or implement UPCitemDB fallback.

### P2 — Medium Severity

- **P2-1: Silent Query Truncation Across Client Repositories** — `salesRepository.ts` (`sales` 300, `customers` 500, `customerLedger` 500, `returns` 250), `purchaseRepository.ts` (`purchases` 250, `suppliers` 300, `supplierLedger` 500), `inventoryRepository.ts` (`products` 500, `batches` 500, `productBarcodes` 2000, `stockMovements` 500), `expenseRepository.ts` (`500`), `auditRepository.ts` (`300`). Client-side reports, Schedule H register, GST summaries, and stock totals **silently drop records** once a pharmacy exceeds those caps!
- **P2-2: PII Exposure in Error Logs & Thrown Error Messages** — `src/firebase.ts:93-111` (`handleFirestoreError`) and `src/services/repositories/firestoreUtils.ts:33-50` (`buildSyncError`) serialize `userId`, `email`, `emailVerified`, `isAnonymous`, `tenantId`, and `providerInfo` into `console.error` and thrown Error JSON strings.
- **P2-3: Incomplete Logout Cleanup** — `src/services/firebaseAuth.tsx:208-220` (`signOut()`) does not remove `mz_selected_pharmacy_id` / `mz_selected_branch_id` from `sessionStorage`, risking cross-user UI context flicker on shared pharmacy counter PCs.
- **P2-4: `users/{uid}.activeRole` & `activePharmacyId` Self-Editable** — `firestore.rules:351-352, 379-380` permit users to write any role enum value into their own profile doc without checking `memberships`. (Not currently used by `firestore.rules` for authz, but risky for any future admin/UI code that trusts it.)
- **P2-5: `npm run test:unit` Omits 6 Passing Test Files** — `package.json` omits `subscription.test.ts`, `canonicalOwner.test.ts`, `userProfile.test.ts`, `callableErrors.test.ts`, `platformAdmin.test.ts`, and `pharmacyRegistration.test.ts` (all 21 pass when invoked directly).
- **P2-6: Platform Admin Scalability & Full-Scan Cost** — `adminListPharmacies` (`functions/src/platformAdmin.ts:539-542`) reads up to 500 pharmacies + 2,000 memberships + 2,000 branches every time the console loads; `dailyExpiryDigest` (`functions/src/index.ts:1001-1037`) scans every pharmacy and every active batch unpaginated.
- **P2-7: No Firestore Offline IndexedDB Cache** — `src/firebase.ts:40` uses memory cache only; counter disconnects drop all read state until reconnect.
- **P2-8: Unused `storage.rules` `/exports/` Path** — Rules exist for `/exports/{pharmacyId}/**`, but no writer exists anywhere.

### P3 — Low Severity / Hygiene

- **P3-1: Up to 24 Simultaneous `onSnapshot` Listeners per Owner Session** — `store.tsx` subscribes eagerly to all tenant collections regardless of active route; increases Firestore read cost for idle tabs.
- **P3-2: Stale `PROJECT_REVIEW_REPORT.md`** — Pre-dates Stages 14–16 and contains outdated claims; archive or regenerate after remediation.
- **P3-3: `firestore.rules:462` Missing `'expire'` Action Enum** — `dailyExpiryDigest` writes `action: 'expire'` via Admin SDK (works), while rules list omits `'expire'`.
- **P3-4: Dual Lockfile Confusion** — Root uses `bun.lock` (no `package-lock.json`); `functions/` uses `package-lock.json`.

---

## 7. Data Integrity, Financial Math & Pharmacy Workflow Review

- **Strong Foundation**: Pure integer paise arithmetic in `src/domain/rules.ts`, `src/domain/taxRules.ts`, and `functions/src/inventoryTransactions.ts` (GST backing-out, largest-remainder discount allocation, round-off, IST FY numbering, FEFO batch validation, atomic idempotency keys, weighted batch cost, split tenders, Udhar credit limit enforcement, purchase bonus qty, IGST/CGST/SGST split, sales/purchase return inspection, quarantine/write-off).
- **Verified Test Evidence**:
  - `npm run test:unit`: **128/128 PASS** (`0` fail)
  - Omitted root/function domain tests (`subscription`, `canonicalOwner`, `userProfile`, `callableErrors`, `platformAdmin`, `pharmacyRegistration`): **21/21 PASS** (`0` fail)
  - `npm --prefix functions test`: **40/40 PASS** (`0` fail)
  - `npx --prefix functions tsc -p functions/tsconfig.json --noEmit`: **PASS (0 errors)**
  - `npx eslint firestore.rules`: **PASS (0 errors)**
  - `npm run lint` (`tsc --noEmit` root): **FAIL (10 errors)** — `MedicineReviewModal.tsx` & `inventoryRepository.ts`
  - `firebase emulators:exec`: **NOT RUN / BLOCKED** (`java: not found`, plus stale `TARGET_DATABASE_ID` mismatch)
- **Risk Area**: Client-side reports (`ReportsPage.tsx`, `ScheduleHRegisterPanel.tsx`, GST summaries) read from capped `onSnapshot` arrays rather than paginated queries or server-side aggregations. For any pharmacy crossing 300 sales or 500 batches, reported totals become **silently inaccurate** — unacceptable for GST filing or Schedule H statutory audits.

---

## 8. Multi-Tenancy, RBAC & Isolation Review

| Role / Surface | Firestore Rules (`firestore.rules`) | Cloud Functions (`functions/src/`) | Express (`server.ts`) |
|---|---|---|---|
| Unauthenticated | Default deny (except `/test/connection` `get`) | `unauthenticated` (except `getSharedInvoice` — unrate-limited) | **OPEN (P0!)** |
| Unverified email | Blocked (`request.auth.token.email_verified == true`) | Blocked | **OPEN (P0!)** |
| Cross-tenant member | Blocked by `isMember(resource.data.pharmacyId)` | Blocked by `verifyMember` | **OPEN (P0!)** |
| Cashier | Cannot read `purchases`, `inventoryAdjustments`, `suppliers`, `supplierLedger`, `supplierPayments`, `operatingExpenses`, `auditLogs`, `invitations` | Blocked from product/purchase/staff/expense mutations | **OPEN (P0!)** |
| Branch-restricted staff | **NOT enforced** (zero `allowedBranchIds` checks) | **Bypassable** if `branchId` is null/omitted (`assertTxBranchAccess:321`) | **OPEN (P0!)** |
| Suspended / expired pharmacy | **NOT enforced on reads** | Enforced on most writes; missing on `rotateShareLink` | **OPEN (P0!)** |
| Platform Super Admin | Checked via `exists(/admins/{uid})` | Checked via `verifyPlatformAdmin` | **OPEN (P0!)** |

---

## 9. Positive Assets Worth Preserving

1. **Zero XSS / iframe-breaking sinks**: Grep confirmed **0** occurrences of `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `document.write`, `window.open`, `window.alert`, `window.confirm`, `eval`, or `new Function`.
2. **Hardened Firestore Rules Baseline**: Default-deny root, email-verification gate, strict `allow write: if false` on all business collections, strict `medicine_catalog` lockdown, strict `storage.rules` owner-only check targeting the exact named DB.
3. **Hardened Production Demo Guard**: `src/lib/demoMode.ts` guarantees demo mode is strictly impossible when `PROD === true`.
4. **Rich Pure-Domain Layer + 189 Passing Automated Tests**: Financial math, GST, GS1 parsing, medicine matching, subscription state machine, ERP transfers, returns, supplier reports, ESC/POS receipts, and PDF export are cleanly decoupled and tested.
5. **253,973+ Indian Medicine Reference Index**: Fast gzipped CSV in-memory inverted index (`server/medicineIndex.ts`).
6. **Clean PWA Shell Configuration**: `vite.config.ts` properly excludes `/i/*` and `/api/*` from navigation fallback caching and uses `NetworkOnly` for Firebase/API origins.
7. **Zero `firebase-admin` in root Express / client code**.

---

## 10. Top 10 Problems Summary

1. **P0 — Unauthenticated Express `/api/*` surface** (`server.ts`): open Gemini spend, open `/api/ai/controls` takeover, open 250k scraping.
2. **P0 — Broken root TypeScript compile (10 errors)** + unexported `logScanAuditEvent` Cloud Function.
3. **P0 — Missing Express security hardening**: global 10MB body parser, unbounded `barcodeCache`, no headers/trust-proxy/`/i/*` privacy headers, no centralized JSON error handler, raw `err?.message` leaks.
4. **P0 — 16 npm vulnerabilities in `functions/`** (`1 critical`, `4 high`, `11 moderate`) + missing root `package-lock.json`.
5. **P1 — Branch isolation bypass** (zero `allowedBranchIds` in `firestore.rules` + null `branchId` early-return in `assertTxBranchAccess`).
6. **P1 — Broken emulator test harness** (stale wrong DB ID in `scripts/run-emulator-tests.mjs` & `tests/firebase.emulator.test.ts` + no JDK installed).
7. **P1 — Unrate-limited `getSharedInvoice`** + missing rate/subscription checks on `rotateShareLink` / `revokeShareLink`.
8. **P1 — Ephemeral `ai-controls.json`**, `refundSlot` `pop()` bug, `'default_pharmacy'` fallback, and missing global AI caps.
9. **P1 — Missing legal/compliance (DPDP Act 2023, Privacy Policy, Terms, data export/deletion) & payment gateway integration**.
10. **P2 — Silent query truncation** (`limit(250/300/500)`) causing incomplete reports/GST/Schedule H figures once stores grow + PII in error logs + incomplete logout cleanup.

---

## 11. Biggest Commercial & Security Risks

- **Financial/Abuse Risk**: An unauthenticated caller hitting `/api/lookupBarcode` or `/api/identifyFromPhoto` can burn unlimited Gemini budget and reset quotas via `/api/ai/controls`.
- **Multi-Tenant Privacy Risk**: Branch-restricted staff can read all branches via Firestore and bypass branch restrictions in Cloud Functions by omitting `branchId`; shared counter PCs retain `sessionStorage` pharmacy/branch selection after sign-out; error logs expose user email/UID/provider metadata.
- **Regulatory Risk (India)**: Incomplete GST / Schedule H reports caused by silent client query caps; zero DPDP Act 2023 privacy/consent/deletion controls.
- **Operational Blind Spot**: Live deployment status of Cloud Functions, Firestore Rules, Storage Rules, indexes, and billing plan is **`UNVERIFIED`**; emulator security suite cannot currently run.
- **Supply Chain Risk**: Unpatched critical/high advisories in `functions/node_modules`.

---

## 12. Immediate Environment & Tooling Verification Checklist

To clear **`UNVERIFIED`** items before commercial launch (run in authorized local/CI environment, never modifying production data):
1. Verify Firebase billing plan (`Spark` vs `Blaze`) in Firebase Console for `magnificent-handbook-15wls`.
2. Verify deployed Cloud Functions list in `asia-northeast1` (`firebase functions:list --project magnificent-handbook-15wls`).
3. Verify live deployed `firestore.rules`, `storage.rules`, and `firestore.indexes.json` match the repository.
4. Install JDK 21+ in CI/dev runner to execute Firebase Emulator security tests (`demo-medicalzen`).
5. Confirm `GEMINI_API_KEY` secret/env configuration and set GCP/AI Studio billing alerts and hard daily quotas.
