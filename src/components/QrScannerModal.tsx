import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  Factory,
  ImageUp,
  MapPin,
  PackageCheck,
  QrCode,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Truck,
  UserCheck,
  X,
} from 'lucide-react';
import { auth, authFetch } from '../lib/firebase.ts';
import type { QrVerificationResponse } from '../types/matrix.ts';

interface QrScannerModalProps {
  open: boolean;
  onClose: () => void;
  onBatchFound: (batchId: number) => void;
  onReportSuspicious?: (prefill: {
    batchId?: number | null;
    batchNumber?: string;
    qrCode?: string;
    medicineName?: string;
    reason?: string;
  }) => void;
  defaultCity?: string;
}

export function QrScannerModal({
  open,
  onClose,
  onBatchFound,
  onReportSuspicious,
  defaultCity,
}: QrScannerModalProps) {
  const [code, setCode] = useState('');
  const [scanCity, setScanCity] = useState(defaultCity || 'Bengaluru');
  const [error, setError] = useState<string | null>(null);
  const [scanningCamera, setScanningCamera] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<QrVerificationResponse | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (defaultCity) setScanCity(defaultCity);
  }, [defaultCity]);

  const stopCamera = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setScanningCamera(false);
  };

  useEffect(() => {
    if (!open) {
      stopCamera();
    } else {
      setError(null);
    }
    return () => stopCamera();
  }, [open]);

  if (!open) return null;

  const verifyCode = async (targetCode: string) => {
    const trimmed = targetCode.trim();
    if (!trimmed) return;
    setLoading(true);
    setError(null);
    try {
      const payload = JSON.stringify({
        code: trimmed,
        city: scanCity.trim() || 'Bengaluru',
        location: `${scanCity.trim() || 'Bengaluru'}, India`,
      });
      const res = auth.currentUser
        ? await authFetch('/api/qr/verify', { method: 'POST', body: payload })
        : await fetch('/api/qr/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: payload,
          });
      const json = (await res.json()) as QrVerificationResponse & { error?: string };
      if (!res.ok) throw new Error(json.error || 'Verification failed');
      stopCamera();
      setCode(trimmed);
      setResult(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify QR code.');
    } finally {
      setLoading(false);
    }
  };

  const startCameraScan = async () => {
    setError(null);
    setResult(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      streamRef.current = stream;
      setScanningCamera(true);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      const hasNativeDetector = 'BarcodeDetector' in window;
      const Detector = hasNativeDetector
        ? (
            window as unknown as {
              BarcodeDetector: new (opts: { formats: string[] }) => {
                detect: (el: HTMLVideoElement) => Promise<Array<{ rawValue: string }>>;
              };
            }
          ).BarcodeDetector
        : null;
      const detector = Detector ? new Detector({ formats: ['qr_code', 'code_128', 'ean_13'] }) : null;

      let frameCounter = 0;
      const tick = async () => {
        if (!streamRef.current || !videoRef.current) return;
        frameCounter += 1;
        try {
          if (detector) {
            const barcodes = await detector.detect(videoRef.current);
            if (barcodes.length > 0 && barcodes[0].rawValue) {
              await verifyCode(barcodes[0].rawValue);
              return;
            }
          } else if (frameCounter % 6 === 0 && videoRef.current.readyState >= 2) {
            const video = videoRef.current;
            const canvas = canvasRef.current;
            if (canvas && video.videoWidth > 0 && video.videoHeight > 0) {
              canvas.width = video.videoWidth;
              canvas.height = video.videoHeight;
              const ctx = canvas.getContext('2d');
              if (ctx) {
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                const decoded = jsQR(imageData.data, imageData.width, imageData.height);
                if (decoded?.data) {
                  await verifyCode(decoded.data);
                  return;
                }
              }
            }
          }
        } catch {
          // Continue scanning frames
        }
        if (streamRef.current) {
          rafRef.current = requestAnimationFrame(tick);
        }
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      setError('Camera permission unavailable in browser. Upload a QR image or enter a code below.');
    }
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const decoded = jsQR(imgData.data, imgData.width, imgData.height);
        if (decoded?.data) {
          void verifyCode(decoded.data);
        } else {
          setError('No readable QR code found in that image. Try a clearer crop or enter the batch code.');
        }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const stageOrder = ['Manufacturer', 'Distributor', 'Pharmacy', 'Patient'];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-[#0b162c] px-6 py-4 text-white">
          <div>
            <div className="text-xs font-medium text-cyan-300">
              MedTraceX Anti-Counterfeit & Duplicate Scan Guard
            </div>
            <h3 className="mt-0.5 flex items-center gap-2 text-lg font-bold">
              <QrCode className="h-5 w-5 text-cyan-400" />
              QR Code Medicine Verification
            </h3>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
            aria-label="Close QR verification modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="overflow-y-auto p-6 space-y-4">
          {/* Camera Preview / Upload Trigger */}
          {scanningCamera ? (
            <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-slate-950">
              <video ref={videoRef} className="h-52 w-full object-cover" muted playsInline />
              <canvas ref={canvasRef} className="hidden" />
              <button
                type="button"
                onClick={stopCamera}
                className="absolute right-2.5 top-2.5 rounded-lg bg-white/95 px-3 py-1.5 text-xs font-bold text-slate-900 shadow-xs"
              >
                Stop Camera
              </button>
              <div className="bg-slate-900/90 px-3 py-1.5 text-[11px] text-cyan-200">
                Point camera at a MedTraceX batch QR label...
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={startCameraScan}
                className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-cyan-400 bg-cyan-50/50 py-4 text-xs font-bold text-cyan-900 hover:bg-cyan-50"
              >
                <Camera className="h-4 w-4 text-cyan-700" />
                Live Camera QR Scanner
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 py-4 text-xs font-bold text-slate-800 hover:border-cyan-400 hover:bg-cyan-50/40"
              >
                <ImageUp className="h-4 w-4 text-cyan-700" />
                Upload QR Image File
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleImageUpload}
                className="hidden"
              />
            </div>
          )}

          {/* Code + Scan Location City Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void verifyCode(code);
            }}
            className="grid grid-cols-1 gap-2 sm:grid-cols-12"
          >
            <div className="relative sm:col-span-7">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="Enter QR Code or Batch ID (e.g. BCN-GLG-2601A)"
                className="w-full rounded-lg border border-slate-300 py-2.5 pl-9 pr-3 font-mono-tabular text-xs"
              />
            </div>
            <div className="sm:col-span-3">
              <input
                type="text"
                value={scanCity}
                onChange={(e) => setScanCity(e.target.value)}
                placeholder="Scan City"
                aria-label="Scan location city"
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-xs"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="sm:col-span-2 rounded-lg bg-[#0b162c] px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {loading ? 'Checking...' : 'Verify'}
            </button>
          </form>

          {/* Quick Demo Scan Buttons */}
          <div>
            <div className="text-[11px] font-medium text-slate-500">
              Quick Verification Samples (Valid, Expired/Flagged, & Fake Test)
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {[
                { label: 'BCN-GLG-2601A (Verified)', value: 'BCN-GLG-2601A' },
                { label: 'SII-RAB-2602D (Cold-Chain Flag)', value: 'SII-RAB-2602D' },
                { label: 'CIP-AZT-2408E (Expired)', value: 'CIP-AZT-2408E' },
                { label: 'FAKE-QR-999 (Unverified)', value: 'FAKE-QR-999' },
              ].map((sample) => (
                <button
                  key={sample.value}
                  type="button"
                  onClick={() => void verifyCode(sample.value)}
                  className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono-tabular text-[11px] text-slate-700 hover:border-cyan-400 hover:bg-cyan-50"
                >
                  {sample.label}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
              {error}
            </div>
          )}

          {/* VERIFICATION VERDICT PANEL */}
          {result && (
            <div className="space-y-4 border-t border-slate-200 pt-4">
              {/* Verdict Banner: VERIFIED (Green) | UNVERIFIED (Red) | SUSPICIOUS (Amber) */}
              <div
                className={`rounded-2xl border-2 p-4 ${
                  result.verdict === 'VERIFIED'
                    ? 'border-emerald-500 bg-emerald-50 text-emerald-950'
                    : result.verdict === 'UNVERIFIED'
                      ? 'border-red-500 bg-red-50 text-red-950'
                      : 'border-amber-500 bg-amber-50 text-amber-950'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    {result.verdict === 'VERIFIED' ? (
                      <ShieldCheck className="h-7 w-7 shrink-0 text-emerald-600" />
                    ) : result.verdict === 'UNVERIFIED' ? (
                      <ShieldX className="h-7 w-7 shrink-0 text-red-600" />
                    ) : (
                      <ShieldAlert className="h-7 w-7 shrink-0 text-amber-600" />
                    )}
                    <div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded-md px-2.5 py-0.5 text-xs font-extrabold uppercase tracking-wide ${
                            result.verdict === 'VERIFIED'
                              ? 'bg-emerald-600 text-white'
                              : result.verdict === 'UNVERIFIED'
                                ? 'bg-red-600 text-white'
                                : 'bg-amber-500 text-slate-950'
                          }`}
                        >
                          {result.verdict}
                        </span>
                        <span className="font-mono-tabular text-[11px] font-semibold opacity-80">
                          {result.scanCount24h} scan(s) · {result.distinctCities24h} city(s) in 24h
                        </span>
                      </div>
                      <p className="mt-1.5 text-xs font-semibold leading-relaxed">{result.reason}</p>
                    </div>
                  </div>
                </div>

                {result.warnings.length > 0 && (
                  <ul className="mt-3 space-y-1 border-t border-black/10 pt-2.5 text-xs">
                    {result.warnings.map((w, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>{w}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Medicine & Batch Summary */}
              {result.match && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div>
                      <div className="text-slate-500">Medicine</div>
                      <div className="mt-0.5 font-bold text-slate-900">
                        {result.match.medicine.brandName} ({result.match.medicine.strength})
                      </div>
                      <div className="text-slate-500">{result.match.medicine.genericName}</div>
                    </div>
                    <div>
                      <div className="text-slate-500">Manufacturer</div>
                      <div className="mt-0.5 font-semibold text-slate-900">
                        {result.match.manufacturer.name}
                      </div>
                      <div className="font-mono-tabular text-[11px] text-slate-500">
                        {result.match.manufacturer.licenseNumber}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Batch ID</div>
                      <div className="mt-0.5 font-mono-tabular font-bold text-slate-900">
                        {result.match.batch.batchNumber}
                      </div>
                      <div className="font-mono-tabular text-[11px] text-slate-500">
                        {result.match.batch.batchQuantity} units
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Expiry Date</div>
                      <div className="mt-0.5 font-mono-tabular font-bold text-slate-900">
                        {result.match.batch.expiryDate}
                      </div>
                      <div className="text-[11px] text-slate-600">
                        {result.expiryInfo?.classification}
                      </div>
                    </div>
                  </div>

                  {/* 4-Stage Complete Medicine Journey */}
                  <div className="mt-4 border-t border-slate-200 pt-3">
                    <div className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-600">
                      Complete Medicine Journey
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {stageOrder.map((stageName) => {
                        const t = result.transfers.find((x) => x.stage === stageName);
                        const StageIcon =
                          stageName === 'Manufacturer'
                            ? Factory
                            : stageName === 'Distributor'
                              ? Truck
                              : stageName === 'Pharmacy'
                                ? PackageCheck
                                : UserCheck;
                        return (
                          <div
                            key={stageName}
                            className={`rounded-lg border p-2.5 ${
                              t ? 'border-cyan-200 bg-white' : 'border-slate-200 bg-slate-100/70 opacity-60'
                            }`}
                          >
                            <div className="flex items-center justify-between">
                              <span className="flex items-center gap-1 font-bold text-slate-800">
                                <StageIcon className="h-3.5 w-3.5 text-cyan-700" />
                                {stageName}
                              </span>
                              {t ? (
                                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                              ) : (
                                <Clock className="h-3 w-3 text-slate-400" />
                              )}
                            </div>
                            {t ? (
                              <div className="mt-1 space-y-0.5 text-[11px] text-slate-600">
                                <div className="truncate font-semibold text-slate-900">{t.toEntity}</div>
                                <div className="flex items-center gap-1 truncate">
                                  <MapPin className="h-3 w-3 shrink-0" />
                                  <span className="truncate">{t.location}</span>
                                </div>
                                <div className="font-mono-tabular text-[10px] text-slate-500">
                                  {t.shipmentDate} · {t.quantity} units
                                </div>
                              </div>
                            ) : (
                              <div className="mt-1 text-[10px] text-slate-500">Pending</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center justify-end gap-2">
                {onReportSuspicious && (
                  <button
                    type="button"
                    onClick={() => {
                      const batch = result.match?.batch;
                      const med = result.match?.medicine;
                      stopCamera();
                      onClose();
                      onReportSuspicious({
                        batchId: batch?.id ?? null,
                        batchNumber: batch?.batchNumber ?? '',
                        qrCode: batch?.qrCode ?? code,
                        medicineName: med ? `${med.brandName} (${med.strength})` : code,
                        reason:
                          result.verdict === 'UNVERIFIED'
                            ? 'Unverified / Counterfeit QR Code'
                            : 'Duplicate or Suspicious QR Scan',
                      });
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-red-50 px-3.5 py-2 text-xs font-bold text-red-800 hover:bg-red-100"
                  >
                    <ShieldAlert className="h-3.5 w-3.5" />
                    Report Suspicious Medicine
                  </button>
                )}

                {result.match?.batch.id && (
                  <button
                    type="button"
                    onClick={() => {
                      const id = result.match!.batch.id;
                      stopCamera();
                      onClose();
                      onBatchFound(id);
                    }}
                    className="rounded-lg bg-[#0b162c] px-4 py-2 text-xs font-bold text-white hover:bg-slate-800"
                  >
                    Inspect Full Telemetry & Graph
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
