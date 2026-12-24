# Medical Zen — Unified Medicine Catalogue Architecture & Migration Guide

## 1. Three-Tier Domain Architecture

Medical Zen strictly separates global clinical/reference metadata from pharmacy-specific financial inventory and stock lots:

| Tier | Authoritative Store | Scope | Writable By | Purpose |
|---|---|---|---|---|
| **Global Medicine Catalogue** | `medicineCatalogue` (Firestore) + `server-data/indian_medicines_250k.csv.gz` (253,973 Indian reference index via Express) | Global shared reference | Cloud Functions / Admin CLI scripts only (`allow read, write: if false;` in `firestore.rules`) | Stores medicine identity (`name`, `brandStem`, `genericName`, `strength`, `dosageForm`, `manufacturer`, `packSize`, `unitsPerPack`, reference `mrpPaise`, known `barcodes`, `isDiscontinued`, `verified`, `source`). Never holds pharmacy stock quantities, purchase prices, or tenant edits. |
| **Pharmacy Product** | `products` + `productBarcodes` (Firestore) | Per-pharmacy (`pharmacyId`) | `addFromCatalogue`, `createManualMedicine`, `upsertProduct`, `linkBarcode`, `bulkImportPharmacyProducts` CFs (Owner / Pharmacist only) | A medicine SKU that a specific pharmacy chooses to stock, with pharmacy-level selling MRP (`mrpPaise`), GST slab (`gstPercent`), Schedule H flag, `lowStockThreshold`, and verified barcode bindings (`{pharmacyId}_{barcode}`). |
| **Batch** | `batches` (Firestore) | Per-pharmacy, per-product (`{pharmacyId}_{productId}_{batchKey}`) | `postPurchase`, `postSale`, `cancelSale`, `changeBatchStatus`, `createReturn` CFs | Pharmacy stock lot containing `batchNumber`, optional `mfgDate`, `expiryDate`, `purchasePricePaise`, `sellingPricePaise`, `quantityOnHand`, `supplierId`, `status`. |

### Deprecated Collections
- **`medicine_catalog`**: Legacy client-writable collection. Locked down via `firestore.rules` (`allow read, write: if false;`) and removed from all frontend services and bulk import flows.
- **`user_medicines`**: Personal user medicine cabinet ONLY (strictly isolated by `userId`), never used to represent pharmacy inventory or batches.

---

## 2. Field Transformation Mapping (`medicine_catalog` -> `medicineCatalogue`)

| Legacy Field (`medicine_catalog`) | Authoritative Field (`medicineCatalogue`) | Transformation Rule |
|---|---|---|
| `id` | `catalogueId` (Document ID) | Deterministic SHA-256 ID: `cat_<source>_<sha256_16(name|strength|manufacturer|packSize)>` so re-runs are 100% idempotent. |
| `brandName` | `name` / `nameLower` / `brandStem` | Trimmed string; lowercased index; `brandStem` extracted excluding dosage-form & numeric strength suffixes so `"Dolo"` never matches `"Dolopar"`. |
| `genericSalt` | `genericName` / `genericNameLower` | Trimmed composition text + lowercased mirror. |
| `strength` | `strength` | Preserved or inferred from salt/name; defaults to `"Standard"` if absent. |
| `dosageForm` | `dosageForm` | Normalized into strict enum: `tablet`, `capsule`, `syrup`, `injection`, `cream`, `drops`, `other`. |
| `manufacturer` | `manufacturer` | Trimmed manufacturer name. |
| `packSize` | `packSize`, `unitsPerPack` | Parses integer unit count from pack label (e.g. `"strip of 15 tablets"` -> `unitsPerPack: 15`). |
| `mrp` (INR float) | `mrpPaise` (integer) | `Math.round(mrp * 100)` converted safely into integer paise. |
| `barcode`, `linkedBarcodes[]` | `barcodes[]` | Deduplicated array containing only valid 8–14 digit numeric GTIN/EAN barcodes. |
| *(generated)* | `searchPrefixes[]` | Token prefixes (length 2–20, max 200 entries) across `name`, `genericName`, and `strength`. |
| `source` | `verified`, `source` | Preserves existing `verified: true` records unless `--force-verified` is passed; unverified OCR/CSV rows merge barcodes cleanly without overwriting verified clinical data. |

---

## 3. Running the Idempotent Migration Script

```bash
# 1. Dry run migration of starter verified Indian medicines + any legacy medicine_catalog records
npx tsx scripts/migrate-catalogue.ts --include-seed --from-legacy --dry-run

# 2. Execute migration into magnificent-handbook-15wls / ai-studio-medicalzen-b8f43809-898e-402c-bcd0-6612d15039ec
npx tsx scripts/migrate-catalogue.ts --include-seed --from-legacy --remap-products

# 3. Optionally ingest additional records from the 253,973 Indian reference CSV
npx tsx scripts/migrate-catalogue.ts --csv server-data/indian_medicines_250k.csv.gz --csv-limit 5000
```
