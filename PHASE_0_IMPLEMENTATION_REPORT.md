# Medical Zen — Phase 0 Implementation Report

**Scope:** Phase 0 only (Architecture decision baseline, TypeScript build repair, `logScanAuditEvent` export, unit-test script repair, emulator database ID alignment, dependency baseline audit, and local verification).  
**Status:** **PHASE 0 COMPLETE (local codebase & builds)** — Live Firebase deployment/billing checks remain **UNVERIFIED**; emulator tests remain **BLOCKED** (Java runtime unavailable).  
**Next Phase:** Stopped after Phase 0 as instructed. Phase 1 has **NOT** been started.

---

## 1. Architecture & Firebase Configuration Verification

| Item | Verified Value / Source | Status |
|---|---|---|
| Firebase project ID | `magnificent-handbook-15wls` (`.firebaserc`, `firebase-applet-config.json`) | Verified locally |
| Named Firestore database ID | `ai-studio-remixremixmedica-e58a6c6c-7327-4ef7-8c05-31ef88cab16f` (`firebase.json`, `firebase-applet-config.json`, `scripts/run-emulator-tests.mjs`, `tests/firebase.emulator.test.ts`) | Verified locally |
| Cloud Functions region | `asia-northeast1` (`functions/src/index.ts`, `catalogue.ts`, `inventoryErp.ts`, `operations.ts`) | Verified locally |
| Admin DB resolution | `functions/src/firebaseAdmin.ts` reads `firestoreDatabaseId` from `firebase-applet-config.json` (no hardcoded stale ID) | Verified locally |
| Emulator project ID guard | `demo-medicalzen` strictly enforced in `scripts/run-emulator-tests.mjs` and `tests/firebase.emulator.test.ts` | Verified locally |
| Live Firebase billing tier (Spark vs Blaze) | Requires Firebase Console / authenticated GCP billing check | **UNVERIFIED** |
| Deployed Cloud Functions in `asia-northeast1` | Requires authenticated `firebase functions:list` / Console check (including updated `logScanAuditEvent`) | **UNVERIFIED** |
| Live deployed Firestore rules & composite indexes | Requires authenticated Console / CLI check | **UNVERIFIED** |
| Live `GEMINI_API_KEY` secret & budget alerts | Requires Console / Cloud Secret Manager check | **UNVERIFIED** |
| Git repository status | Not a git repository (`fatal: not a git repository`) | Noted |

> No credentials, API keys, tokens, or service-account files were printed, modified, or created. No billing settings or live Firebase resources were modified.

---

## 2. Files Modified & Created

### Modified Application / Test / Config Files
1. **`src/types/pharmacy.ts`** — Added exported `ScanStaffDecision` union and `ScanAuditEventPayload` interface matching `LogScanAuditEventSchema` in `functions/src/operations.ts` verbatim (no `any`).
2. **`src/services/store.tsx`** — Imported `ScanAuditEventPayload` and `logScanAuditRemote`; declared `logScanAudit` on `PharmacyContextType`; implemented `logScanAudit` (appends to `demoAuditLogs` in demo mode; calls `logScanAuditRemote` in live mode with active `pharmacyId` and resolved `branchId`, failing softly via `console.warn` so audit logging errors never interrupt pharmacist scan review/cancel flows); exposed `logScanAudit` on `PharmacyContext.Provider`.
3. **`src/services/medicineCatalogService.ts`** — Imported `Batch`, `ParsedScanPayload`/`parseScanPayload`, and `CatalogueComparisonResult`/`VerificationEvidence`/`compareScannedWithCatalogue`/`verifyMedicinePayload`; added `parsedPayload`, `verification`, and `comparison` to `LookupResult`; added optional `symbology?: string | null` and `existingBatches?: Batch[]` to `runMedicineIdentificationPipeline`; added local `buildScanEvidence` helper and populated all 3 evidence fields across all 6 return branches without altering existing barcode lookup logic.
4. **`functions/src/index.ts`** — Added `logScanAuditEvent` to the Stage 14 re-export block from `./operations`.
5. **`package.json`** — Updated **only** `scripts["test:unit"]` to include all **30** non-emulator `.test.ts` files (adding the **10** omitted suites discovered during verification). Zero dependency versions were modified.
6. **`scripts/run-emulator-tests.mjs`** — Updated `TARGET_DATABASE_ID` from stale `ai-studio-medicalzen-b8f43809-898e-402c-bcd0-6612d15039ec` to `ai-studio-remixremixmedica-e58a6c6c-7327-4ef7-8c05-31ef88cab16f`.
7. **`tests/firebase.emulator.test.ts`** — Updated `TARGET_DATABASE_ID` from stale `ai-studio-medicalzen-b8f43809-898e-402c-bcd0-6612d15039ec` to `ai-studio-remixremixmedica-e58a6c6c-7327-4ef7-8c05-31ef88cab16f`.

### Documentation Created / Updated
8. **`PHASE_0_IMPLEMENTATION_REPORT.md`** — This report.
9. **`MEDICAL_ZEN_FINAL_BUILD_ROADMAP.md`** — Updated Phase 0 status and exact test/audit metrics.

---

## 3. Defects Repaired

### 3.1 Root TypeScript Errors (10 → 0)
All 10 baseline TypeScript errors involving `ScanAuditEventPayload`, `ScanStaffDecision`, `logScanAudit`, and `LookupResult` / `runMedicineIdentificationPipeline` fields (`parsedPayload`, `verification`, `comparison`, `symbology`, `existingBatches`) were fixed cleanly with strict types — **zero** `any`, `@ts-ignore`, unsafe casts, or deleted checks.

### 3.2 Missing Cloud Function Export
`logScanAuditEvent` (already implemented in `functions/src/operations.ts`) is now exported from `functions/src/index.ts`. Verified post-build:
- `require('./functions/lib/index.js').logScanAuditEvent` → `function`.

### 3.3 Omitted Unit Test Suites (6 noted originally → 10 actually found)
Root `package.json` `test:unit` previously ran 20 files. Workspace scan found **31** `.test.*` files total (30 unit tests + `tests/firebase.emulator.test.ts`). The **10** omitted non-emulator unit test files now included in `npm run test:unit` are:
1. `src/domain/callableErrors.test.ts`
2. `src/domain/canonicalOwner.test.ts`
3. `src/domain/inventoryIntelligence.test.ts`
4. `src/domain/scanPayloadParser.test.ts`
5. `src/domain/subscription.test.ts`
6. `src/domain/userProfile.test.ts`
7. `src/domain/verificationService.test.ts`
8. `server/aiControls.test.ts`
9. `functions/src/pharmacyRegistration.test.ts`
10. `functions/src/platformAdmin.test.ts`

(`tests/firebase.emulator.test.ts` remains intentionally excluded from `test:unit`.)

### 3.4 Stale Firestore Database ID
Replaced `ai-studio-medicalzen-b8f43809-898e-402c-bcd0-6612d15039ec` in the only 2 code/config occurrences (`scripts/run-emulator-tests.mjs:5`, `tests/firebase.emulator.test.ts:54`). Post-edit grep across the codebase (excluding `.md` reports, `node_modules`, `dist`, `.git`) returned **zero** remaining references.

---

## 4. Local Verification Results

| Check | Command | Result | Details |
|---|---|---|---|
| Root TypeScript check | `npm run lint` (`tsc --noEmit`) | **PASS** | Exit 0, 0 errors |
| Applet lint check | `lint_applet` | **PASS** | Exit 0, 0 errors |
| Root production build | `npm run build` | **PASS** | Vite 8.3.4 built in 3.87s (`dist/` + PWA SW) & `esbuild server.ts` → `server.js` (91.3 kB). Note chunk warning: `dist/assets/App-DbFr9tq6.js` is 2,298.02 kB (gzip 509.80 kB). |
| Applet compile check | `compile_applet` | **PASS** | Build succeeded |
| Functions build + export | `npm --prefix functions run build` + `require` check | **PASS** | Exit 0; `typeof logScanAuditEvent === 'function'` |
| Root unit test suite | `npm run test:unit` (all 30 files) | **PASS** | **167 / 167 passed**, 0 failed, 0 skipped (14.07 s) |
| Functions test script | `npm --prefix functions test` (4 files in `functions/package.json`) | **PASS** | **40 / 40 passed**, 0 failed, 0 skipped (3.74 s) |
| Firestore rules ESLint | `npx eslint firestore.rules` | **PASS** | Exit 0, 0 errors |
| Emulator test suite | `npm run test:emulator` | **BLOCKED** | `java` is not installed (`JAVA_MISSING`) in this container; Firebase CLI `15.39.0` is present. Cannot start Firestore/Auth/Storage emulators here. Never run against production. |

---

## 5. Dependency Baseline & Lockfile Audit (No Upgrades Applied)

### Lockfile Inventory
- **Root:** Uses **`bun.lock`** (managed by **Bun `1.4.5`**); **no `package-lock.json`**. Because Bun is the active root package manager and `bun audit` runs natively against `bun.lock`, generating a parallel `package-lock.json` was intentionally skipped to avoid conflicting dual lockfiles.
- **`functions/`:** Uses **`functions/package-lock.json`** (managed by npm).

### Root Vulnerabilities (`bun audit` — 17 total: 2 critical, 7 high, 6 moderate, 2 low)
| Package | Installed | Severity | Exposure Context |
|---|---|---|---|
| `vite` (direct) | `8.3.4` | Critical | Dev server RCE (`GHSA-p4f5-76q4-ffq7`, fix `<8.3.7` — patch bump in dev/build toolchain) |
| `cross-spawn` (transitive via `eslint`, `vite-plugin-pwa`) | `7.0.6` | Critical / High | Windows-only command/argument injection (dev/build toolchain) |
| `body-parser` (transitive via `express`) | `1.20.8` | High | Compressed request DoS (`<1.20.9` — runtime Express path) |
| `ws` (transitive via `@google/genai`) | `8.22.0` | High | Unbounded pong DoS (`<8.23.0` — runtime dependency) |
| `react-router` (transitive via `react-router-dom`) | `7.18.4` | High | SSR route expansion DoS & turbo-stream prototype pollution (`<7.18.5`) |
| `@grpc/grpc-js` (transitive via `firebase`) | `1.9.16` | High / Low | AuthContext/error disclosure (`<1.13.6`) |
| `glob`, `minimatch`, `semver`, `terser`, `serialize-javascript` | various | Moderate / Low | Dev/build toolchain (except `terser` sourcemap warning) |

### Functions Production Vulnerabilities (`npm --prefix functions audit --omit=dev` — 16 total: 1 critical, 4 high, 11 moderate)
| Package | Direct? | Severity | Fix Type |
|---|---|---|---|
| `websocket-driver` (`<=0.8.2`) | No | Critical | Non-breaking transitive update |
| `ws` (`8.0.0 - 8.22.2`) | No | High | Non-breaking transitive update |
| `body-parser` (`<1.20.9`) | No | High | Non-breaking transitive update |
| `node-forge` (`<=1.4.3`) | No | High | Non-breaking transitive update |
| `zod` (`<4.6.6`, installed `^3.24.2`) | **Yes** | High | **Major** (`4.6.7`) — requires schema compatibility review |
| `fast-xml-parser`, `gaxios`, `semver` | No | Moderate | Non-breaking transitive updates |
| `firebase-admin` (`^12.7.0`) | **Yes** | Moderate | **Major** (`14.7.0`) — pulls fixes for `@google-cloud/firestore`, `@google-cloud/storage`, `google-gax`, `retry-request`, `teeny-request`, `uuid` |
| `firebase-functions` (`^5.1.1`) | **Yes** | Moderate | **Major** (`7.4.1`) |

### Separate Dependency Remediation Plan (For Approval in Phase 2)
1. **Batch A — Safe non-breaking patch updates (low risk):**
   - Root: bump `vite` (`8.3.4` → `>=8.3.7`), `react-router-dom`/`react-router` (`>=7.18.5`), `body-parser` (`>=1.20.9`), `ws` (`>=8.23.0`) via Bun within compatible ranges (verify `npm run lint`, `npm run build`, `npm run test:unit`).
   - `functions/`: targeted lockfile updates for non-breaking transitive advisories (`websocket-driver`, `ws`, `body-parser`, `node-forge`, `fast-xml-parser`, `gaxios`, `semver`).
2. **Batch B — Controlled major upgrades (requires dedicated PR & emulator verification):**
   - Evaluate `zod` v3 → v4 migration in `functions/src/` (root already uses `zod ^4.6.7`, aligning versions reduces drift).
   - Evaluate `firebase-admin` v12 → v14 and `firebase-functions` v5 → v7 against Node runtime compatibility (`functions/package.json` currently targets `"node": "20"`).
3. **Standardize CI lockfile policy:** Document Bun (`bun.lock`) for root and npm (`functions/package-lock.json`) for Cloud Functions — do not run indiscriminate `npm audit fix --force`.

---

## 6. Minor Hygiene Findings Noted (Deferred — Out of Phase 0 Scope)
- **Leftover compiled artifacts:** `functions/lib/backups.js` and `functions/lib/backups.test.js` exist with no matching `.ts` source file in `functions/src/`.
- **`functions/package.json` `test` script:** Only lists 4 of the 6 test files in `functions/src/` (missing `pharmacyRegistration.test.ts` and `platformAdmin.test.ts`, though both are now executed by root `npm run test:unit`).
- **Large frontend chunk:** `dist/assets/App-DbFr9tq6.js` is 2.30 MB (510 kB gzipped); code splitting can be addressed in a later optimization phase.
- **No `.git` directory:** Workspace is not under git version control here.

---

## 7. Sign-Off Gate Before Phase 1
- **Phase 0 local acceptance criteria:** All met (`lint`, `build`, `functions build` + `logScanAuditEvent` export, `test:unit` 167/167, `functions test` 40/40, `firestore.rules` ESLint, zero stale DB IDs).
- **Still pending externally (do not assume passed):** Live Firebase Console verification (billing tier, deployed functions, live rules/indexes, secrets) and JDK 21+ runner to execute `npm run test:emulator`.
- **Awaiting explicit approval before starting Phase 1.**
