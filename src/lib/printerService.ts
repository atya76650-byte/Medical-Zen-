import { buildEscPosReceiptBytes } from './escpos.ts';
import type { PrintableDocument } from './printDocuments.ts';

export type PrinterConnectionMode = 'browser' | 'usb' | 'bluetooth' | 'wifi';

export interface CounterPrinterConfig {
  connectionMode: PrinterConnectionMode;
  defaultFormat: 'a4' | 'thermal80';
  paperColumns: 42 | 48;
  autoCut: boolean;
  wifiRelayUrl: string;
  pairedDeviceName: string | null;
  pairedVendorId?: number | null;
  pairedProductId?: number | null;
}

export const PRINTER_CONFIG_STORAGE_KEY = 'mz_counter_printer_config';

export const DEFAULT_PRINTER_CONFIG: CounterPrinterConfig = {
  connectionMode: 'browser',
  defaultFormat: 'thermal80',
  paperColumns: 48,
  autoCut: true,
  wifiRelayUrl: 'http://127.0.0.1:9191/print',
  pairedDeviceName: null,
  pairedVendorId: null,
  pairedProductId: null,
};

export function loadPrinterConfig(): CounterPrinterConfig {
  try {
    const raw = window.localStorage.getItem(PRINTER_CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_PRINTER_CONFIG;
    const parsed = JSON.parse(raw);
    return {
      connectionMode:
        parsed?.connectionMode === 'usb' ||
        parsed?.connectionMode === 'bluetooth' ||
        parsed?.connectionMode === 'wifi'
          ? parsed.connectionMode
          : 'browser',
      defaultFormat: parsed?.defaultFormat === 'a4' ? 'a4' : 'thermal80',
      paperColumns: parsed?.paperColumns === 42 ? 42 : 48,
      autoCut: parsed?.autoCut !== false,
      wifiRelayUrl:
        typeof parsed?.wifiRelayUrl === 'string' && parsed.wifiRelayUrl.trim()
          ? parsed.wifiRelayUrl.trim()
          : DEFAULT_PRINTER_CONFIG.wifiRelayUrl,
      pairedDeviceName:
        typeof parsed?.pairedDeviceName === 'string' ? parsed.pairedDeviceName : null,
      pairedVendorId:
        typeof parsed?.pairedVendorId === 'number' ? parsed.pairedVendorId : null,
      pairedProductId:
        typeof parsed?.pairedProductId === 'number' ? parsed.pairedProductId : null,
    };
  } catch {
    return DEFAULT_PRINTER_CONFIG;
  }
}

export function savePrinterConfig(config: CounterPrinterConfig): void {
  try {
    window.localStorage.setItem(PRINTER_CONFIG_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage errors
  }
}

export interface PrinterCapabilities {
  isSecureContext: boolean;
  hasWebUsb: boolean;
  hasWebBluetooth: boolean;
  hasWebSerial: boolean;
  isAndroid: boolean;
}

export function detectPrinterCapabilities(
  env?: Partial<{
    isSecureContext: boolean;
    hasUsb: boolean;
    hasBluetooth: boolean;
    hasSerial: boolean;
    userAgent: string;
  }>
): PrinterCapabilities {
  const nav = typeof navigator !== 'undefined' ? (navigator as any) : {};
  const win = typeof window !== 'undefined' ? window : ({} as any);
  const ua = env?.userAgent ?? (typeof nav.userAgent === 'string' ? nav.userAgent : '');
  const secure =
    env?.isSecureContext ??
    Boolean(win.isSecureContext || (typeof location !== 'undefined' && location.hostname === 'localhost'));

  return {
    isSecureContext: secure,
    hasWebUsb: env?.hasUsb ?? Boolean(nav.usb),
    hasWebBluetooth: env?.hasBluetooth ?? Boolean(nav.bluetooth),
    hasWebSerial: env?.hasSerial ?? Boolean(nav.serial),
    isAndroid: /android/i.test(ua),
  };
}

export interface PrinterChecklistRow {
  id: 'browser' | 'usb' | 'bluetooth' | 'wifi';
  transportLabel: string;
  supportedHere: boolean;
  statusLabel: string;
  requirements: string;
  notes: string;
}

export function getPrinterCompatibilityChecklist(
  caps: PrinterCapabilities
): PrinterChecklistRow[] {
  return [
    {
      id: 'browser',
      transportLabel: 'Browser / OS Print Dialog (A4 & 80mm)',
      supportedHere: true,
      statusLabel: 'Supported on all devices',
      requirements: 'Any OS-installed thermal, laser, or Android print service.',
      notes: 'Reliable fallback when direct ESC/POS browser APIs are unavailable.',
    },
    {
      id: 'usb',
      transportLabel: 'USB ESC/POS Thermal (WebUSB / Web Serial)',
      supportedHere: caps.isSecureContext && (caps.hasWebUsb || caps.hasWebSerial),
      statusLabel:
        caps.isSecureContext && (caps.hasWebUsb || caps.hasWebSerial)
          ? 'Browser API detected'
          : 'Unavailable in this browser/context',
      requirements: 'HTTPS + Chromium Desktop or Android Chrome with USB OTG adapter.',
      notes: 'Windows may require WinUSB driver or OS print queue if vendor driver locks USB.',
    },
    {
      id: 'bluetooth',
      transportLabel: 'Bluetooth Thermal (Web Bluetooth BLE)',
      supportedHere: caps.isSecureContext && caps.hasWebBluetooth,
      statusLabel:
        caps.isSecureContext && caps.hasWebBluetooth
          ? 'BLE GATT API detected'
          : 'Unavailable in this browser/context',
      requirements: 'HTTPS + Chrome on Android/Desktop; BLE GATT thermal service.',
      notes: 'Classic Bluetooth SPP-only printers require Android print service or local relay.',
    },
    {
      id: 'wifi',
      transportLabel: 'Wi-Fi / LAN Thermal (9100 Relay Bridge)',
      supportedHere: true,
      statusLabel: 'Requires local print bridge or OS queue',
      requirements: 'Local HTTP/WebSocket bridge forwarding ESC/POS bytes to printer IP:9100.',
      notes: 'Browsers block raw TCP port 9100 sockets for security; use relay URL or Browser Print.',
    },
  ];
}

// Keep ephemeral hardware handles in memory for fast counter prints without re-prompting
let activeUsbDevice: any = null;
let activeBleCharacteristic: any = null;
let activeSerialPort: any = null;

const COMMON_THERMAL_BLE_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
];

export async function pairUsbPrinter(): Promise<{
  deviceName: string;
  vendorId: number | null;
  productId: number | null;
}> {
  const nav = navigator as any;
  if (nav.usb) {
    const device = await nav.usb.requestDevice({ filters: [{ classCode: 7 }] }).catch(async () =>
      nav.usb.requestDevice({ filters: [] })
    );
    await device.open();
    if (device.configuration === null && device.configurations?.length > 0) {
      await device.selectConfiguration(device.configurations[0].configurationValue);
    }
    const iface =
      device.configuration?.interfaces?.find((i: any) =>
        i.alternates?.some((a: any) => a.interfaceClass === 7)
      ) || device.configuration?.interfaces?.[0];
    if (!iface) {
      throw new Error('No writable USB printer interface found on selected device.');
    }
    await device.claimInterface(iface.interfaceNumber);
    activeUsbDevice = { device, iface };
    return {
      deviceName: device.productName || `USB Printer (${device.vendorId})`,
      vendorId: device.vendorId ?? null,
      productId: device.productId ?? null,
    };
  }

  if (nav.serial) {
    const port = await nav.serial.requestPort();
    await port.open({ baudRate: 9600 });
    activeSerialPort = port;
    const info = port.getInfo?.() || {};
    return {
      deviceName: `USB Serial Printer (${info.usbVendorId || 'COM'})`,
      vendorId: info.usbVendorId ?? null,
      productId: info.usbProductId ?? null,
    };
  }

  throw new Error(
    'WebUSB and Web Serial are not supported in this browser. Use Browser Print or Chrome on Desktop/Android.'
  );
}

export async function pairBluetoothPrinter(): Promise<{ deviceName: string }> {
  const nav = navigator as any;
  if (!nav.bluetooth) {
    throw new Error(
      'Web Bluetooth is not supported in this browser. Use Chrome on Android/Desktop or Android Print Service.'
    );
  }
  const device = await nav.bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices: COMMON_THERMAL_BLE_SERVICES,
  });
  const server = await device.gatt.connect();
  let writableChar: any = null;
  for (const serviceUuid of COMMON_THERMAL_BLE_SERVICES) {
    try {
      const service = await server.getPrimaryService(serviceUuid);
      const chars = await service.getCharacteristics();
      const found = chars.find(
        (c: any) => c.properties?.writeWithoutResponse || c.properties?.write
      );
      if (found) {
        writableChar = found;
        break;
      }
    } catch {
      // Service not present on this device
    }
  }
  if (!writableChar) {
    throw new Error(
      'Connected to Bluetooth device, but no compatible BLE GATT thermal print characteristic was exposed (classic SPP printers require OS Print Service or a relay).'
    );
  }
  activeBleCharacteristic = writableChar;
  return {
    deviceName: device.name || 'Bluetooth Thermal Printer',
  };
}

async function writeBytesUsb(bytes: Uint8Array): Promise<void> {
  if (activeUsbDevice?.device && activeUsbDevice?.iface) {
    const alt = activeUsbDevice.iface.alternates?.[0];
    const outEp = alt?.endpoints?.find((ep: any) => ep.direction === 'out');
    if (!outEp) {
      throw new Error('USB printer OUT endpoint not found.');
    }
    await activeUsbDevice.device.transferOut(outEp.endpointNumber, bytes);
    return;
  }
  if (activeSerialPort?.writable) {
    const writer = activeSerialPort.writable.getWriter();
    try {
      await writer.write(bytes);
    } finally {
      writer.releaseLock();
    }
    return;
  }
  throw new Error('No paired USB printer session active. Pair your USB printer first.');
}

async function writeBytesBluetooth(bytes: Uint8Array): Promise<void> {
  if (!activeBleCharacteristic) {
    throw new Error('No active Bluetooth thermal printer session. Pair your Bluetooth printer first.');
  }
  const chunkSize = 80;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.slice(i, i + chunkSize);
    if (activeBleCharacteristic.properties?.writeWithoutResponse) {
      await activeBleCharacteristic.writeValueWithoutResponse(chunk);
    } else {
      await activeBleCharacteristic.writeValue(chunk);
    }
  }
}

async function writeBytesWifiRelay(bytes: Uint8Array, relayUrl: string): Promise<void> {
  const cleanUrl = relayUrl.trim();
  if (!cleanUrl) {
    throw new Error('Configure a Wi-Fi / LAN ESC/POS print relay URL first.');
  }
  let base64 = '';
  for (let i = 0; i < bytes.length; i++) {
    base64 += String.fromCharCode(bytes[i]);
  }
  const payloadBase64 = btoa(base64);
  const res = await fetch(cleanUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ encoding: 'escpos-base64', data: payloadBase64 }),
  });
  if (!res.ok) {
    throw new Error(`Print relay responded with HTTP ${res.status}. Verify the local LAN bridge.`);
  }
}

export async function dispatchPrintDocument(
  doc: PrintableDocument,
  config: CounterPrinterConfig
): Promise<{ transport: PrinterConnectionMode; byteCount?: number }> {
  if (config.connectionMode === 'browser') {
    window.print();
    return { transport: 'browser' };
  }

  const bytes = buildEscPosReceiptBytes(doc, {
    columns: config.paperColumns,
    autoCut: config.autoCut,
  });

  if (config.connectionMode === 'usb') {
    await writeBytesUsb(bytes);
    return { transport: 'usb', byteCount: bytes.length };
  }

  if (config.connectionMode === 'bluetooth') {
    await writeBytesBluetooth(bytes);
    return { transport: 'bluetooth', byteCount: bytes.length };
  }

  await writeBytesWifiRelay(bytes, config.wifiRelayUrl);
  return { transport: 'wifi', byteCount: bytes.length };
}
