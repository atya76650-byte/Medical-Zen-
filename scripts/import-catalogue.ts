import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const admin = require('../functions/node_modules/firebase-admin');
const { getFirestore } = require('../functions/node_modules/firebase-admin/lib/firestore');

const PLACEHOLDER_PATTERNS = [
  /^remixed-/i,
  /^your[_-]/i,
  /^my[_-]/i,
  /^replace[_-]/i,
  /^placeholder/i,
  /^example/i,
  /^changeme/i,
  /^todo/i,
];

function isPlaceholder(val: string): boolean {
  return PLACEHOLDER_PATTERNS.some((p) => p.test(val));
}

function loadAppletConfig(): { projectId?: string; firestoreDatabaseId?: string } {
  const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(cfgPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch (err) {
    console.error(`Error: Failed to parse ${cfgPath}: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

interface ParsedArgs {
  csvPath: string;
  project: string;
  databaseId: string;
  dryRun: boolean;
  forceVerified: boolean;
}

function parseCliArgs(): ParsedArgs {
  const args = process.argv.slice(2);
  const appletConfig = loadAppletConfig();
  let csvPath = '';
  let project = '';
  let databaseId = '';
  let dryRun = false;
  let forceVerified = false;
  let allowOverride = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--project') {
      project = (args[++i] || '').trim();
    } else if (arg === '--database') {
      databaseId = (args[++i] || '').trim();
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--force-verified') {
      forceVerified = true;
    } else if (arg === '--allow-override') {
      allowOverride = true;
    } else if (!arg.startsWith('--') && !csvPath) {
      csvPath = arg;
    }
  }

  const configuredProject = (appletConfig.projectId || '').trim();
  const configuredDatabase = (appletConfig.firestoreDatabaseId || '').trim();

  if (!project) {
    project = configuredProject;
  } else if (!allowOverride && configuredProject && project !== configuredProject) {
    console.error(
      `Error: --project "${project}" conflicts with firebase-applet-config.json projectId "${configuredProject}". Pass --allow-override to override.`
    );
    process.exit(1);
  }

  if (!databaseId) {
    databaseId = configuredDatabase;
  } else if (!allowOverride && configuredDatabase && databaseId !== configuredDatabase) {
    console.error(
      `Error: --database "${databaseId}" conflicts with firebase-applet-config.json firestoreDatabaseId "${configuredDatabase}". Pass --allow-override to override.`
    );
    process.exit(1);
  }

  if (!project || isPlaceholder(project) || !/^[a-z][a-z0-9-]{4,29}$/.test(project)) {
    console.error(
      `Error: Valid Firebase --project is required (got "${project || '<missing>'}"). Check firebase-applet-config.json.`
    );
    process.exit(1);
  }

  if (
    !databaseId ||
    isPlaceholder(databaseId) ||
    (databaseId !== '(default)' && !/^[a-z][a-z0-9-]{2,62}$/.test(databaseId))
  ) {
    console.error(
      `Error: Valid Firestore --database is required (got "${databaseId || '<missing>'}"). Check firebase-applet-config.json.`
    );
    process.exit(1);
  }

  if (!csvPath) {
    console.error(
      'Usage: npx tsx scripts/import-catalogue.ts <csv-path> [--project <project-id>] [--database <database-id>] [--dry-run] [--force-verified]'
    );
    process.exit(1);
  }

  return { csvPath, project, databaseId, dryRun, forceVerified };
}

// Parse rupees to paise without floating-point arithmetic. Rejects > 2 decimal places.
function parseRupeesToPaiseStrict(val: string): { ok: true; paise: number } | { ok: false; error: string } {
  const cleaned = val.trim().replace(/^₹/, '').trim();
  if (!cleaned) return { ok: false, error: 'Empty price' };
  if (!/^\d+(\.\d+)?$/.test(cleaned)) {
    return { ok: false, error: `Invalid numeric format: ${val}` };
  }
  const parts = cleaned.split('.');
  if (parts.length > 2 || (parts[1] && parts[1].length > 2)) {
    return { ok: false, error: `More than 2 decimal places in price: ${val}` };
  }
  const rupees = parseInt(parts[0], 10);
  const paise = parts[1] ? parseInt((parts[1] + '00').slice(0, 2), 10) : 0;
  const total = rupees * 100 + paise;
  if (total <= 0) {
    return { ok: false, error: `Price must be greater than 0: ${val}` };
  }
  return { ok: true, paise: total };
}

// Build search prefixes from name and genericName (length 2 to 20, max 200 entries)
function generateSearchPrefixes(name: string, genericName?: string): string[] {
  const prefixes = new Set<string>();
  const texts = [name, genericName || ''].filter(Boolean);

  for (const text of texts) {
    const clean = text.toLowerCase().replace(/[^a-z0-9 -]/g, ' ').trim();
    const words = clean.split(/[\s-]+/).filter(w => w.length >= 2);

    // Full cleaned string prefixes
    for (let len = 2; len <= Math.min(clean.length, 20); len++) {
      prefixes.add(clean.slice(0, len));
    }

    // Word prefixes
    for (const word of words) {
      for (let len = 2; len <= Math.min(word.length, 20); len++) {
        prefixes.add(word.slice(0, len));
      }
    }
  }

  return Array.from(prefixes).slice(0, 200);
}

// Basic CSV row parser handling quotes and commas
function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  result.push(current.trim());
  return result;
}

const ALLOWED_DOSAGE_FORMS = new Set(['tablet', 'capsule', 'syrup', 'injection', 'cream', 'drops', 'other']);

async function main() {
  const { csvPath, project, databaseId, dryRun, forceVerified } = parseCliArgs();

  const absoluteCsvPath = path.resolve(process.cwd(), csvPath);
  if (!fs.existsSync(absoluteCsvPath)) {
    console.error(`Error: CSV file not found at ${absoluteCsvPath}`);
    process.exit(1);
  }

  console.log(
    `Initialising Firebase Admin for project: ${project}, database: ${databaseId} (dryRun: ${dryRun}, forceVerified: ${forceVerified})`
  );

  const app = admin.apps.length ? admin.app() : admin.initializeApp({ projectId: project });
  const db = getFirestore(app, databaseId);

  const fileContent = fs.readFileSync(absoluteCsvPath, 'utf8');
  const lines = fileContent.split(/\r?\n/).filter(l => l.trim().length > 0);

  if (lines.length === 0) {
    console.error('Error: CSV file is empty.');
    process.exit(1);
  }

  const headerLine = lines[0];
  const headers = parseCsvLine(headerLine).map(h => h.toLowerCase().replace(/[\s_-]/g, ''));
  const rawRows = lines.slice(1);

  const accepted: any[] = [];
  const rejected: { rowNum: number; line: string; reason: string }[] = [];

  for (let i = 0; i < rawRows.length; i++) {
    const line = rawRows[i];
    const cells = parseCsvLine(line);
    const rowNum = i + 2;

    const row: Record<string, string> = {};
    headers.forEach((h, idx) => {
      row[h] = cells[idx] || '';
    });

    const name = row['name'] || row['medicinename'] || '';
    const genericName = row['genericname'] || row['generic'] || '';
    const strength = row['strength'] || '';
    const dosageFormRaw = (row['dosageform'] || row['dosage'] || 'other').toLowerCase();
    const manufacturer = row['manufacturer'] || row['brand'] || '';
    const packSize = row['packsize'] || row['packaging'] || '';
    const unitsPerPackRaw = row['unitsperpack'] || row['units'] || '1';
    const mrpRaw = row['mrprupees'] || row['mrp'] || '';
    const barcodeRaw = row['barcode'] || row['barcodes'] || '';
    const source = row['source'] || 'csv_import';
    const sourceLicence = row['sourcelicence'] || row['licence'] || '';
    const verifiedRaw = (row['verified'] || 'false').toLowerCase();
    const verified = verifiedRaw === 'true' || verifiedRaw === '1' || verifiedRaw === 'yes';

    // 1. Name & strength required
    if (!name.trim()) {
      rejected.push({ rowNum, line, reason: 'Name is required' });
      continue;
    }
    if (!strength.trim()) {
      rejected.push({ rowNum, line, reason: 'Strength is required' });
      continue;
    }

    // 2. Dosage form check
    if (!ALLOWED_DOSAGE_FORMS.has(dosageFormRaw)) {
      rejected.push({ rowNum, line, reason: `Invalid dosage_form "${dosageFormRaw}". Must be one of: ${Array.from(ALLOWED_DOSAGE_FORMS).join(', ')}` });
      continue;
    }

    // 3. Units per pack check
    const unitsPerPack = parseInt(unitsPerPackRaw, 10);
    if (isNaN(unitsPerPack) || unitsPerPack < 1) {
      rejected.push({ rowNum, line, reason: `units_per_pack must be integer >= 1, got "${unitsPerPackRaw}"` });
      continue;
    }

    // 4. MRP parsing
    let mrpPaise: number | null = null;
    if (mrpRaw.trim()) {
      const parsed = parseRupeesToPaiseStrict(mrpRaw);
      if (!parsed.ok) {
        rejected.push({ rowNum, line, reason: `Invalid mrp_rupees: ${parsed.error}` });
        continue;
      }
      mrpPaise = parsed.paise;
    }

    // 5. Barcode check
    const barcodes: string[] = [];
    if (barcodeRaw.trim()) {
      const candidateList = barcodeRaw.split(/[,;\s]+/).map(b => b.trim()).filter(Boolean);
      let barcodeError = false;
      for (const b of candidateList) {
        if (!/^\d{8,14}$/.test(b)) {
          rejected.push({ rowNum, line, reason: `Barcode must be digits only (8-14 chars), got "${b}"` });
          barcodeError = true;
          break;
        }
        barcodes.push(b);
      }
      if (barcodeError) continue;
    }

    // 6. Deterministic document ID from source and normalized key
    const normalizedKey = `${name.toLowerCase().trim()}|${strength.toLowerCase().trim()}|${manufacturer.toLowerCase().trim()}|${packSize.toLowerCase().trim()}`;
    const hash = crypto.createHash('sha256').update(normalizedKey).digest('hex').slice(0, 16);
    const cleanSource = source.replace(/[^a-z0-9]/gi, '_').toLowerCase().slice(0, 16);
    const docId = `cat_${cleanSource}_${hash}`;

    const searchPrefixes = generateSearchPrefixes(name, genericName);

    accepted.push({
      docId,
      name: name.trim(),
      nameLower: name.trim().toLowerCase(),
      genericName: genericName.trim(),
      genericNameLower: genericName.trim().toLowerCase(),
      strength: strength.trim(),
      dosageForm: dosageFormRaw,
      manufacturer: manufacturer.trim(),
      packSize: packSize.trim(),
      unitsPerPack,
      mrpPaise,
      barcodes,
      searchPrefixes,
      source: source.trim(),
      sourceLicence: sourceLicence.trim(),
      verified,
    });
  }

  console.log(`Validation complete: ${accepted.length} accepted, ${rejected.length} rejected from ${rawRows.length} rows.`);

  // Write rejected file if any
  if (rejected.length > 0) {
    const ext = path.extname(absoluteCsvPath);
    const rejectedPath = absoluteCsvPath.replace(ext, `.rejected${ext}`);
    const rejectedContent = ['row,error,original_line', ...rejected.map(r => `${r.rowNum},"${r.reason.replace(/"/g, '""')}","${r.line.replace(/"/g, '""')}"`)].join('\n');
    fs.writeFileSync(rejectedPath, rejectedContent, 'utf8');
    console.log(`Wrote ${rejected.length} rejected rows with reasons to: ${rejectedPath}`);
  }

  if (dryRun) {
    console.log(`DRY RUN complete.`);
    console.log(`Summary: Rows read: ${rawRows.length}, Accepted: ${accepted.length}, Rejected: ${rejected.length}, Written: 0, Skipped: 0`);
    return;
  }

  // Database writes with Admin SDK in batches of 400
  const importBatchId = `import_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  let writtenCount = 0;
  let skippedCount = 0;

  // Process in chunks of 400
  for (let i = 0; i < accepted.length; i += 400) {
    const chunk = accepted.slice(i, i + 400);
    const batch = db.batch();

    // Fetch existing docs in this chunk to check verified flag
    const refs = chunk.map(item => db.collection('medicineCatalogue').doc(item.docId));
    const snaps = await db.getAll(...refs);

    snaps.forEach((snap: any, index: number) => {
      const item = chunk[index];
      const ref = refs[index];

      if (snap.exists) {
        const existingData = snap.data();
        if (existingData.verified === true && !forceVerified) {
          skippedCount++;
          return;
        }
      }

      batch.set(ref, {
        ...item,
        importBatchId,
        importedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });

      writtenCount++;
    });

    await batch.commit();
  }

  console.log(`Summary: Rows read: ${rawRows.length}, Accepted: ${accepted.length}, Rejected: ${rejected.length}, Written: ${writtenCount}, Skipped: ${skippedCount}`);
}

main().catch(err => {
  console.error('Fatal import error:', err);
  process.exit(1);
});
