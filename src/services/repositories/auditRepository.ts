import { collection, limit, query, where } from 'firebase/firestore';
import { db } from '../../firebase.ts';
import type { AuditLog } from '../../types/pharmacy.ts';
import { subscribeQuery, type FirestoreSyncError } from './firestoreUtils.ts';

export function subscribeAuditLogs(
  pharmacyId: string,
  onData: (logs: AuditLog[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  const q = query(collection(db, 'auditLogs'), where('pharmacyId', '==', pharmacyId), limit(300));
  return subscribeQuery<AuditLog & Record<string, unknown>>(
    q,
    `auditLogs?pharmacyId=${pharmacyId}`,
    'id',
    (rows) => {
      const sorted = [...rows].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      onData(sorted);
    },
    onError
  );
}
