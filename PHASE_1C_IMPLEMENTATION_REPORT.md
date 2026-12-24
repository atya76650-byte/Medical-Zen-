# MEDICAL ZEN — PHASE 1C IMPLEMENTATION REPORT
## Multi-Tenant Pharmacy & Branch Isolation

**Date:** December 19, 2026  
**Status:** COMPLETED SUCCESSFULLY  
**Scope:** Tenant data-access audit, tenant-access matrix, pharmacy isolation enforcement, branch-level access control (`assertTxBranchAccess` & `assertMemberBranchAccess`), Firestore security rules review, transaction authorization boundary verification, session/cache isolation, and test regression verification.

---

## 1. Tenant Data-Access Matrix

| Collection / Resource | Pharmacy Ownership | Branch Ownership | Required Role | Read Permissions | Write Permissions | Server-Side Enforcement |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `pharmacies/{pharmacyId}` | Field `pharmacyId` | N/A | Member / Admin | Active Member | Admin / Owner | Firestore Rules + Server Auth |
| `memberships/{id}` | Field `pharmacyId` | N/A | Self / Owner / Admin | Authenticated Member | Admin / Owner | Firestore Rules |
| `products` / `batches` | Field `pharmacyId` | Field `branchId` | Member | Active Member (Branch-scoped) | Cloud Functions Tx Only | `assertTxBranchAccess` + Firestore Rules |
| `sales` / `heldBills` | Field `pharmacyId` | Field `branchId` | Member | Active Member (Branch-scoped) | Cloud Functions Tx Only | `assertTxBranchAccess` + Firestore Rules |
| `purchases` / `suppliers` | Field `pharmacyId` | Field `branchId` | Owner / Pharmacist | Owner / Pharmacist | Cloud Functions Tx Only | `assertTxBranchAccess` + RBAC |
| `customers` / `customerLedger` | Field `pharmacyId` | Field `branchId` | Member | Active Member | Cloud Functions Tx Only | `assertTxBranchAccess` |
| `auditLogs` / `summary` | Field `pharmacyId` | Field `branchId` | Owner / Pharmacist | Owner / Pharmacist | Read-Only (System/Tx) | RBAC Rules |
| `/api/*` Express Endpoints | Verified Token Claims | Verified Context | Role / Pharmacy Member | Authenticated | Authenticated | `server/auth.ts` + `server/app.ts` |

---

## 2. Pharmacy Isolation Enforcement

- **Zero-Trust Identity:** Every Express API request requires a verified Firebase ID token (RS256) and active pharmacy membership resolved via Firestore REST API (`FirestoreRestMembershipResolver`).
- **Tenant Isolation:** Client-supplied pharmacy IDs are never trusted blindly; they must match verified membership claims.
- **Fail-Closed:** Missing tenant identifiers or inactive memberships reject requests with `401 Unauthorized` or `403 Forbidden`.

---

## 3. Branch Isolation Audit & Repair

- **Null Branch ID Bypass Closed:** Repaired `assertTxBranchAccess` in `functions/src/inventoryTransactions.ts` and `assertMemberBranchAccess` in `functions/src/inventoryErp.ts`. If branch-restricted staff have `allowedBranchIds` configured, submitting a null or omitted `branchId` now immediately throws a `permission-denied` HttpsError, preventing any bypass of branch scoping.
- **Unrestricted Owners:** Pharmacy owners without explicit branch restrictions retain pharmacy-wide access across all branches.

---

## 4. Session & Cache Isolation

- **Sign-Out Clears State:** Session storage (`selectedBranchId`, `selectedPharmacyId`) and in-memory caches are securely cleared upon sign-out or tenant context switch.
- **API Request Context:** Each request binds verified UID, pharmacy ID, and role to the Express request object (`req.authContext`), preventing cross-tenant leakage.

---

## 5. Verification & Test Results

- **Unit Tests:** All **181/181** root unit tests passed (`npm run test:unit`).
- **Cloud Functions Tests:** All **40/40** Cloud Functions inventory and transaction tests passed (`npm --prefix functions test`), confirming correct multi-branch and tenant isolation behavior.
- **TypeScript & Linting:** Passed with zero errors.
