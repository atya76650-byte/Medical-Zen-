// Only run via the local demo emulators. Never use a live Firebase account.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithCredential, signOut, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, collection, getDocs, query, where, limit, terminate } from 'firebase/firestore';

const projectId = 'demo-medicalzen';
assert.equal(process.env.GCLOUD_PROJECT, projectId);
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:8080');
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, '127.0.0.1:9099');
const dbId = JSON.parse(readFileSync(new URL('../firebase-applet-config.json', import.meta.url))).firestoreDatabaseId;
assert.ok(dbId && dbId !== '(default)');
const require = createRequire(import.meta.url);
const admin = require('../functions/node_modules/firebase-admin');
const { getFirestore: adminDb } = require('../functions/node_modules/firebase-admin/lib/firestore');
const seed = admin.initializeApp({projectId});
const backend = adminDb(seed, dbId);
const app = initializeApp({projectId, apiKey:'local-demo-only', appId:'1:123:web:abc'});
const auth = getAuth(app);
connectAuthEmulator(auth, 'http://127.0.0.1:9099', {disableWarnings:true});
const db = getFirestore(app, dbId);
connectFirestoreEmulator(db, '127.0.0.1', 8080);
const list = (id) => getDocs(query(collection(db, 'stockAdjustmentRequests'), where('pharmacyId','==',id), limit(250)));
const deny = (id) => assert.rejects(list(id), e => e.code === 'permission-denied');
try {
  const ownerEmail = 'local-owner@example.test';
  const credential = GoogleAuthProvider.credential(JSON.stringify({sub:ownerEmail, email:ownerEmail, email_verified:true}));
  const {user} = await signInWithCredential(auth, credential);
  const uid = user.uid;
  assert.equal(user.emailVerified,true);
  const batch = backend.batch();
  for (const [pharmacyId, ownerUid, role] of [['mine',uid,'owner'],['other','second_owner',null],['legacy',uid,'cashier']]) {
    batch.set(backend.doc('pharmacies/'+pharmacyId), {
      pharmacyId, ownerUid, ownerEmail, subscriptionStatus:'active',
      membershipExpiresAt:new Date(Date.now()+86400000),
    });
    if (role) batch.set(backend.doc('memberships/'+pharmacyId+'_'+uid),{pharmacyId, uid, role, status:'active'});
    batch.set(backend.doc('stockAdjustmentRequests/'+pharmacyId+'_adjreq_local'),{pharmacyId,status:'pending'});
  }
  await batch.commit();
  assert.equal((await list('mine')).size, 1);
  await deny('other');
  await deny('legacy');
  await signOut(auth);
  await deny('mine');
  console.log('PASS owner list, cross-pharmacy denial, legacy role denial and signed-out denial');
} finally {
  await terminate(db);
  await deleteApp(app);
  await seed.delete();
}
