import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCAN_PARSER_VERSION,
  inspectScanUrl,
  normaliseUniversalScanInput,
  parseScanPayload,
  sha256HexSync,
} from './scanPayloadParser.ts';
import { stepBarcodeWedgeBuffer } from './rules.ts';

test('1D barcodes: EAN-13, EAN-8, UPC-A, UPC-E, Code 128, Code 39, ITF', () => {
  const ean13 = parseScanPayload('8901030386763', { symbology: 'EAN_13' });
  assert.equal(ean13.classification, 'traditional_barcode');
  assert.equal(ean13.isProductCode, true);
  assert.equal(ean13.gtin13, '8901030386763');
  assert.equal(ean13.gtinCheckDigitValid, true);
  assert.equal(ean13.parserVersion, SCAN_PARSER_VERSION);

  const ean8 = parseScanPayload('96385074', { symbology: 'EAN_8' });
  assert.equal(ean8.classification, 'traditional_barcode');
  assert.equal(ean8.gtin, '96385074');
  assert.equal(ean8.gtinCheckDigitValid, true);

  const upca = parseScanPayload('012345678905', { symbology: 'UPC_A' });
  assert.equal(upca.classification, 'traditional_barcode');
  assert.equal(upca.gtin, '012345678905');
  assert.equal(upca.gtinCheckDigitValid, true);

  const upce = parseScanPayload('01234505', { symbology: 'UPC_E' });
  assert.equal(upce.classification, 'traditional_barcode');
  assert.equal(upce.symbology, 'UPC_E');

  const code128 = parseScanPayload('MED-128-99881', { symbology: 'CODE_128' });
  assert.equal(code128.classification, 'traditional_barcode');
  assert.equal(code128.primaryBarcode, 'MED12899881');

  const code39 = parseScanPayload('AB-3904', { symbology: 'CODE_39' });
  assert.equal(code39.classification, 'traditional_barcode');
  assert.equal(code39.symbology, 'CODE_39');

  const itf = parseScanPayload('10012345678902', { symbology: 'ITF' });
  assert.equal(itf.classification, 'traditional_barcode');
  assert.equal(itf.gtinCheckDigitValid, true);
});

test('Ordinary QR text is classified safely without creating fake GTIN or trusting text fields', () => {
  const res = parseScanPayload('Store below 25C away from moisture. Keep out of reach of children.', {
    symbology: 'QR_CODE',
  });
  assert.equal(res.classification, 'qr_text');
  assert.equal(res.isProductCode, false);
  assert.equal(res.isGs1, false);
  assert.equal(res.primaryBarcode, '');
  assert.ok(res.qrText?.includes('Store below 25C'));
});

test('Ordinary HTTPS QR URL is inspected cleanly and query params are NEVER treated as medicine data', () => {
  const url = 'https://pharma-info.example.com/leaflet?batch=FAKE99&expiry=2099-01-01';
  const res = parseScanPayload(url, { symbology: 'QR_CODE' });
  assert.equal(res.classification, 'qr_url');
  assert.equal(res.isGs1, false);
  assert.equal(res.isProductCode, false);
  assert.equal(res.batchNumber, null);
  assert.equal(res.expiryDate, null);
  assert.equal(res.urlSafety?.isSafeHttps, true);
  assert.equal(res.urlSafety?.isBlocked, false);
  assert.equal(res.urlSafety?.hostname, 'pharma-info.example.com');
  assert.ok(res.parseWarnings.some((w) => w.includes('NOT trusted')));
});

test('Malicious, unencrypted HTTP, and credentialed URLs are strictly blocked', () => {
  const jsUrl = parseScanPayload('javascript:alert(1)', { symbology: 'QR_CODE' });
  assert.equal(jsUrl.classification, 'qr_url');
  assert.equal(jsUrl.urlSafety?.isBlocked, true);
  assert.equal(jsUrl.urlSafety?.isSafeHttps, false);
  assert.ok(jsUrl.parseErrors.some((e) => e.includes('dangerous URI scheme')));

  const obfuscatedJs = inspectScanUrl('  java\nscript:alert(document.cookie)');
  assert.equal(obfuscatedJs.isBlocked, true);
  assert.equal(obfuscatedJs.scheme, 'javascript');

  const dataUrl = parseScanPayload('data:text/html,<script>alert(1)</script>');
  assert.equal(dataUrl.urlSafety?.isBlocked, true);

  const httpUrl = parseScanPayload('http://insecure.example.com/medicine');
  assert.equal(httpUrl.urlSafety?.isBlocked, true);
  assert.equal(httpUrl.urlSafety?.isSafeHttps, false);

  const credsUrl = parseScanPayload('https://admin:secret123@phishing.example.com/login');
  assert.equal(credsUrl.urlSafety?.hasCredentials, true);
  assert.equal(credsUrl.urlSafety?.isBlocked, true);
});

test('GS1 DataMatrix: parenthesized and FNC1 (\\u001d) with serial number AI (21)', () => {
  const paren = parseScanPayload('(01)08901030386763(11)250115(10)DL26B01(17)280630(21)SN9001', {
    symbology: 'DATA_MATRIX',
  });
  assert.equal(paren.classification, 'gs1_datamatrix');
  assert.equal(paren.isGs1, true);
  assert.equal(paren.gtin, '08901030386763');
  assert.equal(paren.gtin13, '8901030386763');
  assert.equal(paren.gtinCheckDigitValid, true);
  assert.equal(paren.mfgDate, '2025-01-15');
  assert.equal(paren.batchNumber, 'DL26B01');
  assert.equal(paren.expiryDate, '2028-06-30');
  assert.equal(paren.serialNumber, 'SN9001');
  assert.equal(paren.parseErrors.length, 0);

  const fnc1 = parseScanPayload(
    ']d201089010303867631728063010DL26B01\u001d21SN9002\u001d11250115',
    { symbology: 'DATA_MATRIX' }
  );
  assert.equal(fnc1.classification, 'gs1_datamatrix');
  assert.equal(fnc1.aimPrefix, ']d2');
  assert.equal(fnc1.gtin, '08901030386763');
  assert.equal(fnc1.gtinCheckDigitValid, true);
  assert.equal(fnc1.batchNumber, 'DL26B01');
  assert.equal(fnc1.serialNumber, 'SN9002');
  assert.equal(fnc1.mfgDate, '2025-01-15');
  assert.equal(fnc1.expiryDate, '2028-06-30');
});

test('GS1 DataMatrix error handling: truncated payload, unknown AI, malformed calendar dates, bad check digit', () => {
  const truncated = parseScanPayload('(01)0890103038', { symbology: 'DATA_MATRIX' });
  assert.equal(truncated.classification, 'gs1_datamatrix');
  assert.equal(truncated.gtinCheckDigitValid, false);
  assert.ok(truncated.parseErrors.some((e) => e.toLowerCase().includes('truncated')));

  const rawTruncated = parseScanPayload(']d20108901030');
  assert.equal(rawTruncated.classification, 'gs1_datamatrix');
  assert.ok(rawTruncated.parseErrors.length > 0);

  const unknownAi = parseScanPayload('(01)08901030386763(999)INTERNALXYZ(10)LOT9');
  assert.equal(unknownAi.gtin, '08901030386763');
  assert.equal(unknownAi.batchNumber, 'LOT9');
  assert.ok(unknownAi.parseWarnings.some((w) => w.includes('Unrecognized GS1 Application Identifier (999)')));

  const badMonth = parseScanPayload('(01)08901030386763(17)281332');
  assert.equal(badMonth.expiryDate, null);
  assert.ok(badMonth.parseErrors.some((e) => e.includes('Invalid month')));

  const feb30 = parseScanPayload('(01)08901030386763(17)280230');
  assert.equal(feb30.expiryDate, null);
  assert.ok(feb30.parseErrors.some((e) => e.includes('Invalid calendar day')));

  const badCheckDigit = parseScanPayload('(01)08901030386760(10)LOT1');
  assert.equal(badCheckDigit.gtinCheckDigitValid, false);
  assert.ok(badCheckDigit.parseErrors.some((e) => e.includes('check-digit validation')));
});

test('GS1 Digital Link URL extracts GTIN, Lot, Serial, Mfg & Expiry while validating HTTPS safety', () => {
  const dl = parseScanPayload(
    'https://id.gs1.org/01/08901030386763/10/DL26B01/21/SER42?17=280630&11=250115',
    { symbology: 'QR_CODE' }
  );
  assert.equal(dl.classification, 'gs1_digital_link');
  assert.equal(dl.isGs1, true);
  assert.equal(dl.isProductCode, true);
  assert.equal(dl.gtin, '08901030386763');
  assert.equal(dl.gtin13, '8901030386763');
  assert.equal(dl.gtinCheckDigitValid, true);
  assert.equal(dl.batchNumber, 'DL26B01');
  assert.equal(dl.serialNumber, 'SER42');
  assert.equal(dl.mfgDate, '2025-01-15');
  assert.equal(dl.expiryDate, '2028-06-30');
  assert.equal(dl.digitalLinkDomain, 'id.gs1.org');
  assert.equal(dl.urlSafety?.isSafeHttps, true);

  // Pads EAN-13 path segment /01/8901030386763 to 14-digit GTIN
  const dl13 = parseScanPayload('https://brand.example.com/01/8901030386763/10/B123?17=271200');
  assert.equal(dl13.classification, 'gs1_digital_link');
  assert.equal(dl13.gtin, '08901030386763');
  assert.equal(dl13.gtin13, '8901030386763');
  assert.equal(dl13.expiryDate, '2027-12-31');
});

test('Unknown / empty / control inputs + keyboard wedge preservation + SHA-256 helper', () => {
  const empty = parseScanPayload('   ');
  assert.equal(empty.classification, 'unknown');

  const symOnly = parseScanPayload('***');
  assert.equal(symOnly.classification, 'unknown');

  const dl = 'https://id.gs1.org/01/08901030386763/10/LOT-1?17=280630';
  assert.equal(normaliseUniversalScanInput(dl), dl);

  // Keyboard-wedge scanner burst for GS1 Digital Link must retain full URL punctuation
  let state = { buffer: '', lastKeyAtMs: 0 };
  let t = 1000;
  for (const ch of dl) {
    const r = stepBarcodeWedgeBuffer(state, ch, t);
    state = r.nextState;
    t += 10;
  }
  const done = stepBarcodeWedgeBuffer(state, 'Enter', t);
  assert.equal(done.scannedBarcode, dl);

  // Known SHA-256 vector: sha256("abc")
  assert.equal(
    sha256HexSync('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
});
