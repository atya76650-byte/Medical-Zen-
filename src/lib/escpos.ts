import { formatPaise } from '../domain/rules.ts';
import type { PrintableDocument } from './printDocuments.ts';

export const ESC = 0x1b;
export const GS = 0x1d;
export const LF = 0x0a;

export type EscPosAlign = 'left' | 'center' | 'right';

export function sanitizeEscPosText(input: string): string {
  return input
    .replace(/₹/g, 'Rs.')
    .replace(/[—–]/g, '-')
    .replace(/[•·]/g, '*')
    .replace(/→/g, '->')
    .replace(/[^\x20-\x7E]/g, ' ');
}

function moneyAscii(paise: number): string {
  return `Rs.${formatPaise(paise, false)}`;
}

function formatDateAscii(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function wrapColumns(text: string, cols: number): string[] {
  const clean = sanitizeEscPosText(text).trim();
  if (!clean) return [];
  const words = clean.split(/\s+/);
  const out: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word.slice(0, cols);
    } else if (current.length + 1 + word.length <= cols) {
      current += ` ${word}`;
    } else {
      out.push(current);
      current = word.slice(0, cols);
    }
  }
  if (current) out.push(current);
  return out;
}

function twoColumnLine(left: string, right: string, cols: number): string {
  const cleanLeft = sanitizeEscPosText(left);
  const cleanRight = sanitizeEscPosText(right);
  const maxLeft = Math.max(4, cols - cleanRight.length - 1);
  const l = cleanLeft.length > maxLeft ? cleanLeft.slice(0, maxLeft) : cleanLeft;
  const spaces = Math.max(1, cols - l.length - cleanRight.length);
  return `${l}${' '.repeat(spaces)}${cleanRight}`;
}

export class EscPosBuilder {
  private readonly chunks: number[] = [];

  init(): this {
    this.chunks.push(ESC, 0x40);
    return this;
  }

  align(mode: EscPosAlign): this {
    const n = mode === 'center' ? 1 : mode === 'right' ? 2 : 0;
    this.chunks.push(ESC, 0x61, n);
    return this;
  }

  bold(enabled: boolean): this {
    this.chunks.push(ESC, 0x45, enabled ? 1 : 0);
    return this;
  }

  textSize(scale: 'normal' | 'double_height' | 'double_both'): this {
    const n = scale === 'double_both' ? 0x11 : scale === 'double_height' ? 0x01 : 0x00;
    this.chunks.push(GS, 0x21, n);
    return this;
  }

  line(text: string): this {
    const clean = sanitizeEscPosText(text);
    for (let i = 0; i < clean.length; i++) {
      this.chunks.push(clean.charCodeAt(i));
    }
    this.chunks.push(LF);
    return this;
  }

  rule(cols: number, char: '-' | '=' = '-'): this {
    return this.line(char.repeat(cols));
  }

  feed(lines: number = 1): this {
    this.chunks.push(ESC, 0x64, Math.max(0, Math.min(10, Math.round(lines))));
    return this;
  }

  cut(): this {
    // Feed and partial cut (GS V 66 0) supported on Epson/XPrinter/TVS/Rugtek ESC/POS printers
    this.chunks.push(GS, 0x56, 66, 0);
    return this;
  }

  toUint8Array(): Uint8Array {
    return new Uint8Array(this.chunks);
  }
}

export interface EscPosBuildOptions {
  columns?: 42 | 48;
  autoCut?: boolean;
}

export function buildEscPosReceiptBytes(
  doc: PrintableDocument,
  options?: EscPosBuildOptions
): Uint8Array {
  const cols: 42 | 48 = options?.columns === 42 ? 42 : 48;
  const autoCut = options?.autoCut !== false;
  const b = new EscPosBuilder();

  b.init();

  // Header
  b.align('center').bold(true).textSize('double_height');
  for (const w of wrapColumns(doc.pharmacyName, Math.floor(cols))) {
    b.line(w);
  }
  b.textSize('normal').bold(false);

  if (doc.tagline) {
    for (const w of wrapColumns(doc.tagline, cols)) b.line(w);
  }
  for (const w of wrapColumns(doc.address, cols)) b.line(w);
  if (doc.phone) {
    b.line(`Ph: ${doc.phone}`);
  }
  if (doc.showGstin && doc.gstin) {
    b.line(`GSTIN: ${doc.gstin}`);
  }
  if (doc.showDrugLicence && doc.drugLicenceNo) {
    b.line(`DL: ${doc.drugLicenceNo}`);
  }
  if (doc.headerNote) {
    for (const w of wrapColumns(doc.headerNote, cols)) b.line(w);
  }

  b.bold(true).line(doc.title).bold(false);
  if (doc.isCancelled) {
    b.bold(true).line('*** CANCELLED ***').bold(false);
  }

  b.align('left').rule(cols, '=');
  b.line(twoColumnLine(`No: ${doc.docNumber}`, doc.statusLabel, cols));
  b.line(`Date: ${formatDateAscii(doc.dateIso)}`);
  b.line(
    `${doc.counterpartyLabel}: ${doc.counterpartyName}${
      doc.counterpartyPhone ? ` (${doc.counterpartyPhone})` : ''
    }`
  );
  if (doc.counterpartyGstin) {
    b.line(`GSTIN: ${doc.counterpartyGstin}`);
  }
  if (doc.referenceSummary) {
    for (const w of wrapColumns(doc.referenceSummary, cols)) b.line(w);
  }
  if (doc.scheduleHNote) {
    for (const w of wrapColumns(doc.scheduleHNote, cols)) b.line(w);
  }

  b.rule(cols, '-');
  b.bold(true).line(twoColumnLine('Item / Batch / Qty x Rate', 'Amount', cols)).bold(false);
  b.rule(cols, '-');

  for (const item of doc.lines) {
    const title = item.subline ? `${item.name} (${item.subline})` : item.name;
    for (const w of wrapColumns(title, cols)) {
      b.line(w);
    }
    const leftMetaParts: string[] = [];
    if (item.batch) leftMetaParts.push(`B:${item.batch}`);
    if (item.expiry) leftMetaParts.push(`E:${item.expiry}`);
    leftMetaParts.push(`${item.qtyLabel}x${formatPaise(item.unitRatePaise, false)}`);
    if (typeof item.gstPercent === 'number') leftMetaParts.push(`GST:${item.gstPercent}%`);
    b.line(twoColumnLine(leftMetaParts.join(' '), moneyAscii(item.totalPaise), cols));
  }

  b.rule(cols, '-');
  if (typeof doc.subtotalPaise === 'number') {
    b.line(twoColumnLine('Subtotal', moneyAscii(doc.subtotalPaise), cols));
  }
  if (doc.discountPaise && doc.discountPaise > 0) {
    b.line(twoColumnLine('Discount', `-${moneyAscii(doc.discountPaise)}`, cols));
  }
  if (typeof doc.taxPaise === 'number' && doc.taxPaise > 0) {
    b.line(twoColumnLine('Incl. GST', moneyAscii(doc.taxPaise), cols));
  }
  if (doc.roundOffPaise && doc.roundOffPaise !== 0) {
    b.line(
      twoColumnLine(
        'Round-off',
        `${doc.roundOffPaise > 0 ? '+' : ''}${moneyAscii(doc.roundOffPaise)}`,
        cols
      )
    );
  }

  b.bold(true).textSize('double_height');
  b.line(twoColumnLine(doc.grandTotalLabel, moneyAscii(doc.grandTotalPaise), cols));
  b.textSize('normal').bold(false);

  if (doc.payments.length > 0) {
    b.rule(cols, '-');
    for (const p of doc.payments) {
      const label = p.reference ? `${p.label} (${p.reference})` : p.label;
      b.line(twoColumnLine(label, moneyAscii(p.amountPaise), cols));
    }
  }
  if (typeof doc.collectedPaise === 'number') {
    b.line(twoColumnLine('Collected', moneyAscii(doc.collectedPaise), cols));
  }
  if (doc.creditDuePaise && doc.creditDuePaise > 0) {
    b.line(twoColumnLine('Udhar Due', moneyAscii(doc.creditDuePaise), cols));
  }
  if (doc.changePaise && doc.changePaise > 0) {
    b.line(twoColumnLine('Change Returned', moneyAscii(doc.changePaise), cols));
  }
  if (typeof doc.balanceAfterPaise === 'number') {
    b.line(twoColumnLine('Balance Due', moneyAscii(doc.balanceAfterPaise), cols));
  }

  if (doc.notes) {
    b.rule(cols, '-');
    for (const w of wrapColumns(`Note: ${doc.notes}`, cols)) b.line(w);
  }

  if (doc.termsAndConditions || doc.footerNote) {
    b.rule(cols, '=');
    b.align('center');
    if (doc.termsAndConditions) {
      for (const w of wrapColumns(doc.termsAndConditions, cols)) b.line(w);
    }
    if (doc.footerNote) {
      for (const w of wrapColumns(doc.footerNote, cols)) b.line(w);
    }
  }

  b.align('center').line('Thank you - Get Well Soon').feed(3);
  if (autoCut) {
    b.cut();
  }
  return b.toUint8Array();
}

export function formatEscPosTextPreview(
  doc: PrintableDocument,
  columns: 42 | 48 = 48
): string {
  const bytes = buildEscPosReceiptBytes(doc, { columns, autoCut: false });
  const chars: string[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte === ESC || byte === GS) {
      // Skip 2-byte ESC/GS command pairs + arg byte
      const next = bytes[i + 1];
      if (next === 0x40) {
        i += 1;
      } else {
        i += 2;
      }
      continue;
    }
    if (byte === LF) {
      chars.push('\n');
    } else if (byte >= 0x20 && byte <= 0x7e) {
      chars.push(String.fromCharCode(byte));
    }
  }
  return chars.join('').trim();
}
