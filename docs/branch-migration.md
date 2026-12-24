# Reversible Multi-Branch Schema Migration Plan

## Overview

Medical Zen uses a **Single-Organization Multi-Branch** model:
- **Shared Organization Master Data** (`pharmacyId`-scoped): `products`, `productBarcodes`, `suppliers`, `customers`, `pharmacyCatalogueLinks`, `settings`.
- **Branch-Isolated Operational & Ledger Data** (`pharmacyId` + `branchId`-scoped): `batches`, `purchases`, `sales`, `stockMovements`, `inventoryAdjustments`, `returns`, `heldBills`, `stockTransfers`, `customerPayments`, `supplierPayments`.

To upgrade an existing single-store pharmacy into multi-branch mode **without breaking legacy references or historical ledgers**, all branch migrations execute as deterministic, tag-tracked, reversible operations.

---

## 4-Phase Migration Lifecycle

### Phase 0 — Pre-Flight Dry-Run (`planBranchMigration`)
1. Verify caller is an active **Owner** (`memberships/{pharmacyId}_{uid}.role === 'owner'`).
2. Inspect `branches` for the pharmacy. Identify or prepare the default primary branch (`MAIN`).
3. Scan `batches`, `purchases`, `sales`, `stockMovements`, `returns`, and `heldBills` for documents where `branchId` is `null` or undefined.
4. Confirm shared master collections (`products`, `suppliers`, `customers`) remain organization-wide (they are **never** duplicated per branch).
5. Return exact document counts per collection before making any write.

### Phase 1 — Default Branch Provisioning
1. If no default branch exists, create a default active branch (`code: 'MAIN'`, `isDefault: true`) using the primary pharmacy address, phone, GSTIN, and Drug Licence metadata.
2. Update `settings/{pharmacyId}` with `enableBranches: true` and `defaultBranchId`.

### Phase 2 — Deterministic Backfill (`action: 'apply'`)
1. Generate a unique migration ID (e.g. `brmig_<timestamp>`).
2. For each unbranched operational document (`branchId == null || !branchId`) across:
   - `batches`
   - `purchases`
   - `sales`
   - `stockMovements`
   - `returns`
   - `heldBills`
   Set `{ branchId: defaultBranchId, branchMigrationId: migrationId }`.
3. **Why legacy `batchId` document keys are preserved**: Existing `sales.lines[].batchId`, `stockMovements[].batchId`, and `returns.lines[].batchId` reference those document IDs directly. Preserving the document ID while tagging `branchId: defaultBranchId` keeps every historical reference and per-batch reconciliation 100% intact.
4. For newly inwarded or transferred stock across branches, batch IDs use branch-isolated deterministic keys:
   - Default/legacy fallback: checks `${pharmacyId}_${branchId}_${productId}_${batchKey}`, and falls back to legacy `${pharmacyId}_${productId}_${batchKey}` **only** if `existingBatch.branchId === branchId`.
   - Different branches with the same manufacturer batch number receive distinct `batches` documents (`${pharmacyId}_${branchId}_${productId}_${batchKey}`), preventing cross-branch batch merging.
5. Append an immutable `auditLogs` entry (`action: 'branch_migration_apply'`) recording `migrationId`, `defaultBranchId`, and per-collection counts.

### Phase 3 — Post-Migration Verification
1. Verify all `batches` belonging to `defaultBranchId` pass `reconcileBatchStock` (recorded `quantityOnHand` === sum of `stockMovements.quantityDelta`).
2. Verify no branch-scoped active sale or transfer can select a batch from another branch.

### Phase 4 — Reversible Rollback (`action: 'rollback'`)
1. Owner supplies `migrationId` (or rolls back the latest `lastBranchMigrationId` stored in `settings/{pharmacyId}`).
2. Query documents across `batches`, `purchases`, `sales`, `stockMovements`, `returns`, and `heldBills` where `branchMigrationId === migrationId`.
3. Reset `branchId: null` and clear `branchMigrationId: null` on those tagged documents, and optionally disable `enableBranches: false` if no multi-branch transfers or secondary-branch batches exist.
4. Record `auditLogs` entry (`action: 'branch_migration_rollback'`).

---

## Staff Branch Access Isolation
- `Membership.allowedBranchIds?: string[] | null`:
  - `null` / empty / omitted for `owner`: authorized for all branches of the pharmacy organization.
  - Non-empty `string[]` for `pharmacist` / `cashier`: staff member may only query/select/transact within their assigned branches.
- Server transactions (`postSale`, `postPurchase`, `adjustInventoryStock`, `dispatchStockTransfer`, `receiveStockTransfer`) verify both `batch.branchId === requestedBranchId` and caller `allowedBranchIds` authorization.
