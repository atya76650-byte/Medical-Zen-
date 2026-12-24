import React, { useEffect, useRef, useState, useCallback } from 'react';
import type { Html5Qrcode, Html5QrcodeResult } from 'html5-qrcode';
import {
  X,
  Flashlight,
  SwitchCamera,
  Keyboard,
  AlertCircle,
  ScanBarcode,
  Camera,
  Upload,
  Search,
  Loader2,
  Database,
  RefreshCw,
  FileImage,
} from 'lucide-react';
import {
  normaliseUniversalScanInput,
  type ScanCaptureMeta,
} from '../../domain/scanPayloadParser.ts';
import {
  IndexedMedicineHit,
  searchReferenceCatalog250k,
} from '../../services/medicineCatalogService.ts';

interface ScannerModalProps {
  open: boolean;
  onClose: () => void;
  onScan: (payload: string, meta?: ScanCaptureMeta) => void;
  onCaptureStripPhoto?: (imageBase64: string, pendingBarcode?: string) => void;
  onSelectMedicine?: (record: IndexedMedicineHit, pendingBarcode?: string) => void;
  keepOpen?: boolean;
}

async function compressFileToJpegDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        const maxEdge = 1600;
        if (width > maxEdge || height > maxEdge) {
          if (width > height) {
            height = Math.round((height * maxEdge) / width);
            width = maxEdge;
          } else {
            width = Math.round((width * maxEdge) / height);
            height = maxEdge;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas context failed'));
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => reject(new Error('Could not decode image file'));
      img.src = String(e.target?.result || '');
    };
    reader.onerror = () => reject(new Error('Could not read selected file'));
    reader.readAsDataURL(file);
  });
}

function getAllSupportedFormats(
  Formats: typeof import('html5-qrcode').Html5QrcodeSupportedFormats
) {
  return [
    Formats.QR_CODE,
    Formats.DATA_MATRIX,
    Formats.EAN_13,
    Formats.EAN_8,
    Formats.UPC_A,
    Formats.UPC_E,
    Formats.CODE_128,
    Formats.CODE_39,
    Formats.ITF,
    Formats.CODE_93,
    Formats.CODABAR,
    Formats.AZTEC,
    Formats.PDF_417,
    Formats.RSS_14,
    Formats.RSS_EXPANDED,
  ];
}

function stopMediaTracksInsideContainer(containerId: string) {
  if (typeof document === 'undefined') return;
  const root = document.getElementById(containerId);
  if (!root) return;
  const videos = root.querySelectorAll('video');
  videos.forEach((video) => {
    const stream = video.srcObject as MediaStream | null;
    if (stream && typeof stream.getTracks === 'function') {
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignore track cleanup errors
        }
      });
    }
    video.srcObject = null;
  });
}

export const ScannerModal: React.FC<ScannerModalProps> = ({
  open,
  onClose,
  onScan,
  onCaptureStripPhoto,
  onSelectMedicine,
  keepOpen = false,
}) => {
  const [manualCode, setManualCode] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [imageDecodeError, setImageDecodeError] = useState<string | null>(null);
  const [isDecodingImage, setIsDecodingImage] = useState(false);
  const [cameras, setCameras] = useState<Array<{ id: string; label: string }>>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string | null>(null);
  const [isTorchOn, setIsTorchOn] = useState(false);
  const [hasTorch, setHasTorch] = useState(false);
  const [isScanning, setIsScanning] = useState(false);

  // 2.5L+ Reference Medicine Search state
  const [refQuery, setRefQuery] = useState('');
  const [refResults, setRefResults] = useState<IndexedMedicineHit[]>([]);
  const [totalIndexed, setTotalIndexed] = useState<number>(253973);
  const [isSearchingRef, setIsSearchingRef] = useState(false);

  const scannerRef = useRef<Html5Qrcode | null>(null);
  const lastScannedRef = useRef<{ code: string; time: number }>({ code: '', time: 0 });
  const containerId = 'mz-barcode-scanner-viewport';
  const fileDecodeContainerId = 'mz-file-decode-viewport';
  const hardwareInputRef = useRef<HTMLInputElement | null>(null);
  const stripPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const localBarcodeImageInputRef = useRef<HTMLInputElement | null>(null);

  const stopScanner = useCallback(async () => {
    if (scannerRef.current) {
      try {
        if (scannerRef.current.isScanning) {
          await scannerRef.current.stop();
        }
        await scannerRef.current.clear();
      } catch {
        // Ignore stop errors during unmount
      }
      scannerRef.current = null;
    }
    stopMediaTracksInsideContainer(containerId);
    setIsScanning(false);
    setIsTorchOn(false);
    setHasTorch(false);
  }, []);

  const emitDecodedPayload = useCallback(
    (decodedText: string, meta: ScanCaptureMeta) => {
      const clean = normaliseUniversalScanInput(decodedText);
      if (!clean) return;
      const now = Date.now();

      if (clean === lastScannedRef.current.code && now - lastScannedRef.current.time < 2000) {
        return;
      }

      lastScannedRef.current = { code: clean, time: now };
      onScan(clean, meta);

      if (!keepOpen) {
        void stopScanner();
        onClose();
      }
    },
    [onScan, keepOpen, onClose, stopScanner]
  );

  const handleCameraResult = useCallback(
    (decodedText: string, result?: Html5QrcodeResult) => {
      const symbology = result?.result?.format?.formatName || null;
      emitDecodedPayload(decodedText, {
        symbology,
        captureMethod: 'camera',
      });
    },
    [emitDecodedPayload]
  );

  const startScanner = useCallback(
    async (cameraId?: string) => {
      setErrorMessage(null);
      setImageDecodeError(null);
      await stopScanner();

      if (
        !window.isSecureContext &&
        location.protocol !== 'https:' &&
        location.hostname !== 'localhost' &&
        location.hostname !== '127.0.0.1'
      ) {
        setErrorMessage(
          'Live camera requires a secure HTTPS connection. Decode a local code image or type the payload below.'
        );
        return;
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        setErrorMessage(
          'Camera API unavailable in this browser. Use "Decode Code Image", manual entry, or USB/Bluetooth scanner.'
        );
        return;
      }

      try {
        const { Html5Qrcode: Html5QrcodeLib, Html5QrcodeSupportedFormats } = await import(
          'html5-qrcode'
        );
        const html5QrCode = new Html5QrcodeLib(containerId, {
          formatsToSupport: getAllSupportedFormats(Html5QrcodeSupportedFormats),
          verbose: false,
        });
        scannerRef.current = html5QrCode;

        const config = {
          fps: 15,
          qrbox: (viewfinderWidth: number, viewfinderHeight: number) => {
            const minEdge = Math.min(viewfinderWidth, viewfinderHeight);
            const size = Math.max(160, Math.min(260, Math.floor(minEdge * 0.78)));
            return { width: size, height: size };
          },
          aspectRatio: 1.333,
        };

        const cameraConstraint: string | MediaTrackConstraints = cameraId
          ? cameraId
          : { facingMode: { ideal: 'environment' } };

        await html5QrCode.start(
          cameraConstraint,
          config,
          (decodedText, decodedResult) => handleCameraResult(decodedText, decodedResult),
          () => {
            // Per-frame miss is expected
          }
        );

        setIsScanning(true);

        try {
          const devices = await Html5QrcodeLib.getCameras();
          if (devices && devices.length > 0) {
            setCameras(devices);
            if (cameraId) {
              setSelectedCameraId(cameraId);
            } else {
              const rear = devices.find((d) => /back|rear|environment/i.test(d.label));
              setSelectedCameraId(rear ? rear.id : devices[0].id);
            }
          }

          const caps =
            typeof html5QrCode.getRunningTrackCapabilities === 'function'
              ? html5QrCode.getRunningTrackCapabilities()
              : null;
          if (caps && 'torch' in caps && Boolean((caps as Record<string, unknown>).torch)) {
            setHasTorch(true);
          } else {
            const video = document.getElementById(containerId)?.querySelector('video');
            const track = (video?.srcObject as MediaStream | null)?.getVideoTracks?.()?.[0];
            const trackCaps = track?.getCapabilities?.();
            if (trackCaps && 'torch' in trackCaps) {
              setHasTorch(true);
            }
          }
        } catch {
          setHasTorch(false);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('Permission') ||
          msg.includes('denied') ||
          msg.includes('NotAllowedError')
        ) {
          setErrorMessage(
            'Camera access was denied. Grant browser permission and click Retry Camera, or decode an image / type the code below.'
          );
        } else if (msg.includes('NotFound') || msg.includes('DevicesNotFoundError')) {
          setErrorMessage(
            'No camera detected on this device. Use "Decode Code Image", manual entry, or USB/Bluetooth scanner.'
          );
        } else {
          setErrorMessage(
            'Camera could not be started on this device. Try "Retry Camera", "Decode Code Image", or manual entry below.'
          );
        }
        stopMediaTracksInsideContainer(containerId);
        setIsScanning(false);
      }
    },
    [handleCameraResult, stopScanner]
  );

  useEffect(() => {
    if (open) {
      lastScannedRef.current = { code: '', time: 0 };
      void startScanner();
      const focusTimer = setTimeout(() => hardwareInputRef.current?.focus(), 150);
      return () => {
        clearTimeout(focusTimer);
      };
    } else {
      void stopScanner();
    }
  }, [open, startScanner, stopScanner]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden) void stopScanner();
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (open && e.key === 'Escape') {
        void stopScanner();
        onClose();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('keydown', handleEsc);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('keydown', handleEsc);
      void stopScanner();
    };
  }, [open, stopScanner, onClose]);

  useEffect(() => {
    if (!open || !onSelectMedicine) return;
    const clean = refQuery.trim();
    if (clean.length < 2) {
      setRefResults([]);
      setIsSearchingRef(false);
      return;
    }

    let cancelled = false;
    setIsSearchingRef(true);
    const timer = setTimeout(async () => {
      try {
        const res = await searchReferenceCatalog250k(clean, 15);
        if (!cancelled) {
          setRefResults(res.results || []);
          if (res.totalIndexed > 0) setTotalIndexed(res.totalIndexed);
        }
      } catch {
        if (!cancelled) setRefResults([]);
      } finally {
        if (!cancelled) setIsSearchingRef(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, refQuery, onSelectMedicine]);

  const toggleTorch = async () => {
    if (!scannerRef.current) return;
    try {
      await scannerRef.current.applyVideoConstraints({
        advanced: [{ torch: !isTorchOn } as MediaTrackConstraintSet],
      });
      setIsTorchOn(!isTorchOn);
    } catch {
      setHasTorch(false);
    }
  };

  const switchCamera = () => {
    if (cameras.length <= 1) return;
    const currentIdx = cameras.findIndex((c) => c.id === selectedCameraId);
    const nextIdx = (currentIdx + 1) % cameras.length;
    void startScanner(cameras[nextIdx].id);
  };

  const handleLocalBarcodeImageSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImageDecodeError(null);
    setIsDecodingImage(true);
    try {
      const { Html5Qrcode: Html5QrcodeLib, Html5QrcodeSupportedFormats } = await import(
        'html5-qrcode'
      );
      const fileDecoder = new Html5QrcodeLib(fileDecodeContainerId, {
        formatsToSupport: getAllSupportedFormats(Html5QrcodeSupportedFormats),
        verbose: false,
      });
      try {
        const decodedResult = await fileDecoder.scanFileV2(file, false);
        const symbology = decodedResult?.result?.format?.formatName || null;
        emitDecodedPayload(decodedResult.decodedText, {
          symbology,
          captureMethod: 'image_upload',
        });
      } finally {
        try {
          await fileDecoder.clear();
        } catch {
          // Ignore clear errors
        }
      }
    } catch {
      setImageDecodeError(
        'Could not detect a 1D barcode, QR code, or GS1 DataMatrix in that image. Ensure sharp focus or use Strip Photo OCR for label text.'
      );
    } finally {
      setIsDecodingImage(false);
    }
  };

  const handleCaptureFrameOrFile = async () => {
    if (!onCaptureStripPhoto) return;

    const viewport = document.getElementById(containerId);
    const video = viewport?.querySelector('video') as HTMLVideoElement | null;

    if (video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      const maxEdge = 1600;
      let width = video.videoWidth;
      let height = video.videoHeight;
      if (width > maxEdge || height > maxEdge) {
        if (width > height) {
          height = Math.round((height * maxEdge) / width);
          width = maxEdge;
        } else {
          width = Math.round((width * maxEdge) / height);
          height = maxEdge;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(video, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        await stopScanner();
        onCaptureStripPhoto(dataUrl, manualCode.trim() || undefined);
        return;
      }
    }

    stripPhotoInputRef.current?.click();
  };

  const handleStripFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onCaptureStripPhoto) return;
    try {
      const dataUrl = await compressFileToJpegDataUrl(file);
      await stopScanner();
      onCaptureStripPhoto(dataUrl, manualCode.trim() || undefined);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to read selected photo');
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim()) return;
    const raw = manualCode;
    setManualCode('');
    emitDecodedPayload(raw, {
      symbology: null,
      captureMethod: 'manual',
    });
  };

  const handleHardwareInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      const val = (e.target as HTMLInputElement).value;
      if (val.trim()) {
        (e.target as HTMLInputElement).value = '';
        emitDecodedPayload(val, {
          symbology: null,
          captureMethod: 'wedge',
        });
      }
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-3 sm:p-6 overflow-y-auto">
      <div id={fileDecodeContainerId} className="hidden" aria-hidden="true" />

      <input
        ref={hardwareInputRef}
        type="text"
        className="opacity-0 absolute -top-9999px left-0 h-0 w-0 pointer-events-none"
        onKeyDown={handleHardwareInputKeyDown}
        aria-hidden="true"
        tabIndex={-1}
      />

      <input
        ref={localBarcodeImageInputRef}
        type="file"
        accept="image/*"
        onChange={handleLocalBarcodeImageSelected}
        className="hidden"
      />

      <input
        ref={stripPhotoInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleStripFileSelected}
        className="hidden"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="Scan Medicine Code"
        className="relative w-full max-w-md bg-white rounded-2xl shadow-2xl overflow-hidden border border-slate-200 my-auto max-h-[92vh] flex flex-col"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between px-4 py-3 bg-slate-900 text-white shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <ScanBarcode className="w-5 h-5 text-teal-400 shrink-0" />
            <div className="min-w-0">
              <span className="font-semibold text-sm block leading-tight">
                Universal Medicine Scanner
              </span>
              <span className="text-[11px] text-slate-300 block truncate">
                1D Barcodes · QR Codes · GS1 DataMatrix · Digital Link
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              void stopScanner();
              onClose();
            }}
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition min-h-[44px] min-w-[44px] flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-400"
            aria-label="Close Scanner"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="overflow-y-auto flex-1">
          {/* Camera Viewport Area */}
          <div className="relative bg-slate-950 min-h-[200px] flex items-center justify-center">
            <div id={containerId} className="w-full overflow-hidden" />

            {errorMessage && (
              <div className="absolute inset-0 bg-slate-900/95 p-5 flex flex-col items-center justify-center text-center text-white z-10 gap-3">
                <AlertCircle className="w-8 h-8 text-amber-400" />
                <p className="text-xs font-medium text-slate-200 max-w-xs leading-relaxed">
                  {errorMessage}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void startScanner(selectedCameraId || undefined)}
                    className="px-3.5 py-2 bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 min-h-[40px] whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry Camera</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => localBarcodeImageInputRef.current?.click()}
                    disabled={isDecodingImage}
                    className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-semibold rounded-xl border border-slate-600 flex items-center gap-1.5 min-h-[40px] whitespace-nowrap"
                  >
                    <FileImage className="w-3.5 h-3.5" />
                    <span>Decode Code Image</span>
                  </button>
                </div>
              </div>
            )}

            {isScanning && (
              <div className="absolute top-3 right-3 flex items-center gap-2 z-10">
                {hasTorch && (
                  <button
                    type="button"
                    onClick={toggleTorch}
                    className={`p-2 rounded-full backdrop-blur-md min-h-[44px] min-w-[44px] flex items-center justify-center transition ${
                      isTorchOn
                        ? 'bg-amber-400 text-slate-900'
                        : 'bg-black/60 text-white hover:bg-black/75'
                    }`}
                    aria-label="Toggle Torch Flashlight"
                  >
                    <Flashlight className="w-5 h-5" />
                  </button>
                )}
                {cameras.length > 1 && (
                  <button
                    type="button"
                    onClick={switchCamera}
                    className="p-2 rounded-full bg-black/60 text-white hover:bg-black/75 backdrop-blur-md min-h-[44px] min-w-[44px] flex items-center justify-center transition"
                    aria-label="Switch Camera"
                  >
                    <SwitchCamera className="w-5 h-5" />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Local On-Device Image Barcode/QR/DataMatrix Decode Bar */}
          <div className="px-4 py-3 bg-slate-100 border-t border-slate-200 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900">
                Decode barcode / QR / DataMatrix from image
              </p>
              <p className="text-[11px] text-slate-600">
                Processed locally in your browser · No image uploaded
              </p>
            </div>
            <button
              type="button"
              onClick={() => localBarcodeImageInputRef.current?.click()}
              disabled={isDecodingImage}
              className="px-3 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-semibold rounded-xl flex items-center gap-1.5 min-h-[44px] shrink-0 whitespace-nowrap"
            >
              {isDecodingImage ? (
                <Loader2 className="w-4 h-4 animate-spin text-teal-700" />
              ) : (
                <FileImage className="w-4 h-4 text-teal-700" />
              )}
              <span>{isDecodingImage ? 'Decoding...' : 'Choose Image'}</span>
            </button>
          </div>

          {imageDecodeError && (
            <div className="px-4 py-2.5 bg-red-50 border-t border-red-200 text-xs text-red-800 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{imageDecodeError}</span>
            </div>
          )}

          {/* Optional Strip Label Photo OCR Fallback */}
          {onCaptureStripPhoto && (
            <div className="px-4 py-3 bg-teal-950 text-white border-t border-teal-900 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-teal-100">
                  Damaged pack or no printed code?
                </p>
                <p className="text-[11px] text-teal-300">
                  Captures pack photo for OCR label extraction
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleCaptureFrameOrFile}
                  className="px-3.5 py-2 bg-teal-500 hover:bg-teal-400 text-slate-950 text-xs font-bold rounded-xl flex items-center gap-1.5 min-h-[44px] whitespace-nowrap transition"
                >
                  <Camera className="w-4 h-4" />
                  <span>Capture Strip Photo</span>
                </button>
                <button
                  type="button"
                  onClick={() => stripPhotoInputRef.current?.click()}
                  className="p-2 bg-teal-900 hover:bg-teal-800 text-teal-100 rounded-xl min-h-[44px] min-w-[44px] flex items-center justify-center transition"
                  title="Upload strip photo for OCR"
                  aria-label="Upload strip image for OCR"
                >
                  <Upload className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Manual Barcode / QR / GS1 Input Section */}
          <div className="p-4 bg-slate-50 border-t border-slate-200 space-y-3">
            <form onSubmit={handleManualSubmit} className="space-y-2">
              <label
                htmlFor="manual-barcode-input"
                className="block text-xs font-semibold text-slate-800"
              >
                Manual Payload Entry (1D Barcode, QR Text/URL, GS1 DataMatrix or Digital Link):
              </label>
              <div className="flex gap-2">
                <input
                  id="manual-barcode-input"
                  type="text"
                  enterKeyHint="search"
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value)}
                  placeholder="e.g. 8901030386763, https://id.gs1.org/01/..., or (01)..."
                  className="flex-1 px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 focus:border-teal-600 min-h-[44px]"
                />
                <button
                  type="submit"
                  disabled={!manualCode.trim()}
                  className="px-4 py-2 bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white text-xs font-semibold rounded-xl transition min-h-[44px] shrink-0 whitespace-nowrap"
                >
                  Lookup
                </button>
              </div>
            </form>

            <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
              <Keyboard className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>USB &amp; Bluetooth barcode, QR &amp; DataMatrix scanners supported automatically.</span>
            </p>

            {onSelectMedicine && (
              <div className="pt-2.5 border-t border-slate-200 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="ref-250k-search"
                    className="text-xs font-semibold text-slate-800 flex items-center gap-1.5"
                  >
                    <Database className="w-3.5 h-3.5 text-teal-700" />
                    <span>Or Search {totalIndexed.toLocaleString()}+ Indian Medicines</span>
                  </label>
                </div>
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="ref-250k-search"
                    type="text"
                    value={refQuery}
                    onChange={(e) => setRefQuery(e.target.value)}
                    placeholder="Type brand or salt (e.g. Dolo, Telma, Azithral)..."
                    className="w-full pl-9 pr-8 py-2 text-xs bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 focus:border-teal-600 min-h-[40px]"
                  />
                  {isSearchingRef && (
                    <Loader2 className="w-3.5 h-3.5 text-teal-600 animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
                  )}
                </div>

                {refResults.length > 0 && (
                  <div className="max-h-44 overflow-y-auto bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 shadow-xs">
                    {refResults.map((hit) => (
                      <button
                        key={hit.id}
                        type="button"
                        onClick={async () => {
                          await stopScanner();
                          setRefQuery('');
                          setRefResults([]);
                          onSelectMedicine(hit, manualCode.trim() || undefined);
                          if (!keepOpen) onClose();
                        }}
                        className="w-full text-left px-3 py-2 hover:bg-teal-50/70 transition flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-slate-900 text-xs truncate">
                              {hit.brandName}
                            </span>
                            {hit.isDiscontinued && (
                              <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-red-100 text-red-700">
                                Discontinued
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-600 truncate">
                            {hit.genericSalt || hit.category}
                          </div>
                          <div className="text-[10px] text-slate-400 truncate">
                            {hit.manufacturer} {hit.packSize ? `· ${hit.packSize}` : ''}
                          </div>
                        </div>
                        {hit.mrp > 0 && (
                          <span className="text-xs font-bold text-teal-800 tabular-nums shrink-0">
                            ₹{hit.mrp.toFixed(2)}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
