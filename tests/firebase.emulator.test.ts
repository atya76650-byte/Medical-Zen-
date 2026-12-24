import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { initializeApp, deleteApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  type Auth,
} from 'firebase/auth';
import {
  getFirestore as getClientFirestore,
  connectFirestoreEmulator,
  doc as clientDoc,
  setDoc as clientSetDoc,
  getDoc as clientGetDoc,
  updateDoc as clientUpdateDoc,
  deleteDoc as clientDeleteDoc,
  writeBatch as clientWriteBatch,
  serverTimestamp as clientServerTimestamp,
  terminate as terminateClientFirestore,
  type Firestore as ClientFirestore,
} from 'firebase/firestore';
import {
  getFunctions,
  connectFunctionsEmulator,
  httpsCallable,
  type Functions,
} from 'firebase/functions';
import {
  getStorage,
  connectStorageEmulator,
  ref as storageRef,
  getBytes as storageGetBytes,
  uploadString as storageUploadString,
  type FirebaseStorage,
} from 'firebase/storage';
import { validateClientFirebaseConfig } from '../src/lib/firebaseConfig.ts';

const require = createRequire(import.meta.url);
const admin = require('../functions/node_modules/firebase-admin');
const { getFirestore: getAdminFirestore } = require('../functions/node_modules/firebase-admin/lib/firestore');

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const rawAppletConfig = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'firebase-applet-config.json'), 'utf8')
);

const DEMO_PROJECT_ID = 'demo-medicalzen';
const TARGET_DATABASE_ID = String(rawAppletConfig.firestoreDatabaseId || '').trim();
const DEMO_STORAGE_BUCKET = `${DEMO_PROJECT_ID}.appspot.com`;

function parseHostPort(rawHost: string | undefined, fallbackPort: number): [string, number] {
  const val = (rawHost || '').trim();
  const [host, portStr] = val.split(':');
  return [host || '127.0.0.1', Number(portStr || fallbackPort)];
}

function assertEmulatorEnvironment() {
  const missing: string[] = [];
  if (!process.env.FIRESTORE_EMULATOR_HOST) missing.push('FIRESTORE_EMULATOR_HOST');
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST) missing.push('FIREBASE_AUTH_EMULATOR_HOST');
  if (!process.env.FIREBASE_STORAGE_EMULATOR_HOST) missing.push('FIREBASE_STORAGE_EMULATOR_HOST');
  if (missing.length > 0) {
    throw new Error(
      `Emulator environment variables missing (${missing.join(', ')}). Run via \`npm run test:emulator\` or \`firebase emulators:exec --project ${DEMO_PROJECT_ID} "npm run test:emulator"\`.`
    );
  }
  const activeProj = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
  assert.equal(
    activeProj,
    DEMO_PROJECT_ID,
    `Emulator tests must run on "${DEMO_PROJECT_ID}", got "${activeProj}"`
  );
}

assertEmulatorEnvironment();

async function createIsolatedClientSession(label: string): Promise<{
  app: FirebaseApp;
  auth: Auth;
  db: ClientFirestore;
  functions: Functions;
  storage: FirebaseStorage;
}> {
  const app = initializeApp(
    {
      projectId: DEMO_PROJECT_ID,
      appId: rawAppletConfig.appId,
      apiKey: rawAppletConfig.apiKey || 'demo-api-key',
      authDomain: `${DEMO_PROJECT_ID}.firebaseapp.com`,
      storageBucket: DEMO_STORAGE_BUCKET,
    },
    `emu-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  );

  const auth = getAuth(app);
  const [authHost, authPort] = parseHostPort(process.env.FIREBASE_AUTH_EMULATOR_HOST, 9099);
  connectAuthEmulator(auth, `http://${authHost}:${authPort}`, { disableWarnings: true });

  const db = getClientFirestore(app, TARGET_DATABASE_ID);
  const [fsHost, fsPort] = parseHostPort(process.env.FIRESTORE_EMULATOR_HOST, 8080);
  connectFirestoreEmulator(db, fsHost, fsPort);

  const functions = getFunctions(app, 'asia-northeast1');
  const [fnHost, fnPort] = parseHostPort(process.env.FUNCTIONS_EMULATOR_HOST || '127.0.0.1:5001', 5001);
  connectFunctionsEmulator(functions, fnHost, fnPort);

  const storage = getStorage(app, `gs://${DEMO_STORAGE_BUCKET}`);
  const [stHost, stPort] = parseHostPort(process.env.FIREBASE_STORAGE_EMULATOR_HOST, 9199);
  connectStorageEmulator(storage, stHost, stPort);

  return { app, auth, db, functions, storage };
}

async function cleanupClientSession(session: {
  app: FirebaseApp;
  db: ClientFirestore;
}) {
  await terminateClientFirestore(session.db).catch(() => {});
  await deleteApp(session.app).catch(() => {});
}

describe('Medical Zen Firebase Local Emulator Suite (demo-medicalzen)', () => {
  let adminApp: any;
  let adminAuth: any;
  let adminDb: any;

  let anonSession: Awaited<ReturnType<typeof createIsolatedClientSession>>;
  let unverifiedSession: Awaited<ReturnType<typeof createIsolatedClientSession>>;
  let ownerASession: Awaited<ReturnType<typeof createIsolatedClientSession>>;
  let pharmacistASession: Awaited<ReturnType<typeof createIsolatedClientSession>>;
  let cashierASession: Awaited<ReturnType<typeof createIsolatedClientSession>>;
  let ownerBSession: Awaited<ReturnType<typeof createIsolatedClientSession>>;
  let tempStaffSession: Awaited<ReturnType<typeof createIsolatedClientSession>>;

  let ownerAUid = '';
  let pharmacistAUid = '';
  let cashierAUid = '';
  let ownerBUid = '';
  let tempStaffUid = '';
  let unverifiedUid = '';

  let pharmacyAId = '';
  let pharmacyBId = '';
  let prodPanId = '';
  let prodScheduleHId = '';
  let prodCatId = '';
  let batchPan1Id = '';
  let batchPan2Id = '';
  let batchSchedId = '';
  let sale1Id = '';
  let sale1ShareToken = '';

  const runSuffix = Date.now().toString(36);
  const ownerAEmail = `owner.a.${runSuffix}@medicalzen.test`;
  const pharmacistAEmail = `pharmacist.a.${runSuffix}@medicalzen.test`;
  const cashierAEmail = `cashier.a.${runSuffix}@medicalzen.test`;
  const ownerBEmail = `owner.b.${runSuffix}@medicalzen.test`;
  const tempStaffEmail = `temp.staff.${runSuffix}@medicalzen.test`;
  const unverifiedEmail = `unverified.${runSuffix}@medicalzen.test`;
  const password = 'TestPassword#2026';

  before(async () => {
    const clientCfg = validateClientFirebaseConfig(rawAppletConfig);
    assert.equal(clientCfg.firestoreDatabaseId, TARGET_DATABASE_ID);

    adminApp = admin.initializeApp(
      {
        projectId: DEMO_PROJECT_ID,
        storageBucket: DEMO_STORAGE_BUCKET,
      },
      `emu-admin-${runSuffix}`
    );
    adminAuth = adminApp.auth();
    adminDb = getAdminFirestore(adminApp, TARGET_DATABASE_ID);
    assert.equal(adminDb.databaseId, TARGET_DATABASE_ID);

    anonSession = await createIsolatedClientSession('anon');
    unverifiedSession = await createIsolatedClientSession('unverified');
    ownerASession = await createIsolatedClientSession('ownerA');
    pharmacistASession = await createIsolatedClientSession('pharmacistA');
    cashierASession = await createIsolatedClientSession('cashierA');
    ownerBSession = await createIsolatedClientSession('ownerB');
    tempStaffSession = await createIsolatedClientSession('tempStaff');

    const registerAndVerify = async (
      session: Awaited<ReturnType<typeof createIsolatedClientSession>>,
      email: string,
      verifyEmail: boolean
    ) => {
      const cred = await createUserWithEmailAndPassword(session.auth, email, password);
      if (verifyEmail) {
        await adminAuth.updateUser(cred.user.uid, { emailVerified: true });
        await cred.user.getIdToken(true);
      }
      return cred.user.uid;
    };

    unverifiedUid = await registerAndVerify(unverifiedSession, unverifiedEmail, false);
    ownerAUid = await registerAndVerify(ownerASession, ownerAEmail, true);
    pharmacistAUid = await registerAndVerify(pharmacistASession, pharmacistAEmail, true);
    cashierAUid = await registerAndVerify(cashierASession, cashierAEmail, true);
    ownerBUid = await registerAndVerify(ownerBSession, ownerBEmail, true);
    tempStaffUid = await registerAndVerify(tempStaffSession, tempStaffEmail, true);
  });

  after(async () => {
    await Promise.all([
      cleanupClientSession(anonSession),
      cleanupClientSession(unverifiedSession),
      cleanupClientSession(ownerASession),
      cleanupClientSession(pharmacistASession),
      cleanupClientSession(cashierASession),
      cleanupClientSession(ownerBSession),
      cleanupClientSession(tempStaffSession),
    ]);
    await adminApp?.delete().catch(() => {});
  });

  test('1. Emulator isolation, Hosting server, and Admin/Client named database connectivity', async () => {
    assert.equal(adminDb.databaseId, TARGET_DATABASE_ID);
    assert.notEqual(process.env.GCLOUD_PROJECT, 'magnificent-handbook-15wls');
    assert.notEqual(process.env.GCLOUD_PROJECT, rawAppletConfig.projectId);

    // Hosting emulator check
    const hostRes = await fetch('http://127.0.0.1:5000/');
    assert.equal(hostRes.status, 200);
    const html = await hostRes.text();
    assert.ok(html.includes('Medical Zen') || html.includes('<div id="root">'));

    // Cloud Function verifyDatabaseRoundTrip against named DB
    const verifyFn = httpsCallable(ownerASession.functions, 'verifyDatabaseRoundTrip');
    const res = (await verifyFn({})).data as Record<string, any>;
    assert.equal(res.ok, true);
    assert.equal(res.projectId, DEMO_PROJECT_ID);
    assert.equal(res.databaseId, TARGET_DATABASE_ID);
    assert.equal(res.writeVerified, true);
    assert.equal(res.readVerified, true);
    assert.equal(res.cleanedUp, true);
  });

  test('2. Authentication: unauthenticated, unverified email, and signed-out users are rejected', async () => {
    // Unauthenticated user rejected by Cloud Function
    const verifyAnon = httpsCallable(anonSession.functions, 'verifyDatabaseRoundTrip');
    await assert.rejects(() => verifyAnon({}), /unauthenticated|Verified email/i);

    // Unverified email user rejected by Cloud Function & Firestore rules
    const verifyUnverified = httpsCallable(unverifiedSession.functions, 'verifyDatabaseRoundTrip');
    await assert.rejects(() => verifyUnverified({}), /unauthenticated|Verified email/i);

    await assert.rejects(
      () =>
        clientSetDoc(clientDoc(unverifiedSession.db, 'user_medicines', `unv_${runSuffix}`), {
          userId: unverifiedUid,
          medicineName: 'Unverified Med',
          genericSalt: 'Salt',
          strength: '500mg',
          dosageForm: 'tablet',
          manufacturer: 'Lab',
          barcode: '12345678',
          batchNumber: 'B1',
          expiryDate: '2028-01-01',
          quantity: 1,
          dosageInstructions: '1 tab',
          addedAt: clientServerTimestamp(),
          updatedAt: clientServerTimestamp(),
        }),
      (err: any) => err?.code === 'permission-denied' || /PERMISSION_DENIED/i.test(err?.message || '')
    );

    // Sign out & sign back in check
    const tempLoginSession = await createIsolatedClientSession('signout-check');
    try {
      await signInWithEmailAndPassword(tempLoginSession.auth, ownerAEmail, password);
      assert.equal(tempLoginSession.auth.currentUser?.uid, ownerAUid);
      await signOut(tempLoginSession.auth);
      assert.equal(tempLoginSession.auth.currentUser, null);
      const fnAfterSignout = httpsCallable(tempLoginSession.functions, 'verifyDatabaseRoundTrip');
      await assert.rejects(() => fnAfterSignout({}), /unauthenticated|Verified email/i);
    } finally {
      await cleanupClientSession(tempLoginSession);
    }
  });

  test('3. Pharmacy creation, staff invitations, claimInvitations, role changes, and member removal', async () => {
    const createPharmacyOwnerA = httpsCallable(ownerASession.functions, 'createPharmacy');
    const pARes = (
      await createPharmacyOwnerA({
        name: 'Zen Care Pharmacy A',
        addressLine: '12 MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        pincode: '560001',
        phone: '9876543210',
        invoicePrefix: 'ZCA',
      })
    ).data as { pharmacyId: string; success: boolean };
    assert.equal(pARes.success, true);
    pharmacyAId = pARes.pharmacyId;

    // Duplicate pharmacy creation by same owner blocked
    await assert.rejects(
      () =>
        createPharmacyOwnerA({
          name: 'Second Pharmacy',
          addressLine: '99 Church St',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560001',
          phone: '9876543211',
        }),
      /already belongs/i
    );

    // Create Pharmacy B for cross-tenant isolation testing
    const createPharmacyOwnerB = httpsCallable(ownerBSession.functions, 'createPharmacy');
    const pBRes = (
      await createPharmacyOwnerB({
        name: 'Competitor Meds B',
        addressLine: '44 Residency Rd',
        city: 'Bengaluru',
        state: 'Karnataka',
        pincode: '560025',
        phone: '9123456780',
        invoicePrefix: 'CMB',
      })
    ).data as { pharmacyId: string; success: boolean };
    pharmacyBId = pBRes.pharmacyId;

    // Owner A invites Pharmacist A, Cashier A, and tempStaff
    const inviteFn = httpsCallable(ownerASession.functions, 'inviteStaff');
    await inviteFn({ pharmacyId: pharmacyAId, email: pharmacistAEmail, role: 'pharmacist' });
    await inviteFn({ pharmacyId: pharmacyAId, email: cashierAEmail, role: 'cashier' });
    await inviteFn({ pharmacyId: pharmacyAId, email: tempStaffEmail, role: 'cashier' });

    // Staff claim invitations
    const claimPharm = (await httpsCallable(pharmacistASession.functions, 'claimInvitations')({})).data as {
      joinedPharmacies: string[];
    };
    assert.deepEqual(claimPharm.joinedPharmacies, [pharmacyAId]);

    const claimCashier = (await httpsCallable(cashierASession.functions, 'claimInvitations')({})).data as {
      joinedPharmacies: string[];
    };
    assert.deepEqual(claimCashier.joinedPharmacies, [pharmacyAId]);

    const claimTemp = (await httpsCallable(tempStaffSession.functions, 'claimInvitations')({})).data as {
      joinedPharmacies: string[];
    };
    assert.deepEqual(claimTemp.joinedPharmacies, [pharmacyAId]);

    // Cashier cannot invite staff, change role, or remove member
    await assert.rejects(
      () =>
        httpsCallable(cashierASession.functions, 'inviteStaff')({
          pharmacyId: pharmacyAId,
          email: 'nobody@medicalzen.test',
          role: 'cashier',
        }),
      /Only owners|permission-denied/i
    );
    await assert.rejects(
      () =>
        httpsCallable(pharmacistASession.functions, 'changeMemberRole')({
          pharmacyId: pharmacyAId,
          uid: cashierAUid,
          role: 'pharmacist',
        }),
      /Only owners|permission-denied/i
    );

    // Owner A promotes then removes tempStaff
    await httpsCallable(ownerASession.functions, 'changeMemberRole')({
      pharmacyId: pharmacyAId,
      uid: tempStaffUid,
      role: 'pharmacist',
    });
    const promotedSnap = await adminDb.collection('memberships').doc(`${pharmacyAId}_${tempStaffUid}`).get();
    assert.equal(promotedSnap.data()?.role, 'pharmacist');

    // Cannot demote sole owner
    await assert.rejects(
      () =>
        httpsCallable(ownerASession.functions, 'changeMemberRole')({
          pharmacyId: pharmacyAId,
          uid: ownerAUid,
          role: 'pharmacist',
        }),
      /only owner/i
    );

    await httpsCallable(ownerASession.functions, 'removeMember')({
      pharmacyId: pharmacyAId,
      uid: tempStaffUid,
    });
    const removedSnap = await adminDb.collection('memberships').doc(`${pharmacyAId}_${tempStaffUid}`).get();
    assert.equal(removedSnap.data()?.status, 'removed');

    // Removed staff member loses read access immediately
    await assert.rejects(
      () => clientGetDoc(clientDoc(tempStaffSession.db, 'pharmacies', pharmacyAId)),
      /permission-denied|PERMISSION_DENIED/i
    );
  });

  test('4. Products, manual creation, catalogue search & addFromCatalogue, barcode linking, and RBAC', async () => {
    // Seed medicineCatalogue doc via Admin SDK (has internal sourceLicence field that searchMedicines must strip)
    const catId = `cat_dolo650_${runSuffix}`;
    await adminDb.collection('medicineCatalogue').doc(catId).set({
      name: 'Dolo 650 Tablet',
      nameLower: 'dolo 650 tablet',
      genericName: 'Paracetamol',
      genericNameLower: 'paracetamol',
      strength: '650 mg',
      dosageForm: 'tablet',
      manufacturer: 'Micro Labs Ltd',
      packSize: '15 tablets',
      unitsPerPack: 15,
      mrpPaise: 3000,
      gstPercent: 12,
      isScheduleH: false,
      barcodes: ['8901112223334'],
      searchPrefixes: ['do', 'dol', 'dolo', '650', 'paracetamol'],
      verified: true,
      source: 'cdsco_import',
      sourceLicence: 'INTERNAL_CONFIDENTIAL_DO_NOT_LEAK',
    });

    // Search via Pharmacist A
    const searchRes = (
      await httpsCallable(pharmacistASession.functions, 'searchMedicines')({
        pharmacyId: pharmacyAId,
        query: 'dolo 650',
        limit: 10,
      })
    ).data as { results: Array<Record<string, any>> };
    const hit = searchRes.results.find((r) => r.catalogueId === catId);
    assert.ok(hit, 'Seeded catalogue medicine should be returned');
    assert.equal('sourceLicence' in hit!, false);
    assert.equal(hit!.productId, null);

    // First addFromCatalogue -> creates product (alreadyExisted: false)
    const addRes1 = (
      await httpsCallable(pharmacistASession.functions, 'addFromCatalogue')({
        pharmacyId: pharmacyAId,
        catalogueId: catId,
      })
    ).data as { productId: string; alreadyExisted: boolean };
    assert.equal(addRes1.alreadyExisted, false);
    prodCatId = addRes1.productId;

    // Second addFromCatalogue -> returns SAME productId with alreadyExisted: true
    const addRes2 = (
      await httpsCallable(ownerASession.functions, 'addFromCatalogue')({
        pharmacyId: pharmacyAId,
        catalogueId: catId,
      })
    ).data as { productId: string; alreadyExisted: boolean };
    assert.equal(addRes2.alreadyExisted, true);
    assert.equal(addRes2.productId, prodCatId);

    // Cashier cannot addFromCatalogue, createManualMedicine, upsertProduct, or linkBarcode
    await assert.rejects(
      () =>
        httpsCallable(cashierASession.functions, 'addFromCatalogue')({
          pharmacyId: pharmacyAId,
          catalogueId: catId,
        }),
      (err: any) => err?.code === 'functions/permission-denied'
    );
    await assert.rejects(
      () =>
        httpsCallable(cashierASession.functions, 'createManualMedicine')({
          pharmacyId: pharmacyAId,
          fields: {
            name: 'Forbidden Cash Med',
            genericName: 'Paracetamol',
            strength: '500mg',
            dosageForm: 'tablet',
            manufacturer: 'Lab',
            packSize: '10 tablets',
            unitsPerPack: 10,
            mrpPaise: 2000,
            gstPercent: 12,
            isScheduleH: false,
            barcodes: [],
          },
        }),
      (err: any) => err?.code === 'functions/permission-denied'
    );

    // Pharmacist creates Pan 40 manually
    const manualRes = (
      await httpsCallable(pharmacistASession.functions, 'createManualMedicine')({
        pharmacyId: pharmacyAId,
        fields: {
          name: 'Pan 40 Tablet',
          genericName: 'Pantoprazole',
          strength: '40 mg',
          dosageForm: 'tablet',
          manufacturer: 'Alkem Laboratories',
          packSize: '15 tablets',
          unitsPerPack: 15,
          mrpPaise: 15000,
          gstPercent: 12,
          isScheduleH: false,
          barcodes: [],
        },
      })
    ).data as { productId: string; success: boolean };
    assert.equal(manualRes.success, true);
    prodPanId = manualRes.productId;

    // Owner upserts a Schedule H product
    const schedRes = (
      await httpsCallable(ownerASession.functions, 'upsertProduct')({
        pharmacyId: pharmacyAId,
        name: 'Augmentin 625 Duo',
        genericName: 'Amoxycillin + Clavulanic Acid',
        strength: '625 mg',
        dosageForm: 'tablet',
        manufacturer: 'GSK',
        packSize: '10 tablets',
        unitsPerPack: 10,
        mrpPaise: 20000,
        gstPercent: 12,
        isScheduleH: true,
        lowStockThreshold: 5,
        status: 'active',
        source: 'pharmacy_entered',
      })
    ).data as { productId: string; success: boolean };
    assert.equal(schedRes.success, true);
    prodScheduleHId = schedRes.productId;

    // Pharmacist links barcode to Pan 40; linking same barcode to another product fails
    await httpsCallable(pharmacistASession.functions, 'linkBarcode')({
      pharmacyId: pharmacyAId,
      productId: prodPanId,
      barcode: '8901234567890',
    });
    const barcodeDoc = await adminDb
      .collection('productBarcodes')
      .doc(`${pharmacyAId}_8901234567890`)
      .get();
    assert.equal(barcodeDoc.exists, true);
    assert.equal(barcodeDoc.data()?.productId, prodPanId);

    await assert.rejects(
      () =>
        httpsCallable(ownerASession.functions, 'linkBarcode')({
          pharmacyId: pharmacyAId,
          productId: prodScheduleHId,
          barcode: '8901234567890',
        }),
      /already linked/i
    );
  });

  test('5. Purchases, batch merge & duplicate detection, sales posting, Schedule H, discounts, credit, cancellation, and expiry actions', async () => {
    const idempPurchase1 = `pur_key_1_${runSuffix}`;
    const purchase1Id = `pur_1_${runSuffix}`;
    await adminDb.collection('purchases').doc(purchase1Id).set({
      purchaseId: purchase1Id,
      pharmacyId: pharmacyAId,
      supplierName: 'Apollo Distributors',
      supplierInvoiceNo: `SUP-${runSuffix}-1`,
      invoiceDate: '2026-12-01',
      status: 'draft',
      lines: [
        {
          productId: prodPanId,
          batchNumber: 'PAN-B1',
          expiryDate: '2028-12-31',
          quantity: 10,
          purchasePricePaise: 10000,
          sellingPricePaise: 15000,
        },
        {
          productId: prodPanId,
          batchNumber: 'PAN-B1',
          expiryDate: '2028-12-31',
          quantity: 5,
          purchasePricePaise: 10000,
          sellingPricePaise: 15000,
        },
        {
          productId: prodPanId,
          batchNumber: 'PAN-B2',
          expiryDate: '2029-06-30',
          quantity: 12,
          purchasePricePaise: 10000,
          sellingPricePaise: 15000,
        },
        {
          productId: prodScheduleHId,
          batchNumber: 'AUG-B1',
          expiryDate: '2028-11-30',
          quantity: 8,
          purchasePricePaise: 14000,
          sellingPricePaise: 20000,
        },
      ],
    });

    // Cashier cannot post purchases
    await assert.rejects(
      () =>
        httpsCallable(cashierASession.functions, 'postPurchase')({
          purchaseId: purchase1Id,
          mergeLines: true,
          idempotencyKey: idempPurchase1,
        }),
      /Cashiers cannot post purchases|permission-denied/i
    );

    // Pharmacist posts purchase with mergeLines: true
    const postPurRes = (
      await httpsCallable(pharmacistASession.functions, 'postPurchase')({
        purchaseId: purchase1Id,
        mergeLines: true,
        idempotencyKey: idempPurchase1,
      })
    ).data as { success: boolean; totalPaise: number };
    assert.equal(postPurRes.success, true);
    assert.equal(postPurRes.totalPaise, (10 + 5 + 12) * 10000 + 8 * 14000);

    // Idempotent replay on postPurchase
    const postPurReplay = (
      await httpsCallable(pharmacistASession.functions, 'postPurchase')({
        purchaseId: purchase1Id,
        mergeLines: true,
        idempotencyKey: idempPurchase1,
      })
    ).data as { success: boolean; idempotentReplay?: boolean };
    assert.equal(postPurReplay.idempotentReplay, true);

    const batchesSnap = await adminDb
      .collection('batches')
      .where('pharmacyId', '==', pharmacyAId)
      .get();
    const byNum = new Map<string, any>();
    batchesSnap.docs.forEach((d: any) => byNum.set(d.data().batchNumber, { id: d.id, ...d.data() }));
    batchPan1Id = byNum.get('PAN-B1').id;
    batchPan2Id = byNum.get('PAN-B2').id;
    batchSchedId = byNum.get('AUG-B1').id;
    assert.equal(byNum.get('PAN-B1').quantityOnHand, 15);
    assert.equal(byNum.get('PAN-B2').quantityOnHand, 12);
    assert.equal(byNum.get('AUG-B1').quantityOnHand, 8);

    // Duplicate batch without mergeLines is rejected cleanly
    const purchaseDupId = `pur_dup_${runSuffix}`;
    await adminDb.collection('purchases').doc(purchaseDupId).set({
      purchaseId: purchaseDupId,
      pharmacyId: pharmacyAId,
      supplierName: 'Apollo Distributors',
      supplierInvoiceNo: `SUP-${runSuffix}-2`,
      invoiceDate: '2026-12-02',
      status: 'draft',
      lines: [
        {
          productId: prodPanId,
          batchNumber: 'PAN-B1',
          expiryDate: '2028-12-31',
          quantity: 3,
          purchasePricePaise: 10000,
          sellingPricePaise: 15000,
        },
      ],
    });
    await assert.rejects(
      () =>
        httpsCallable(ownerASession.functions, 'postPurchase')({
          purchaseId: purchaseDupId,
          mergeLines: false,
          idempotencyKey: `pur_dup_key_${runSuffix}`,
        }),
      /batch_exists/i
    );

    // POS Sale: Cashier cannot apply discount
    await assert.rejects(
      () =>
        httpsCallable(cashierASession.functions, 'postSale')({
          pharmacyId: pharmacyAId,
          idempotencyKey: crypto.randomUUID(),
          lines: [{ productId: prodPanId, batchId: batchPan1Id, quantity: 1 }],
          paymentMode: 'cash',
          amountPaidPaise: 14000,
          discountPaise: 1000,
        }),
      (err: any) => err?.code === 'functions/permission-denied'
    );

    // POS Sale: Schedule H requires prescription details
    await assert.rejects(
      () =>
        httpsCallable(cashierASession.functions, 'postSale')({
          pharmacyId: pharmacyAId,
          idempotencyKey: crypto.randomUUID(),
          lines: [{ productId: prodScheduleHId, batchId: batchSchedId, quantity: 1 }],
          paymentMode: 'cash',
          amountPaidPaise: 20000,
        }),
      /Schedule H/i
    );

    // POS Sale: Over-stock across split lines on same batch rejected
    await assert.rejects(
      () =>
        httpsCallable(cashierASession.functions, 'postSale')({
          pharmacyId: pharmacyAId,
          idempotencyKey: crypto.randomUUID(),
          lines: [
            { productId: prodPanId, batchId: batchPan1Id, quantity: 10 },
            { productId: prodPanId, batchId: batchPan1Id, quantity: 6 },
          ],
          paymentMode: 'cash',
          amountPaidPaise: 240000,
        }),
      /Insufficient stock/i
    );

    // Successful Owner sale with discount, Schedule H, multi-batch lines, and invoice generation
    const sale1Idemp = crypto.randomUUID();
    const sale1Res = (
      await httpsCallable(ownerASession.functions, 'postSale')({
        pharmacyId: pharmacyAId,
        idempotencyKey: sale1Idemp,
        lines: [
          { productId: prodPanId, batchId: batchPan1Id, quantity: 3 },
          { productId: prodPanId, batchId: batchPan2Id, quantity: 2 },
          { productId: prodScheduleHId, batchId: batchSchedId, quantity: 1 },
        ],
        customerName: 'Asha Sharma',
        customerPhone: '9988776655',
        paymentMode: 'upi',
        amountPaidPaise: 90000,
        discountPaise: 5000,
        scheduleH: {
          prescriberName: 'Dr. Nair',
          prescriberRegNo: 'KMC-98765',
          prescriptionDate: '2026-12-01',
        },
      })
    ).data as { saleId: string; invoiceNumber: string; totalPaise: number; shareToken: string };

    sale1Id = sale1Res.saleId;
    sale1ShareToken = sale1Res.shareToken;
    assert.ok(sale1Res.invoiceNumber.startsWith('ZCA/'));
    assert.equal(sale1Res.totalPaise, 5 * 15000 + 20000 - 5000);

    // Idempotent replay on postSale does not double-deduct stock
    const sale1Replay = (
      await httpsCallable(ownerASession.functions, 'postSale')({
        pharmacyId: pharmacyAId,
        idempotencyKey: sale1Idemp,
        lines: [
          { productId: prodPanId, batchId: batchPan1Id, quantity: 3 },
          { productId: prodPanId, batchId: batchPan2Id, quantity: 2 },
          { productId: prodScheduleHId, batchId: batchSchedId, quantity: 1 },
        ],
        customerName: 'Asha Sharma',
        customerPhone: '9988776655',
        paymentMode: 'upi',
        amountPaidPaise: 90000,
        discountPaise: 5000,
        scheduleH: {
          prescriberName: 'Dr. Nair',
          prescriberRegNo: 'KMC-98765',
          prescriptionDate: '2026-12-01',
        },
      })
    ).data as { idempotentReplay?: boolean; invoiceNumber: string };
    assert.equal(sale1Replay.idempotentReplay, true);
    assert.equal(sale1Replay.invoiceNumber, sale1Res.invoiceNumber);

    assert.equal((await adminDb.collection('batches').doc(batchPan1Id).get()).data()?.quantityOnHand, 12);
    assert.equal((await adminDb.collection('batches').doc(batchPan2Id).get()).data()?.quantityOnHand, 10);
    assert.equal((await adminDb.collection('batches').doc(batchSchedId).get()).data()?.quantityOnHand, 7);

    // Public invoice sharing works while active, masks phone
    const sharedInvoice = (
      await httpsCallable(anonSession.functions, 'getSharedInvoice')({ token: sale1ShareToken })
    ).data as Record<string, any>;
    assert.equal(sharedInvoice.invoiceNumber, sale1Res.invoiceNumber);
    assert.equal(sharedInvoice.customerPhoneMasked, 'XXXXXX6655');

    // Credit sale by Cashier succeeds
    const creditSaleRes = (
      await httpsCallable(cashierASession.functions, 'postSale')({
        pharmacyId: pharmacyAId,
        idempotencyKey: crypto.randomUUID(),
        lines: [{ productId: prodPanId, batchId: batchPan2Id, quantity: 1 }],
        customerName: 'Credit Customer',
        customerPhone: '9111222333',
        paymentMode: 'credit',
        amountPaidPaise: 0,
      })
    ).data as { saleId: string; totalPaise: number };
    assert.equal(creditSaleRes.totalPaise, 15000);
    assert.equal((await adminDb.collection('batches').doc(batchPan2Id).get()).data()?.quantityOnHand, 9);

    // Rotate & Revoke share link on creditSale
    const rotated = (
      await httpsCallable(pharmacistASession.functions, 'rotateShareLink')({
        saleId: creditSaleRes.saleId,
      })
    ).data as { shareToken: string };
    assert.ok(rotated.shareToken);
    const sharedCredit = (
      await httpsCallable(anonSession.functions, 'getSharedInvoice')({ token: rotated.shareToken })
    ).data as Record<string, any>;
    assert.equal(sharedCredit.paymentMode, 'credit');

    await httpsCallable(pharmacistASession.functions, 'revokeShareLink')({
      saleId: creditSaleRes.saleId,
    });
    await assert.rejects(
      () => httpsCallable(anonSession.functions, 'getSharedInvoice')({ token: rotated.shareToken }),
      /no longer active/i
    );

    // Expiry / batch status actions: quarantine & write_off
    const bQuarRes = (
      await httpsCallable(pharmacistASession.functions, 'changeBatchStatus')({
        batchId: batchPan2Id,
        action: 'quarantine',
        reason: 'Damaged outer carton',
      })
    ).data as { newStatus: string; removedQuantity: number };
    assert.equal(bQuarRes.newStatus, 'quarantined');
    assert.equal(bQuarRes.removedQuantity, 9);
    assert.equal((await adminDb.collection('batches').doc(batchPan2Id).get()).data()?.quantityOnHand, 0);

    // Cancel sale1 -> restores PAN-B1 (+3 -> 15) and AUG-B1 (+1 -> 8), skips quarantined PAN-B2 (stays 0), revokes share link!
    const cancelRes = (
      await httpsCallable(ownerASession.functions, 'cancelSale')({
        saleId: sale1Id,
        reason: 'Customer returned unopened order',
      })
    ).data as { success: boolean; shareRevoked: boolean };
    assert.equal(cancelRes.success, true);
    assert.equal(cancelRes.shareRevoked, true);

    assert.equal((await adminDb.collection('batches').doc(batchPan1Id).get()).data()?.quantityOnHand, 15);
    assert.equal((await adminDb.collection('batches').doc(batchSchedId).get()).data()?.quantityOnHand, 8);
    assert.equal((await adminDb.collection('batches').doc(batchPan2Id).get()).data()?.quantityOnHand, 0);

    // Duplicate cancelSale fails
    await assert.rejects(
      () =>
        httpsCallable(ownerASession.functions, 'cancelSale')({
          saleId: sale1Id,
          reason: 'Retry cancel',
        }),
      /already cancelled/i
    );

    // Shared link after cancel is deactivated
    await assert.rejects(
      () => httpsCallable(anonSession.functions, 'getSharedInvoice')({ token: sale1ShareToken }),
      /no longer active/i
    );

    // Also test return & write_off on AUG-B1 / a fresh batch
    const bWriteOffRes = (
      await httpsCallable(ownerASession.functions, 'changeBatchStatus')({
        batchId: batchSchedId,
        action: 'write_off',
        reason: 'Near expiry write-off',
      })
    ).data as { newStatus: string; removedQuantity: number };
    assert.equal(bWriteOffRes.newStatus, 'written_off');
    assert.equal(bWriteOffRes.removedQuantity, 8);
  });

  test('6. Firestore security rules: tenant isolation, RBAC read restrictions, and server-managed write protection', async () => {
    // Owner A can read own pharmacy, products, sales, auditLogs, invitations
    const pASnap = await clientGetDoc(clientDoc(ownerASession.db, 'pharmacies', pharmacyAId));
    assert.equal(pASnap.exists(), true);
    const prodSnap = await clientGetDoc(clientDoc(ownerASession.db, 'products', prodPanId));
    assert.equal(prodSnap.exists(), true);
    const saleSnap = await clientGetDoc(clientDoc(ownerASession.db, 'sales', sale1Id));
    assert.equal(saleSnap.exists(), true);

    // Audit log written by Cloud Function is readable by Owner A, denied to Cashier A & Owner B
    const auditQuerySnap = await adminDb
      .collection('auditLogs')
      .where('pharmacyId', '==', pharmacyAId)
      .limit(1)
      .get();
    assert.equal(auditQuerySnap.empty, false);
    const auditLogId = auditQuerySnap.docs[0].id;

    const ownerAudit = await clientGetDoc(clientDoc(ownerASession.db, 'auditLogs', auditLogId));
    assert.equal(ownerAudit.exists(), true);

    await assert.rejects(
      () => clientGetDoc(clientDoc(cashierASession.db, 'auditLogs', auditLogId)),
      (err: any) => err?.code === 'permission-denied'
    );
    await assert.rejects(
      () => clientGetDoc(clientDoc(ownerBSession.db, 'auditLogs', auditLogId)),
      (err: any) => err?.code === 'permission-denied'
    );

    // Cross-tenant isolation: Owner B cannot read Pharmacy A documents
    for (const [col, id] of [
      ['pharmacies', pharmacyAId],
      ['products', prodPanId],
      ['batches', batchPan1Id],
      ['sales', sale1Id],
    ] as const) {
      await assert.rejects(
        () => clientGetDoc(clientDoc(ownerBSession.db, col, id)),
        (err: any) => err?.code === 'permission-denied'
      );
    }

    // Unauthenticated client cannot read tenant collections or private server collections
    for (const [col, id] of [
      ['pharmacies', pharmacyAId],
      ['products', prodPanId],
      ['sales', sale1Id],
      ['auditLogs', auditLogId],
    ] as const) {
      await assert.rejects(
        () => clientGetDoc(clientDoc(anonSession.db, col, id)),
        (err: any) => err?.code === 'permission-denied'
      );
    }

    // Direct client writes to server-managed collections are ALWAYS denied even for Owner A
    await assert.rejects(
      () => clientUpdateDoc(clientDoc(ownerASession.db, 'products', prodPanId), { mrpPaise: 1 }),
      (err: any) => err?.code === 'permission-denied'
    );
    await assert.rejects(
      () => clientUpdateDoc(clientDoc(ownerASession.db, 'batches', batchPan1Id), { quantityOnHand: 9999 }),
      (err: any) => err?.code === 'permission-denied'
    );
    await assert.rejects(
      () =>
        clientSetDoc(clientDoc(ownerASession.db, 'idempotencyKeys', `hack_${runSuffix}`), {
          pharmacyId: pharmacyAId,
        }),
      (err: any) => err?.code === 'permission-denied'
    );
    await assert.rejects(
      () =>
        clientSetDoc(clientDoc(ownerASession.db, 'pharmacyCatalogueLinks', `hack_${runSuffix}`), {
          pharmacyId: pharmacyAId,
        }),
      (err: any) => err?.code === 'permission-denied'
    );

    // User cabinet isolation: Owner A can CRUD own user_medicines; Owner B cannot read/delete it
    const cabId = `cab_${runSuffix}`;
    await clientSetDoc(clientDoc(ownerASession.db, 'user_medicines', cabId), {
      userId: ownerAUid,
      medicineName: 'Personal Vitamin D3',
      genericSalt: 'Cholecalciferol',
      strength: '60000 IU',
      dosageForm: 'capsule',
      manufacturer: 'USV',
      barcode: '8909999999999',
      batchNumber: 'VD-1',
      expiryDate: '2028-05-31',
      quantity: 4,
      dosageInstructions: 'Once weekly',
      addedAt: clientServerTimestamp(),
      updatedAt: clientServerTimestamp(),
    });

    const ownCab = await clientGetDoc(clientDoc(ownerASession.db, 'user_medicines', cabId));
    assert.equal(ownCab.exists(), true);
    assert.equal(ownCab.data()?.medicineName, 'Personal Vitamin D3');

    await assert.rejects(
      () => clientGetDoc(clientDoc(ownerBSession.db, 'user_medicines', cabId)),
      (err: any) => err?.code === 'permission-denied'
    );
    await assert.rejects(
      () => clientDeleteDoc(clientDoc(ownerBSession.db, 'user_medicines', cabId)),
      (err: any) => err?.code === 'permission-denied'
    );
    await clientDeleteDoc(clientDoc(ownerASession.db, 'user_medicines', cabId));
  });

  test('7. Cloud Storage security rules: cross-service owner-only backup read against named database', async () => {
    const objectPath = `exports/${pharmacyAId}/backup_${runSuffix}.json`;
    const payloadJson = JSON.stringify({
      pharmacyId: pharmacyAId,
      exportedAt: new Date().toISOString(),
    });

    // Seed export via Admin SDK (only Admin SDK can write exports)
    const bucket = adminApp.storage().bucket(DEMO_STORAGE_BUCKET);
    await bucket.file(objectPath).save(payloadJson, {
      contentType: 'application/json',
    });

    // Owner A can download their pharmacy's export
    const bytes = await storageGetBytes(storageRef(ownerASession.storage, objectPath));
    const downloadedText = new TextDecoder().decode(bytes);
    assert.equal(downloadedText, payloadJson);

    // Non-owner staff (Pharmacist A, Cashier A) are DENIED reading export
    await assert.rejects(
      () => storageGetBytes(storageRef(pharmacistASession.storage, objectPath)),
      /unauthorized|permission|403/i
    );
    await assert.rejects(
      () => storageGetBytes(storageRef(cashierASession.storage, objectPath)),
      /unauthorized|permission|403/i
    );

    // Cross-tenant Owner B, unverified user, and unauthenticated user are DENIED
    await assert.rejects(
      () => storageGetBytes(storageRef(ownerBSession.storage, objectPath)),
      /unauthorized|permission|403/i
    );
    await assert.rejects(
      () => storageGetBytes(storageRef(unverifiedSession.storage, objectPath)),
      /unauthorized|permission|403/i
    );
    await assert.rejects(
      () => storageGetBytes(storageRef(anonSession.storage, objectPath)),
      /unauthorized|permission|403/i
    );

    // Client writes to exports or arbitrary paths are DENIED even for Owner A
    await assert.rejects(
      () =>
        storageUploadString(
          storageRef(ownerASession.storage, `exports/${pharmacyAId}/tamper.json`),
          '{}'
        ),
      /unauthorized|permission|403/i
    );
    await assert.rejects(
      () => storageUploadString(storageRef(ownerASession.storage, `public/tamper.txt`), 'hi'),
      /unauthorized|permission|403/i
    );
  });

  test('8. Rebuilt General Items security & workflow matrix (branchless, multi-branch, pending_price, movements, returns)', async () => {
    const phBranchless = `ph_gi_bl_${runSuffix}`;
    const phBranched = `ph_gi_br_${runSuffix}`;
    const brMain = `br_gi_main_${runSuffix}`;
    const brOther = `br_gi_other_${runSuffix}`;
    const brCross = `br_gi_cross_${runSuffix}`;
    const nowTs = new Date();
    const futureTs = new Date(Date.now() + 30 * 86400 * 1000);

    // Seed branchless pharmacy (enableBranches=false, 0 branches)
    await adminDb.doc(`pharmacies/${phBranchless}`).set({
      pharmacyId: phBranchless,
      name: 'Branchless GI Pharmacy',
      ownerUid: ownerAUid,
      ownerEmail: ownerAEmail,
      subscriptionStatus: 'active',
      planId: 'professional',
      membershipExpiresAt: futureTs,
      trialEndsAt: futureTs,
      createdAt: nowTs,
      updatedAt: nowTs,
    });
    await adminDb.doc(`settings/${phBranchless}`).set({
      pharmacyId: phBranchless,
      enableBranches: false,
      defaultBranchId: null,
      invoicePrefix: 'GBL',
      updatedAt: nowTs,
    });
    for (const [uid, role] of [
      [ownerAUid, 'owner'],
      [pharmacistAUid, 'pharmacist'],
      [cashierAUid, 'cashier'],
    ] as const) {
      await adminDb.doc(`memberships/${phBranchless}_${uid}`).set({
        membershipId: `${phBranchless}_${uid}`,
        pharmacyId: phBranchless,
        uid,
        role,
        status: 'active',
        createdAt: nowTs,
        updatedAt: nowTs,
      });
    }

    // Seed multi-branch pharmacy (enableBranches=true)
    await adminDb.doc(`pharmacies/${phBranched}`).set({
      pharmacyId: phBranched,
      name: 'Branched GI Pharmacy',
      ownerUid: ownerAUid,
      ownerEmail: ownerAEmail,
      subscriptionStatus: 'active',
      planId: 'professional',
      membershipExpiresAt: futureTs,
      trialEndsAt: futureTs,
      createdAt: nowTs,
      updatedAt: nowTs,
    });
    await adminDb.doc(`settings/${phBranched}`).set({
      pharmacyId: phBranched,
      enableBranches: true,
      defaultBranchId: brMain,
      invoicePrefix: 'GBR',
      updatedAt: nowTs,
    });
    await adminDb.doc(`branches/${brMain}`).set({
      branchId: brMain, pharmacyId: phBranched, name: 'Main Branch', code: 'MAIN',
      status: 'active', isDefault: true, createdAt: nowTs, updatedAt: nowTs,
    });
    await adminDb.doc(`branches/${brOther}`).set({
      branchId: brOther, pharmacyId: phBranched, name: 'Second Branch', code: 'SEC',
      status: 'active', isDefault: false, createdAt: nowTs, updatedAt: nowTs,
    });
    await adminDb.doc(`branches/${brCross}`).set({
      branchId: brCross, pharmacyId: pharmacyBId || `ph_other_${runSuffix}`, name: 'Cross Branch', code: 'CRS',
      status: 'active', isDefault: true, createdAt: nowTs, updatedAt: nowTs,
    });
    await adminDb.doc(`memberships/${phBranched}_${ownerAUid}`).set({
      membershipId: `${phBranched}_${ownerAUid}`, pharmacyId: phBranched, uid: ownerAUid,
      role: 'owner', status: 'active', createdAt: nowTs, updatedAt: nowTs,
    });
    await adminDb.doc(`memberships/${phBranched}_${cashierAUid}`).set({
      membershipId: `${phBranched}_${cashierAUid}`, pharmacyId: phBranched, uid: cashierAUid,
      role: 'cashier', status: 'active', allowedBranchIds: [brMain], createdAt: nowTs, updatedAt: nowTs,
    });

    const buildGeneralItemDoc = (opts: {
      itemId: string;
      pharmacyId: string;
      branchId: string | null;
      uid: string;
      pricingStatus: 'configured' | 'pending_price';
      sellingPricePaise?: number | null;
      mrpPaise?: number | null;
    }) => {
      const ts = clientServerTimestamp();
      return {
        itemId: opts.itemId,
        idempotencyKey: opts.itemId.slice(-16),
        pharmacyId: opts.pharmacyId,
        branchId: opts.branchId,
        name: 'Retail Soapbar',
        nameLower: 'retail soapbar',
        brand: 'Dettol',
        categoryId: 'personal_care',
        categoryName: 'Personal Care',
        sku: null,
        skuLower: null,
        barcode: null,
        unit: 'piece',
        packSize: '1 piece',
        purchaseCostPaise: 3000,
        sellingPricePaise: opts.pricingStatus === 'configured' ? (opts.sellingPricePaise ?? 4500) : null,
        mrpPaise: opts.pricingStatus === 'configured' ? (opts.mrpPaise ?? 5000) : null,
        pricingStatus: opts.pricingStatus,
        currentStockQty: 100,
        reorderLevel: 5,
        hsnCode: null,
        taxCategory: 'taxable',
        gstPercent: 18,
        trackBatchExpiry: false,
        batchNumber: null,
        expiryDate: null,
        supplierName: null,
        notes: null,
        status: 'active',
        createdByUid: opts.uid,
        createdAt: ts,
        updatedAt: ts,
      };
    };

    // Owner creates configured item in branchless pharmacy -> ALLOW
    const ownerItemId = `gi_${phBranchless}_own1`;
    await clientSetDoc(
      clientDoc(ownerASession.db, 'generalItems', ownerItemId),
      buildGeneralItemDoc({ itemId: ownerItemId, pharmacyId: phBranchless, branchId: null, uid: ownerAUid, pricingStatus: 'configured' })
    );

    // Pharmacist & Cashier can create with pricingStatus='pending_price' -> ALLOW
    const pharmItemId = `gi_${phBranchless}_phm1`;
    await clientSetDoc(
      clientDoc(pharmacistASession.db, 'generalItems', pharmItemId),
      buildGeneralItemDoc({ itemId: pharmItemId, pharmacyId: phBranchless, branchId: null, uid: pharmacistAUid, pricingStatus: 'pending_price' })
    );
    const cashItemId = `gi_${phBranchless}_csh1`;
    await clientSetDoc(
      clientDoc(cashierASession.db, 'generalItems', cashItemId),
      buildGeneralItemDoc({ itemId: cashItemId, pharmacyId: phBranchless, branchId: null, uid: cashierAUid, pricingStatus: 'pending_price' })
    );

    // Pharmacist & Cashier CANNOT create with pricingStatus='configured' -> DENY
    await assert.rejects(
      () => clientSetDoc(
        clientDoc(pharmacistASession.db, 'generalItems', `gi_${phBranchless}_phm_bad`),
        buildGeneralItemDoc({ itemId: `gi_${phBranchless}_phm_bad`, pharmacyId: phBranchless, branchId: null, uid: pharmacistAUid, pricingStatus: 'configured' })
      ),
      (err: any) => err?.code === 'permission-denied'
    );

    // Unauth, unverified, cross-tenant DENIED
    for (const [session, uid, tag] of [
      [anonSession, ownerAUid, 'anon'],
      [unverifiedSession, unverifiedUid, 'unv'],
      [ownerBSession, ownerBUid, 'cross'],
    ] as const) {
      const badId = `gi_${phBranchless}_${tag}`;
      await assert.rejects(
        () => clientSetDoc(
          clientDoc(session.db, 'generalItems', badId),
          buildGeneralItemDoc({ itemId: badId, pharmacyId: phBranchless, branchId: null, uid, pricingStatus: 'pending_price' })
        ),
        (err: any) => err?.code === 'permission-denied'
      );
    }

    // Multi-branch: missing branchId DENIED, cross-pharmacy branchId DENIED
    await assert.rejects(
      () => clientSetDoc(
        clientDoc(ownerASession.db, 'generalItems', `gi_${phBranched}_nobr`),
        buildGeneralItemDoc({ itemId: `gi_${phBranched}_nobr`, pharmacyId: phBranched, branchId: null, uid: ownerAUid, pricingStatus: 'configured' })
      ),
      (err: any) => err?.code === 'permission-denied'
    );
    await assert.rejects(
      () => clientSetDoc(
        clientDoc(ownerASession.db, 'generalItems', `gi_${phBranched}_xbr`),
        buildGeneralItemDoc({ itemId: `gi_${phBranched}_xbr`, pharmacyId: phBranched, branchId: brCross, uid: ownerAUid, pricingStatus: 'configured' })
      ),
      (err: any) => err?.code === 'permission-denied'
    );
    // Restricted cashier: authorized branch ALLOW, unauthorized branch DENY
    await clientSetDoc(
      clientDoc(cashierASession.db, 'generalItems', `gi_${phBranched}_ok`),
      buildGeneralItemDoc({ itemId: `gi_${phBranched}_ok`, pharmacyId: phBranched, branchId: brMain, uid: cashierAUid, pricingStatus: 'pending_price' })
    );
    await assert.rejects(
      () => clientSetDoc(
        clientDoc(cashierASession.db, 'generalItems', `gi_${phBranched}_bad`),
        buildGeneralItemDoc({ itemId: `gi_${phBranched}_bad`, pharmacyId: phBranched, branchId: brOther, uid: cashierAUid, pricingStatus: 'pending_price' })
      ),
      (err: any) => err?.code === 'permission-denied'
    );

    // Pricing update: Pharmacist DENIED, Owner ALLOWED
    await assert.rejects(
      () => clientUpdateDoc(clientDoc(pharmacistASession.db, 'generalItems', pharmItemId), {
        pricingStatus: 'configured', sellingPricePaise: 4500, mrpPaise: 5000, updatedAt: clientServerTimestamp(),
      }),
      (err: any) => err?.code === 'permission-denied'
    );
    await clientUpdateDoc(clientDoc(ownerASession.db, 'generalItems', pharmItemId), {
      pricingStatus: 'configured', sellingPricePaise: 4500, mrpPaise: 5000, updatedAt: clientServerTimestamp(),
    });

    // Hard delete DENIED even for Owner
    await assert.rejects(
      () => clientDeleteDoc(clientDoc(ownerASession.db, 'generalItems', ownerItemId)),
      (err: any) => err?.code === 'permission-denied'
    );

    // Append-only movement & return writes
    const mvId = `gim_${runSuffix}`;
    await clientSetDoc(clientDoc(pharmacistASession.db, 'generalItemMovements', mvId), {
      movementId: mvId, pharmacyId: phBranchless, branchId: null, itemId: ownerItemId,
      itemNameSnapshot: 'Retail Soapbar', type: 'restock', quantityDelta: 10, balanceAfter: 110,
      referenceId: null, reason: 'Supplier restock', createdByUid: pharmacistAUid, createdAt: clientServerTimestamp(),
    });
    await assert.rejects(
      () => clientUpdateDoc(clientDoc(ownerASession.db, 'generalItemMovements', mvId), { quantityDelta: 99 }),
      (err: any) => err?.code === 'permission-denied'
    );

    const retId = `gir_${phBranchless}_ret1`;
    await clientSetDoc(clientDoc(cashierASession.db, 'generalItemReturns', retId), {
      returnId: retId, idempotencyKey: 'ret1', pharmacyId: phBranchless, branchId: null, saleId: null,
      reason: 'Customer changed mind', refundMode: 'cash', totalPaise: 4500,
      lines: [{ itemId: ownerItemId, itemNameSnapshot: 'Retail Soapbar', quantity: 1, unitPricePaise: 4500, lineTotalPaise: 4500 }],
      createdByUid: cashierAUid, createdAt: clientServerTimestamp(),
    });
    await assert.rejects(
      () => clientDeleteDoc(clientDoc(ownerASession.db, 'generalItemReturns', retId)),
      (err: any) => err?.code === 'permission-denied'
    );
  });
});
