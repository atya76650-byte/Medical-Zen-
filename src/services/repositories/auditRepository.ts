import type { AuditLog } from '../../types/pharmacy.ts';
import { subscribeAllByPharmacy, type FirestoreSyncError } from './firestoreUtils.ts';
import { compareByFieldWithIdTieBreak } from '../../domain/pagination.ts';

export function subscribeAuditLogs(
  pharmacyId: string,
  onData: (logs: AuditLog[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<AuditLog & Record<string, unknown>>(
    'auditLogs',
    pharmacyId,
    'id',
    onData,
    onError,
    {
      pageSize: 300,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(a, b, (x) => x.createdAt || '', (x) => x.id, 'desc')
        ),
    }
  );
}
