import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('logScanAuditRemote uses silent fallback and firestore.rules validates scan audit logs strictly', () => {
  const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  assert.equal(/\blet\s+[a-zA-Z_]/.test(rules), false, 'firestore.rules must not contain let bindings');
  assert.match(rules, /function isValidNewScanAuditLog\(data\)/);
  assert.match(rules, /isValidNewScanAuditLog\(incoming\(\)\)[\s\S]*?isMember\(incoming\(\)\.pharmacyId\)/);
  assert.match(rules, /data\.after\.size\(\) == 15/);
  assert.match(rules, /payloadHashSha256\.matches\('\^\[a-f0-9\]\{64\}\$'\)/);
  assert.match(rules, /match \/auditLogs\/\{logId\}[\s\S]*?allow read: if isSignedIn\(\) && isOwner\(resource\.data\.pharmacyId\);/);

  const repo = fs.readFileSync(
    path.resolve(process.cwd(), 'src/services/repositories/inventoryRepository.ts'),
    'utf8'
  );
  assert.match(repo, /'logScanAuditEvent',\s*payload,\s*\{\s*silent:\s*true\s*\}/);
  assert.match(repo, /replace\(\/\(https\?:\\\/\\\/\)\(\[\^\/@\\s\]\+\)@\/gi, '\$1\[redacted\]@'\)/);
});
