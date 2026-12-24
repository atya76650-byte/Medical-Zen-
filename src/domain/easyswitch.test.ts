import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { parseCsvText, parseXlsxBuffer } from './spreadsheetParser.ts';
import {
  autoSuggestMappings,
  buildValidationReportCsv,
  collectImportedFingerprints,
  parseFlexibleDateToIso,
  parseIndianAmountToPaise,
  validateImportRowsChunked,
  type EasySwitchHistoryRecord,
} from './easyswitch.ts';

// Minimal ZIP builder (store method=0 or deflate method=8) to test parseXlsxBuffer end-to-end
function buildTestZip(entries: Array<{ name: string; content: string; deflate?: boolean }>): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBytes = enc.encode(e.name);
    const uncompressed = enc.encode(e.content);
    const compressed = e.deflate ? new Uint8Array(zlib.deflateRawSync(uncompressed)) : uncompressed;
    const method = e.deflate ? 8 : 0;

    // Local file header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lhv = new DataView(lh.buffer);
    lhv.setUint32(0, 0x04034b50, true);
    lhv.setUint16(4, 20, true);
    lhv.setUint16(8, method, true);
    lhv.setUint32(18, compressed.length, true);
    lhv.setUint32(22, uncompressed.length, true);
    lhv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);

    // Central directory entry (46 bytes + name)
    const cd = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cd.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(10, method, true);
    cdv.setUint32(20, compressed.length, true);
    cdv.setUint32(24, uncompressed.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);

    localParts.push(lh, compressed);
    centralParts.push(cd);
    offset += lh.length + compressed.length;
  }

  const cdSize = centralParts.reduce((a, b) => a + b.length, 0);
  const eocd = new Uint8Array(22);
  const eocdv = new DataView(eocd.buffer);
  eocdv.setUint32(0, 0x06054b50, true);
  eocdv.setUint16(8, entries.length, true);
  eocdv.setUint16(10, entries.length, true);
  eocdv.setUint32(12, cdSize, true);
  eocdv.setUint32(16, offset, true);

  const totalLen = offset + cdSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of [...localParts, ...centralParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

test('parseIndianAmountToPaise handles rupees, commas, parentheses, Dr/Cr, and Devanagari digits', () => {
  assert.deepEqual(parseIndianAmountToPaise('₹1,23,456.50'), { paise: 12345650, dcFlag: null });
  assert.deepEqual(parseIndianAmountToPaise('(500.00)'), { paise: -50000, dcFlag: null });
  assert.deepEqual(parseIndianAmountToPaise('1,200 Dr'), { paise: 120000, dcFlag: 'dr' });
  assert.deepEqual(parseIndianAmountToPaise('450.25 Cr'), { paise: 45025, dcFlag: 'cr' });
  assert.deepEqual(parseIndianAmountToPaise('₹१२३४.५०'), { paise: 123450, dcFlag: null });
  assert.equal(parseIndianAmountToPaise('not-money').paise, null);
  assert.ok(parseIndianAmountToPaise('not-money').error);
});

test('parseFlexibleDateToIso handles ISO, DD/MM/YYYY, Devanagari digits, and Excel serial dates', () => {
  assert.equal(parseFlexibleDateToIso('2026-12-24'), '2026-12-24');
  assert.equal(parseFlexibleDateToIso('24/12/2026'), '2026-12-24');
  assert.equal(parseFlexibleDateToIso('२४/१२/२०२६'), '2026-12-24');
  assert.equal(parseFlexibleDateToIso('46380'), '2026-12-24');
  assert.equal(parseFlexibleDateToIso('31/02/2026'), null);
});

test('autoSuggestMappings confirms exact matches and requires confirmation for partial matches', () => {
  const mappings = autoSuggestMappings(
    ['Party Name', 'Primary Mobile Number', 'Outstanding'],
    'customers'
  );
  const byKey = Object.fromEntries(mappings.map((m) => [m.fieldKey, m]));
  assert.equal(byKey.name.confidence, 'high');
  assert.equal(byKey.name.confirmed, true);
  assert.equal(byKey.phone.confidence, 'medium');
  assert.equal(byKey.phone.confirmed, false); // requires owner confirmation!
  assert.equal(byKey.openingBalance.confidence, 'high');
  assert.equal(byKey.openingBalance.confirmed, true);
});

test('parseXlsxBuffer extracts deflated OOXML sheets, Hindi sharedStrings, and detects <f> formula cells', async () => {
  const zipBytes = buildTestZip([
    {
      name: 'xl/workbook.xml',
      content: `<workbook><sheets><sheet name="Parties" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      deflate: true,
    },
    {
      name: 'xl/sharedStrings.xml',
      content: `<sst><si><t>Customer Name</t></si><si><t>Mobile</t></si><si><t>Balance</t></si><si><t>रमेश मेडिकल</t></si></sst>`,
      deflate: true,
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      content: `<worksheet><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>
        <row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="inlineStr"><is><t>9876543210</t></is></c><c r="C2"><f>SUM(100,200)</f><v>300</v></c></row>
      </sheetData></worksheet>`,
      deflate: true,
    },
  ]);

  const sheet = await parseXlsxBuffer(zipBytes, (raw) => new Uint8Array(zlib.inflateRawSync(raw)));
  assert.equal(sheet.format, 'xlsx');
  assert.equal(sheet.sheetName, 'Parties');
  assert.deepEqual(sheet.headers, ['Customer Name', 'Mobile', 'Balance']);
  assert.equal(sheet.rows.length, 1);
  assert.equal(sheet.rows[0].cells['Customer Name'], 'रमेश मेडिकल');
  assert.deepEqual(sheet.rows[0].formulaCells, ['Balance']);
});

test('validateImportRowsChunked flags formulas, duplicates, missing fields, and exports safe CSV', async () => {
  const csv = [
    'Customer Name,Mobile,Opening Balance',
    'Amit Kumar,9876543210,"₹1,200.50"',
    'Amit Dup,9876543210,500',
    ',9876500001,100',
    'Formula Row,9876500002,=CMD|\' /C calc\'!A0',
    'Existing Cust,9999988888,200',
  ].join('\n');

  const sheet = parseCsvText(csv);
  const mappings = autoSuggestMappings(sheet.headers, 'customers');
  const report = await validateImportRowsChunked({
    sheet,
    categoryId: 'customers',
    sourceId: 'custom_csv',
    mappings,
    existing: { customerPhones: new Set(['+919999988888']) },
    chunkSize: 2,
  });

  assert.equal(report.totalRows, 5);
  assert.equal(report.validCount, 1);
  assert.equal(report.warningCount, 1); // existing customer warning
  assert.equal(report.errorCount, 3); // duplicate phone, missing name, formula detected
  assert.equal(report.formulaRowCount, 1);
  assert.ok(report.issues.some((i) => i.code === 'duplicate_identifier'));
  assert.ok(report.issues.some((i) => i.code === 'missing_required'));
  assert.ok(report.issues.some((i) => i.code === 'formula_detected'));

  const reportCsv = buildValidationReportCsv(report);
  assert.equal(reportCsv.startsWith('\uFEFF'), true);
  assert.equal(reportCsv.includes('formula_detected'), true);
});

test('chunked validation handles 100, 1,000, and 5,000 row CSV datasets cleanly', async () => {
  for (const size of [100, 1000, 5000]) {
    const lines = ['Customer Name,Mobile,Opening Balance'];
    for (let i = 0; i < size; i += 1) {
      const phone = String(9000000000 + i);
      lines.push(`Customer ${i},${phone},${(i % 500) + 10}.50`);
    }
    const sheet = parseCsvText(lines.join('\n'));
    const mappings = autoSuggestMappings(sheet.headers, 'customers');
    const report = await validateImportRowsChunked({
      sheet,
      categoryId: 'customers',
      sourceId: 'easysol',
      mappings,
      chunkSize: 1000,
    });
    assert.equal(report.totalRows, size);
    assert.equal(report.validCount, size);
    assert.equal(report.errorCount, 0);
  }
});

test('collectImportedFingerprints ignores dry runs and rolled-back imports for idempotency', () => {
  const history: EasySwitchHistoryRecord[] = [
    {
      importId: 'i1',
      pharmacyId: 'p1',
      sourceId: 'custom_csv',
      categoryId: 'customers',
      fileName: 'a.csv',
      dryRun: true,
      startedAt: '',
      completedAt: '',
      totalRows: 1,
      importedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      status: 'dry_run',
      importedFingerprints: ['fp_dry'],
      createdRecordIds: [],
      rollbackEligible: false,
    },
    {
      importId: 'i2',
      pharmacyId: 'p1',
      sourceId: 'custom_csv',
      categoryId: 'customers',
      fileName: 'b.csv',
      dryRun: false,
      startedAt: '',
      completedAt: '',
      totalRows: 1,
      importedCount: 1,
      skippedCount: 0,
      failedCount: 0,
      status: 'rolled_back',
      importedFingerprints: ['fp_rb'],
      createdRecordIds: [],
      rollbackEligible: false,
    },
    {
      importId: 'i3',
      pharmacyId: 'p1',
      sourceId: 'custom_csv',
      categoryId: 'customers',
      fileName: 'c.csv',
      dryRun: false,
      startedAt: '',
      completedAt: '',
      totalRows: 1,
      importedCount: 1,
      skippedCount: 0,
      failedCount: 0,
      status: 'completed',
      importedFingerprints: ['fp_live'],
      createdRecordIds: [],
      rollbackEligible: false,
    },
  ];

  const fps = collectImportedFingerprints(history, 'customers');
  assert.equal(fps.has('fp_dry'), false);
  assert.equal(fps.has('fp_rb'), false);
  assert.equal(fps.has('fp_live'), true);
});
