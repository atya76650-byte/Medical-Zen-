import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectPrinterCapabilities,
  getPrinterCompatibilityChecklist,
} from './printerService.ts';

test('detectPrinterCapabilities flags secure-context USB/Bluetooth/Serial accurately', () => {
  const androidChromeCaps = detectPrinterCapabilities({
    isSecureContext: true,
    hasUsb: true,
    hasBluetooth: true,
    hasSerial: false,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/125.0.0.0 Mobile Safari/537.36',
  });
  assert.equal(androidChromeCaps.isSecureContext, true);
  assert.equal(androidChromeCaps.hasWebUsb, true);
  assert.equal(androidChromeCaps.hasWebBluetooth, true);
  assert.equal(androidChromeCaps.isAndroid, true);

  const checklist = getPrinterCompatibilityChecklist(androidChromeCaps);
  assert.equal(checklist.length, 4);
  assert.equal(checklist.find((r) => r.id === 'usb')?.supportedHere, true);
  assert.equal(checklist.find((r) => r.id === 'bluetooth')?.supportedHere, true);

  const insecureCaps = detectPrinterCapabilities({
    isSecureContext: false,
    hasUsb: true,
    hasBluetooth: true,
    hasSerial: true,
    userAgent: 'Mozilla/5.0 Safari',
  });
  const insecureChecklist = getPrinterCompatibilityChecklist(insecureCaps);
  assert.equal(insecureChecklist.find((r) => r.id === 'usb')?.supportedHere, false);
  assert.equal(insecureChecklist.find((r) => r.id === 'bluetooth')?.supportedHere, false);
  assert.equal(insecureChecklist.find((r) => r.id === 'browser')?.supportedHere, true);
});
