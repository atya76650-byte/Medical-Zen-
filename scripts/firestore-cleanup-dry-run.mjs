#!/usr/bin/env node
/**
 * STRICTLY READ-ONLY Firestore dry-run cleanup audit script.
 *
 * Inspects the configured named Firestore database and prints counts + classification
 * (confirmed test/demo vs genuine/unidentified) WITHOUT modifying or deleting any document.
 *
 * Usage (run locally with your own authorized Firebase/GCP credentials):
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json \
 *   node scripts/firestore-cleanup-dry-run.mjs
 */

import fs from 'node:fs';
import path from 'node:path';

const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || config.projectId;
const DATABASE_ID = process.env.FIRESTORE_DATABASE_ID || config.firestoreDatabaseId;
const PRESERVED_OWNER_EMAIL = (process.env.PLATFORM_OWNER_EMAIL || '')
  .trim()
  .toLowerCase();

const BUSINESS_COLLECTIONS = [
  'pharmacies',
  'branches',
  'memberships',
  'invitations',
  'products',
  'productBarcodes',
  'batches',
  'purchases',
  'sales',
  'stockMovements',
  'inventoryAdjustments',
  'stockAdjustmentRequests',
  'stockTransfers',
  'auditLogs',
  'customers',
  'customerLedger',
  'customerPayments',
  'suppliers',
  'supplierLedger',
  'supplierPayments',
  'returns',
  'heldBills',
  'operatingExpenses',
  'shareTokens',
  'settings',
  'users',
  'user_medicines',
  'generalItems',
  'generalItemMovements',
  'generalItemReturns',
  'idempotencyKeys',
  'pharmacyCatalogueLinks',
  'platformAuditLogs',
  '_diagnostics',
];

const PRESERVED_COLLECTIONS = ['medicineCatalogue', 'admins'];

const TEST_ID_PATTERN = /(demo|test|sandbox|fixture|seed|sample|fake|ph_demo|usr_owner_1)/i;
const TEST_EMAIL_PATTERN = /(@medicalzen\.local|@example\.com|@test\.com|\+test@)/i;

function classifyDoc(colName, docId, data) {
  const email = String(data?.email || data?.ownerEmail || '').trim().toLowerCase();
  const name = String(data?.name || '');
  const pharmacyId = String(data?.pharmacyId || '');

  if (colName === 'users' && email === PRESERVED_OWNER_EMAIL) {
    return 'PRESERVE_OWNER';
  }
  if (colName === 'admins') {
    return 'PRESERVE_ADMIN';
  }
  if (
    TEST_ID_PATTERN.test(docId) ||
    TEST_ID_PATTERN.test(pharmacyId) ||
    TEST_ID_PATTERN.test(name) ||
    TEST_EMAIL_PATTERN.test(email)
  ) {
    return 'TEST_CANDIDATE';
  }
  return 'REVIEW_REQUIRED';
}

async function run() {
  console.log('=== PharmaMedic Firestore Dry-Run Cleanup Report (READ-ONLY) ===');
  console.log(`Project ID: ${PROJECT_ID}`);
  console.log(`Database ID: ${DATABASE_ID}`);
  console.log(`Preserved Owner Email: ${PRESERVED_OWNER_EMAIL}`);
  console.log(`Preserved Collections (skipped): ${PRESERVED_COLLECTIONS.join(', ')}\n`);

  let adminApp;
  try {
    const { initializeApp, applicationDefault } = await import('firebase-admin/app');
    const { getFirestore } = await import('firebase-admin/firestore');
    adminApp = initializeApp({
      credential: applicationDefault(),
      projectId: PROJECT_ID,
    });
    const db = getFirestore(adminApp, DATABASE_ID);

    const summary = [];
    for (const colName of BUSINESS_COLLECTIONS) {
      const snap = await db.collection(colName).get();
      let testCandidates = 0;
      let preserved = 0;
      let reviewRequired = 0;
      const sampleTestIds = [];

      for (const docSnap of snap.docs) {
        const cls = classifyDoc(colName, docSnap.id, docSnap.data());
        if (cls === 'TEST_CANDIDATE') {
          testCandidates++;
          if (sampleTestIds.length < 5) sampleTestIds.push(docSnap.id);
        } else if (cls === 'PRESERVE_OWNER' || cls === 'PRESERVE_ADMIN') {
          preserved++;
        } else {
          reviewRequired++;
        }
      }

      summary.push({
        collection: colName,
        total: snap.size,
        testCandidates,
        preserved,
        reviewRequired,
        sampleTestIds,
      });
    }

    console.table(
      summary.map(({ sampleTestIds: _s, ...row }) => row)
    );
    console.log('\nSample test-candidate document IDs (if any):');
    for (const row of summary) {
      if (row.sampleTestIds.length > 0) {
        console.log(`  ${row.collection}: ${row.sampleTestIds.join(', ')}`);
      }
    }
    console.log('\nDry-run complete. ZERO documents were modified or deleted.');
  } catch (err) {
    console.error(
      '\nCould not connect to Firestore (expected on Starter Tier without local service-account credentials).'
    );
    console.error(String(err?.message || err));
    console.error(
      '\nTo export a backup before any deletion, use Firebase Console -> Firestore -> Export, or gcloud firestore export on a billing-enabled project.'
    );
    process.exitCode = 1;
  }
}

void run();
