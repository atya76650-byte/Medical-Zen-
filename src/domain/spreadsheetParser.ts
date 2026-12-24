export interface ParsedSpreadsheet {
  format: 'csv' | 'xlsx';
  sheetName: string;
  headers: string[];
  rows: Array<{
    rowNumber: number; // 1-based data row index (spreadsheet row = rowNumber + 1)
    cells: Record<string, string>;
    formulaCells: string[]; // column headers that contained Excel formula expressions
  }>;
  warnings: string[];
}

export interface InflateRawFn {
  (data: Uint8Array): Promise<Uint8Array> | Uint8Array;
}

const MAX_ROWS_GUARD = 25_000;

export function parseCsvText(text: string): ParsedSpreadsheet {
  const clean = text.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  // Auto-detect delimiter from first non-empty line (comma vs tab vs semicolon)
  const firstLine = clean.split(/\r?\n/, 1)[0] || '';
  const commaCount = (firstLine.match(/,/g) || []).length;
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const delimiter =
    tabCount > commaCount && tabCount >= semiCount
      ? '\t'
      : semiCount > commaCount && semiCount > tabCount
        ? ';'
        : ',';

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      currentRow.push(currentField);
      currentField = '';
      if (currentRow.some((c) => c.trim() !== '')) records.push(currentRow);
      currentRow = [];
      if (records.length > MAX_ROWS_GUARD + 1) break;
    } else if (ch === '\n') {
      currentRow.push(currentField);
      currentField = '';
      if (currentRow.some((c) => c.trim() !== '')) records.push(currentRow);
      currentRow = [];
      if (records.length > MAX_ROWS_GUARD + 1) break;
    } else {
      currentField += ch;
    }
  }
  currentRow.push(currentField);
  if (currentRow.some((c) => c.trim() !== '')) records.push(currentRow);

  const warnings: string[] = [];
  if (inQuotes) warnings.push('Unclosed quote detected near end of CSV file.');
  if (records.length > MAX_ROWS_GUARD + 1) {
    warnings.push(`File exceeded ${MAX_ROWS_GUARD.toLocaleString('en-IN')} rows; extra rows truncated for browser safety.`);
  }

  if (records.length === 0) {
    return { format: 'csv', sheetName: 'CSV', headers: [], rows: [], warnings };
  }

  const rawHeaders = records[0].map((h, idx) => h.trim() || `Column ${idx + 1}`);
  const headers = deduplicateHeaders(rawHeaders);
  const rows: ParsedSpreadsheet['rows'] = [];

  for (let r = 1; r < records.length; r += 1) {
    const rec = records[r];
    const cells: Record<string, string> = {};
    const formulaCells: string[] = [];
    for (let c = 0; c < headers.length; c += 1) {
      const h = headers[c];
      const val = (rec[c] ?? '').trim();
      cells[h] = val;
      if (/^[=+\-@]/.test(val) && !/^[-+]?\d[\d,.\s]*$/.test(val) && !/^\+\d{1,3}[\s-]?\d{7,12}$/.test(val)) {
        formulaCells.push(h);
      }
    }
    rows.push({ rowNumber: r, cells, formulaCells });
  }

  return { format: 'csv', sheetName: 'CSV', headers, rows, warnings };
}

function deduplicateHeaders(raw: string[]): string[] {
  const counts = new Map<string, number>();
  return raw.map((h) => {
    const prev = counts.get(h) || 0;
    counts.set(h, prev + 1);
    return prev === 0 ? h : `${h} (${prev + 1})`;
  });
}

async function defaultInflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'function') {
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([compressed as BlobPart]).stream().pipeThrough(ds);
    const ab = await new Response(stream).arrayBuffer();
    return new Uint8Array(ab);
  }
  throw new Error('This browser does not support built-in XLSX decompression. Please export as CSV.');
}

function readU16LE(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function readU32LE(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

async function extractZipEntries(
  bytes: Uint8Array,
  inflateRaw: InflateRawFn
): Promise<Map<string, Uint8Array>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');
  const entries = new Map<string, Uint8Array>();

  // Locate End of Central Directory (EOCD) record signature 0x06054b50
  let eocdOffset = -1;
  const searchStart = Math.max(0, bytes.length - 65_557);
  for (let i = bytes.length - 22; i >= searchStart; i -= 1) {
    if (readU32LE(view, i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid XLSX archive (missing ZIP central directory). Ensure the file is a valid .xlsx export.');
  }

  const cdCount = readU16LE(view, eocdOffset + 10);
  let cdOffset = readU32LE(view, eocdOffset + 16);

  for (let i = 0; i < cdCount; i += 1) {
    if (cdOffset + 46 > bytes.length || readU32LE(view, cdOffset) !== 0x02014b50) {
      break;
    }
    const compressionMethod = readU16LE(view, cdOffset + 10);
    const compressedSize = readU32LE(view, cdOffset + 20);
    const nameLen = readU16LE(view, cdOffset + 28);
    const extraLen = readU16LE(view, cdOffset + 30);
    const commentLen = readU16LE(view, cdOffset + 32);
    const localHeaderOffset = readU32LE(view, cdOffset + 42);

    const nameBytes = bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen);
    const entryName = decoder.decode(nameBytes).replace(/\\/g, '/');
    cdOffset += 46 + nameLen + extraLen + commentLen;

    // Skip unneeded entries for speed & safety
    if (
      !entryName.startsWith('xl/sharedStrings.xml') &&
      !entryName.startsWith('xl/workbook.xml') &&
      !entryName.startsWith('xl/worksheets/sheet')
    ) {
      continue;
    }

    if (localHeaderOffset + 30 > bytes.length || readU32LE(view, localHeaderOffset) !== 0x04034b50) {
      continue;
    }
    const localNameLen = readU16LE(view, localHeaderOffset + 26);
    const localExtraLen = readU16LE(view, localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compressedSize);

    if (compressionMethod === 0) {
      entries.set(entryName, rawSlice);
    } else if (compressionMethod === 8) {
      const inflated = await inflateRaw(rawSlice);
      entries.set(entryName, inflated);
    }
  }

  return entries;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  const siRegex = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const inner = siMatch[1];
    // Concatenate all <t> runs while skipping phonetic <rPh> blocks
    const withoutPhonetic = inner.replace(/<rPh[\s\S]*?<\/rPh>/g, '');
    const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let tMatch: RegExpExecArray | null;
    let text = '';
    while ((tMatch = tRegex.exec(withoutPhonetic)) !== null) {
      text += decodeXmlEntities(tMatch[1]);
    }
    strings.push(text);
  }
  return strings;
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/\d+/g, '').toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function parseWorksheetXml(
  xml: string,
  sharedStrings: string[]
): { rows: string[][]; formulaCoords: Set<string> } {
  const rows: string[][] = [];
  const formulaCoords = new Set<string>();
  const rowRegex = /<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(xml)) !== null) {
    const rowInner = rowMatch[1];
    const rowValues: string[] = [];
    const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;
    let fallbackColIdx = 0;

    while ((cellMatch = cellRegex.exec(rowInner)) !== null) {
      const attrs = cellMatch[1] || '';
      const body = cellMatch[2] || '';
      const rMatch = /\br="([A-Z]+\d+)"/i.exec(attrs);
      const tMatch = /\bt="([^"]+)"/.exec(attrs);
      const cellType = tMatch ? tMatch[1] : '';
      const colIdx = rMatch ? colRefToIndex(rMatch[1]) : fallbackColIdx;
      fallbackColIdx = colIdx + 1;

      const hasFormula = /<f(?:\s[^>]*)?>|<f\s*\/>/.test(body);
      if (hasFormula) {
        formulaCoords.add(`${rows.length}:${colIdx}`);
      }

      let value = '';
      if (cellType === 's') {
        const vMatch = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body);
        const sIdx = vMatch ? parseInt(vMatch[1].trim(), 10) : -1;
        value = Number.isFinite(sIdx) && sIdx >= 0 ? sharedStrings[sIdx] ?? '' : '';
      } else if (cellType === 'inlineStr') {
        const tTag = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/.exec(body);
        value = tTag ? decodeXmlEntities(tTag[1]) : '';
      } else if (cellType === 'b') {
        const vMatch = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body);
        value = vMatch?.[1]?.trim() === '1' ? 'TRUE' : 'FALSE';
      } else {
        const vMatch = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body);
        value = vMatch ? decodeXmlEntities(vMatch[1].trim()) : '';
      }

      while (rowValues.length < colIdx) rowValues.push('');
      rowValues[colIdx] = value.trim();
    }

    if (rowValues.some((v) => v !== '')) {
      rows.push(rowValues);
    }
    if (rows.length > MAX_ROWS_GUARD + 1) break;
  }

  return { rows, formulaCoords };
}

export async function parseXlsxBuffer(
  buffer: ArrayBuffer | Uint8Array,
  inflateRaw: InflateRawFn = defaultInflateRaw
): Promise<ParsedSpreadsheet> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const decoder = new TextDecoder('utf-8');
  const entries = await extractZipEntries(bytes, inflateRaw);

  const warnings: string[] = [];
  let sheetName = 'Sheet1';
  const wbBytes = entries.get('xl/workbook.xml');
  if (wbBytes) {
    const wbXml = decoder.decode(wbBytes);
    const nameMatch = /<sheet\b[^>]*\bname="([^"]+)"/.exec(wbXml);
    if (nameMatch) sheetName = decodeXmlEntities(nameMatch[1]);
  }

  const ssBytes = entries.get('xl/sharedStrings.xml');
  const sharedStrings = ssBytes ? parseSharedStringsXml(decoder.decode(ssBytes)) : [];

  // Pick first worksheet
  const sheetKey = Array.from(entries.keys())
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort()[0];
  if (!sheetKey) {
    throw new Error('No worksheet found inside this .xlsx file.');
  }

  const sheetXml = decoder.decode(entries.get(sheetKey)!);
  const { rows: rawRows, formulaCoords } = parseWorksheetXml(sheetXml, sharedStrings);

  if (rawRows.length === 0) {
    return { format: 'xlsx', sheetName, headers: [], rows: [], warnings };
  }

  if (rawRows.length > MAX_ROWS_GUARD + 1) {
    warnings.push(`Worksheet exceeded ${MAX_ROWS_GUARD.toLocaleString('en-IN')} rows; extra rows truncated for browser safety.`);
  }

  const maxCols = rawRows.reduce((m, r) => Math.max(m, r.length), 0);
  const rawHeaders: string[] = [];
  for (let c = 0; c < maxCols; c += 1) {
    rawHeaders.push((rawRows[0][c] || '').trim() || `Column ${c + 1}`);
  }
  const headers = deduplicateHeaders(rawHeaders);

  const rows: ParsedSpreadsheet['rows'] = [];
  for (let r = 1; r < rawRows.length; r += 1) {
    const rec = rawRows[r];
    const cells: Record<string, string> = {};
    const formulaCells: string[] = [];
    for (let c = 0; c < headers.length; c += 1) {
      const h = headers[c];
      const val = (rec[c] ?? '').trim();
      cells[h] = val;
      if (formulaCoords.has(`${r}:${c}`)) {
        formulaCells.push(h);
      } else if (
        /^[=+\-@]/.test(val) &&
        !/^[-+]?\d[\d,.\s]*$/.test(val) &&
        !/^\+\d{1,3}[\s-]?\d{7,12}$/.test(val)
      ) {
        formulaCells.push(h);
      }
    }
    rows.push({ rowNumber: r, cells, formulaCells });
  }

  return { format: 'xlsx', sheetName, headers, rows, warnings };
}

export async function parseSpreadsheetFile(
  file: File,
  inflateRaw?: InflateRawFn
): Promise<ParsedSpreadsheet> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.xlsx')) {
    const buf = await file.arrayBuffer();
    return parseXlsxBuffer(buf, inflateRaw);
  }
  if (lower.endsWith('.xls')) {
    throw new Error('Legacy binary .xls format is not supported directly. Please Save As .xlsx or .csv from your software and upload again.');
  }
  const text = await file.text();
  return parseCsvText(text);
}
