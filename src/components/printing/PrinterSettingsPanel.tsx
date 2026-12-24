import React, { useMemo, useState } from 'react';
import {
  Bluetooth,
  CheckCircle2,
  Printer,
  Usb,
  Wifi,
  AlertTriangle,
  Info,
  Play,
} from 'lucide-react';
import { useI18n } from '../../i18n/index.tsx';
import {
  CounterPrinterConfig,
  detectPrinterCapabilities,
  dispatchPrintDocument,
  getPrinterCompatibilityChecklist,
  loadPrinterConfig,
  pairBluetoothPrinter,
  pairUsbPrinter,
  PrinterConnectionMode,
  savePrinterConfig,
} from '../../lib/printerService.ts';
import { buildTestPrintDocument } from '../../lib/printDocuments.ts';
import type { Pharmacy } from '../../types/pharmacy.ts';

interface PrinterSettingsPanelProps {
  pharmacy: Pharmacy | null;
  onSaved?: (config: CounterPrinterConfig) => void;
  onOpenTestPreview?: () => void;
  compact?: boolean;
}

export const PrinterSettingsPanel: React.FC<PrinterSettingsPanelProps> = ({
  pharmacy,
  onSaved,
  onOpenTestPreview,
  compact = false,
}) => {
  const { t } = useI18n();
  const [config, setConfig] = useState<CounterPrinterConfig>(() => loadPrinterConfig());
  const [busyAction, setBusyAction] = useState<'pair' | 'test' | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const capabilities = useMemo(() => detectPrinterCapabilities(), []);
  const checklist = useMemo(
    () => getPrinterCompatibilityChecklist(capabilities),
    [capabilities]
  );

  const updateField = <K extends keyof CounterPrinterConfig>(
    key: K,
    value: CounterPrinterConfig[K]
  ) => {
    setConfig((prev) => {
      const next = { ...prev, [key]: value };
      savePrinterConfig(next);
      onSaved?.(next);
      return next;
    });
  };

  const handleSave = () => {
    savePrinterConfig(config);
    onSaved?.(config);
    setErrorMessage(null);
    setStatusMessage(t('print.prefsSaved'));
  };

  const handlePairDevice = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyAction('pair');
    try {
      if (config.connectionMode === 'usb') {
        const res = await pairUsbPrinter();
        const next: CounterPrinterConfig = {
          ...config,
          pairedDeviceName: res.deviceName,
          pairedVendorId: res.vendorId,
          pairedProductId: res.productId,
        };
        setConfig(next);
        savePrinterConfig(next);
        onSaved?.(next);
        setStatusMessage(t('print.pairedDevice', { name: res.deviceName }));
      } else if (config.connectionMode === 'bluetooth') {
        const res = await pairBluetoothPrinter();
        const next: CounterPrinterConfig = {
          ...config,
          pairedDeviceName: res.deviceName,
        };
        setConfig(next);
        savePrinterConfig(next);
        onSaved?.(next);
        setStatusMessage(t('print.pairedDevice', { name: res.deviceName }));
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Could not pair printer device.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTestPrint = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyAction('test');
    try {
      const slip = buildTestPrintDocument(pharmacy);
      const res = await dispatchPrintDocument(slip, config);
      setStatusMessage(
        res.byteCount
          ? `Sent ${res.byteCount} ESC/POS test bytes via ${res.transport.toUpperCase()}.`
          : 'Opened system test print dialog.'
      );
    } catch (err: any) {
      setErrorMessage(err?.message || 'Test print failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const modes: Array<{
    id: PrinterConnectionMode;
    label: string;
    icon: React.ReactNode;
  }> = [
    { id: 'browser', label: t('print.connBrowser'), icon: <Printer className="w-4 h-4" /> },
    { id: 'usb', label: t('print.connUsb'), icon: <Usb className="w-4 h-4" /> },
    { id: 'bluetooth', label: t('print.connBluetooth'), icon: <Bluetooth className="w-4 h-4" /> },
    { id: 'wifi', label: t('print.connWifi'), icon: <Wifi className="w-4 h-4" /> },
  ];

  return (
    <div className="space-y-4 text-xs">
      {statusMessage && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-900 flex items-center gap-2 font-medium">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}
      {errorMessage && (
        <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-900 flex items-start gap-2 font-medium">
          <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Connection Mode Selector */}
      <div className="space-y-2">
        <span className="block font-semibold text-slate-700">{t('print.connectionType')}</span>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {modes.map((m) => {
            const active = config.connectionMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => updateField('connectionMode', m.id)}
                className={`p-3 rounded-xl border text-left flex items-center gap-2.5 min-h-[44px] transition ${
                  active
                    ? 'bg-teal-50 border-teal-600 text-teal-950 font-semibold'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span className={active ? 'text-teal-700' : 'text-slate-400'}>{m.icon}</span>
                <span className="truncate">{m.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Hardware pairing / Relay URL */}
      {(config.connectionMode === 'usb' || config.connectionMode === 'bluetooth') && (
        <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="font-semibold text-slate-900">
              {config.pairedDeviceName
                ? t('print.pairedDevice', { name: config.pairedDeviceName })
                : t('print.noDevicePaired')}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {config.connectionMode === 'usb'
                ? 'Requires HTTPS + Chrome/Android USB OTG permission.'
                : 'Requires HTTPS + BLE GATT printer service.'}
            </div>
          </div>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handlePairDevice()}
            className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white font-semibold rounded-xl min-h-[44px] shrink-0"
          >
            {busyAction === 'pair' ? t('common.loading') : t('print.pairDeviceBtn')}
          </button>
        </div>
      )}

      {config.connectionMode === 'wifi' && (
        <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
          <label htmlFor="printer-wifi-relay-url" className="block font-semibold text-slate-800">
            {t('print.relayUrlLabel')}
          </label>
          <input
            id="printer-wifi-relay-url"
            type="url"
            inputMode="url"
            value={config.wifiRelayUrl}
            onChange={(e) => setConfig((prev) => ({ ...prev, wifiRelayUrl: e.target.value }))}
            placeholder="http://127.0.0.1:9191/print"
            className="w-full p-2.5 bg-white border border-slate-300 rounded-xl font-mono text-xs min-h-[44px]"
          />
          <p className="text-[11px] text-slate-500">{t('print.relayHelp')}</p>
        </div>
      )}

      {/* Format, Columns, Auto-Cut */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label htmlFor="printer-default-format" className="block font-semibold text-slate-700 mb-1">
            {t('print.defaultFormatLabel')}
          </label>
          <select
            id="printer-default-format"
            value={config.defaultFormat}
            onChange={(e) =>
              updateField('defaultFormat', e.target.value === 'a4' ? 'a4' : 'thermal80')
            }
            className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px] font-medium"
          >
            <option value="thermal80">{t('print.formatThermal80')}</option>
            <option value="a4">{t('print.formatA4')}</option>
          </select>
        </div>

        <div>
          <label htmlFor="printer-columns" className="block font-semibold text-slate-700 mb-1">
            {t('print.columnsLabel')}
          </label>
          <select
            id="printer-columns"
            value={config.paperColumns}
            onChange={(e) => updateField('paperColumns', Number(e.target.value) === 42 ? 42 : 48)}
            className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px] font-mono"
          >
            <option value={48}>48 chars (Standard 80mm)</option>
            <option value={42}>42 chars (Compact 80mm)</option>
          </select>
        </div>

        <div className="flex items-end">
          <label className="flex items-center gap-2.5 p-2.5 bg-slate-50 border border-slate-200 rounded-xl w-full min-h-[44px] cursor-pointer">
            <input
              type="checkbox"
              checked={config.autoCut}
              onChange={(e) => updateField('autoCut', e.target.checked)}
              className="w-4 h-4 rounded text-teal-700"
            />
            <span className="font-medium text-slate-800">{t('print.autoCutLabel')}</span>
          </label>
        </div>
      </div>

      {/* Actions Row */}
      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={handleSave}
          className="px-4 py-2.5 bg-teal-700 hover:bg-teal-800 text-white font-semibold rounded-xl min-h-[44px]"
        >
          {t('print.savePrinterPrefs')}
        </button>

        <button
          type="button"
          disabled={busyAction !== null}
          onClick={() => void handleTestPrint()}
          className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white font-semibold rounded-xl flex items-center gap-1.5 min-h-[44px]"
        >
          <Play className="w-3.5 h-3.5" />
          <span>{t('print.testEscPosBtn')}</span>
        </button>

        {onOpenTestPreview && (
          <button
            type="button"
            onClick={onOpenTestPreview}
            className="px-4 py-2.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 font-semibold rounded-xl min-h-[44px]"
          >
            {t('common.printPreview')}
          </button>
        )}
      </div>

      {/* Honest Compatibility & Testing Checklist */}
      {!compact && (
        <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
          <div className="flex items-start gap-2">
            <Info className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
            <div>
              <h3 className="font-bold text-slate-900 text-xs">{t('print.checklistTitle')}</h3>
              <p className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                {t('print.checklistDisclaimer')}
              </p>
            </div>
          </div>

          <div className="divide-y divide-slate-200 bg-white border border-slate-200 rounded-xl">
            {checklist.map((row) => (
              <div key={row.id} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="font-semibold text-slate-900">{row.transportLabel}</div>
                  <div className="text-[11px] text-slate-500">{row.requirements}</div>
                  <div className="text-[11px] text-slate-500">{row.notes}</div>
                </div>
                <span
                  className={`text-[11px] font-semibold shrink-0 ${
                    row.supportedHere ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {row.statusLabel}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
