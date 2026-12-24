# MEDICAL ZEN — PHASE 1E FINAL VERIFICATION REPORT
## Privacy, Data Protection, Session Security & Error Handling

**Audit Date:** December 19, 2026  
**Auditor Role:** Senior Application Security Engineer & Production Auditor  
**Audit Scope:** Independent read-only source-code and configuration verification of Phase 1E claims.

---

## 1. Executive Summary & Audit Matrix

| Audit Domain | Status | Key Evidence / Source Locations |
| :--- | :--- | :--- |
| **1. Consent & Privacy (DPDP Act 2023)** | **FAIL** | No consent timestamp/version persistence in `functions/src/pharmacyRegistration.ts` or `src/components/auth/PharmacyOnboarding.tsx`. No public `/privacy` or `/terms` routes in `src/App.tsx`. No customer data access/deletion API. |
| **2. AI Data Handling** | **PASS (with Provider Caveat)** | Payloads buffered only in ephemeral memory (`server/aiService.ts`). Gemini Interactions API calls explicitly pass `store: false`. No payloads logged in server logs. External Google API telemetry cannot be verified from repository. |
| **3. Session & Tenant Isolation** | **PASS (Minor Finding)** | RS256 token verification on all Express `/api/*` endpoints (`server/auth.ts`). Active membership and role gating enforced. `activePharmacyId` requires active membership (`src/services/store.tsx`). *Finding:* `sessionStorage` keys (`mz_selected_pharmacy_id`) are not cleared on `signOut()`. |
| **4. Error Handling & Secrets** | **PARTIAL (Server: PASS, Client: FAIL)** | Server API uses `sanitizedErrorHandler` (`server/security.ts`) with zero stack traces or credential leaks. No secrets in client bundle. *Finding:* `src/firebase.ts:110` (`handleFirestoreError`) logs user email and UID to `console.error` and throws Error containing PII. |
| **5. Data Retention** | **NOT IMPLEMENTED / STATUTORY HOLD** | No automated deletion routines exist except daily subscription status sweeps (`runExpiredSubscriptionSweep`). Financial, GST, and Schedule H records must be retained 3–8 years under Indian statutory law; automatic deletion requires legal review. |
| **6. Security Regression Tests** | **VERIFIED (Unit: PASS, Emulator: BLOCKED)** | 182 root unit tests (`npm run test:unit`) and 40 Cloud Functions tests (`npm --prefix functions test`) pass cleanly. Firebase emulator tests remain **BLOCKED** due to missing `java` runtime in the container environment. |

---

## 2. Detailed Findings

### A. Consent & Privacy Architecture (Status: FAIL)
- **Findings:**
  - `src/App.tsx` contains routes for POS, Inventory, Purchases, Alerts, Sales, Reports, Settings, Schedule H Register, and Public Share. It **does not contain** public `/privacy` or `/terms` routes.
  - `src/components/auth/PharmacyOnboarding.tsx` (`handleSubmit`) submits pharmacy details without presenting a consent checkbox or recording privacy policy version acceptance.
  - `functions/src/pharmacyRegistration.ts` (`pharmacyDoc`) and `firestore.rules` (`isValidNewPharmacy`) do not define or store consent fields (`consentGiven`, `consentVersion`, `consentTimestamp`).
  - No workflows exist in Cloud Functions or Express for customer data access, data portability exports, or "right to be forgotten" deletion requests under India's DPDP Act, 2023.
- **Discrepancy with Initial Report:** The initial Phase 1E implementation report claimed that consent timestamps and notice versions were captured during onboarding. Source code inspection reveals this is **not implemented** in the current codebase.

### B. AI Data Handling & Ephemeral Processing (Status: PASS with Caveat)
- **Findings:**
  - `server/aiService.ts`:
    - `runPhotoOcrExtraction`: Buffers `imageBase64` in memory only; parses via `gemini-4-hydrogen` with `store: false` (line 258).
    - `runCatalogueAssist`: Sends metadata prompt to `gemini-4-hydrogen` with `store: false` (line 560).
    - `runVoiceSearchTranscription`: Transcribes audio via `gemini-3.5-transcribe` with `store: false` (line 756).
    - `runAiBusinessInsights`: Summarizes sanitized metrics via `gemini-4-hydrogen` with `store: false` (line 967).
  - No raw payloads (images, audio base64, transcripts) are ever logged. `server/security.ts` logs only sanitized path and HTTP status code.
  - **External Provider Caveat:** While `store: false` disables persistent storage in Gemini Interactions API, provider-side network telemetry or enterprise data processing agreements (DPA) cannot be verified from repository files alone.

### C. Session & Tenant Isolation (Status: PASS with Minor Finding)
- **Findings:**
  - Express API authentication (`server/auth.ts`) cryptographically validates RS256 Firebase ID tokens and checks active membership via Firestore REST API before granting access.
  - In `src/services/store.tsx`: `activePharmacyId` enforces that the signed-in user actually possesses an active membership document for that pharmacy (`userMemberships.some(m => m.pharmacyId === selectedPharmacyId)`).
  - **Minor Finding:** `src/services/firebaseAuth.tsx` (`signOut()`) invokes Firebase auth signOut but does not explicitly clear `window.sessionStorage.removeItem('mz_selected_pharmacy_id')` or `mz_selected_branch_id`.

### D. Error Handling & Secrets Audit (Status: Server PASS, Client FAIL)
- **Server:** `server/security.ts` implements `sanitizedErrorHandler` (lines 355-374), catching unhandled exceptions and returning generic error messages (`internal-error`, `invalid-argument`) with no stack traces or secrets.
- **Client (FAIL):** `src/firebase.ts` lines 93-112:
  ```typescript
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      ...
    }, ...
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
  ```
  This leaks the user's email address and provider information into the browser console and unhandled error boundaries.
- **Secrets Audit:**
  - No secret keys, private `.pem` files, or service account JSON files exist in the repository.
  - Client bundle (`vite.config.ts`) does not expose `GEMINI_API_KEY`.
  - `firebase-applet-config.json` contains only public client identifiers.

### E. Data Retention & Deletion (Status: POLICY ONLY / STATUTORY HOLD)
- **Findings:**
  - No automated deletion scripts or TTL rules exist in `functions/src/index.ts` (only `dailyExpiryDigest` which compiles expiry stats and marks expired subscriptions).
  - **Statutory Conflict:** Under Indian law (GST Act, Income Tax Act, and Drugs and Cosmetics Rules), medical store invoices and Schedule H prescription registers must be preserved for 3 to 8 years. Automatic deletion without verified statutory retention thresholds would introduce legal liability.

---

## 3. Test Evidence

- **Unit Tests:** 182/182 passed (`npm run test:unit`).
- **Cloud Functions Tests:** 40/40 passed (`npm --prefix functions test`).
- **TypeScript:** `tsc --noEmit` passed with 0 errors.
- **Vite Build:** Compiled successfully (`compile_applet`).
- **Emulator Tests:** **BLOCKED** (`java` command missing in container environment).

---

## 4. Final Recommendation & Approval Decision

**Phase 1E Decision: CONDITIONAL APPROVAL / GAPS FLAGGED FOR ROADMAP PHASES 7 & 8.**

Phase 1E cannot be marked as fully complete for public commercial launch until the following items are remediated in the upcoming roadmap phases:
1. **Phase 7 (Privacy Hygiene):** Strip `authInfo` (email/UID) from `handleFirestoreError` in `src/firebase.ts` and ensure `signOut()` clears `sessionStorage` keys.
2. **Phase 8 (DPDP Act Compliance):** Add `/privacy` and `/terms` pages, onboarding consent checkboxes, and owner export/deletion request endpoints.
