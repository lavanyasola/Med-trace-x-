import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Factory,
  MapPin,
  PackageCheck,
  ShieldAlert,
  Thermometer,
  Truck,
  UserCheck,
  X,
} from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { authFetch } from '../lib/firebase.ts';
import type { AppUser } from '../types/matrix.ts';

interface TraceabilityModalProps {
  batchId: number | null;
  user: AppUser | null;
  onClose: () => void;
  onMutated?: () => void;
  onRequireSignIn?: () => void;
}

interface TraceabilityPayload {
  batch: {
    id: number;
    batchNumber: string;
    qrCode: string;
    batchQuantity?: number;
    manufacturingDate: string;
    expiryDate: string;
    purchaseDate: string;
    supplierName: string;
    storageMinC: number;
    storageMaxC: number;
    currentTempC: number | null;
    minRecordedTempC: number | null;
    maxRecordedTempC: number | null;
    tempStatus: string;
    humidityMinPct?: number;
    humidityMaxPct?: number;
    currentHumidityPct?: number | null;
    lastTempUpdatedAt: string | null;
    qualityCleared: boolean;
    isRecalled: boolean;
    verificationStatus: string;
    isSampleData: boolean;
  };
  medicine: {
    brandName: string;
    genericName: string;
    composition: string;
    dosageForm: string;
    strength: string;
    storageCategory: string;
  };
  manufacturer: {
    name: string;
    licenseNumber: string;
    city: string;
    gmpCertified: boolean;
  };
  distributor: {
    name: string;
    licenseNumber: string;
    city: string;
    state: string;
  };
  expiryInfo: {
    daysRemaining: number;
    classification: string;
    isExpired: boolean;
  };
  transfers: Array<{
    id: number;
    stage: string;
    fromEntity: string;
    toEntity: string;
    location: string;
    quantity?: number;
    responsibleUser: string;
    responsibleRole: string;
    shipmentDate: string;
    receivedDate: string | null;
    storageCondition: string;
    tempAtTransferC: number | null;
    verificationStatus: string;
    notes: string;
  }>;
  temperatureLogs: Array<{
    id: number;
    recordedTempC: number;
    humidityPct?: number | null;
    sensorId: string;
    sourceType: string;
    status: string;
    recordedBy: string;
    recordedAt: string;
  }>;
  recalls: Array<{
    id: number;
    recallReason: string;
    issuedBy: string;
    severity: string;
    status: string;
    issuedAt: string;
  }>;
  locations: Array<{
    inventoryId: number;
    stockQuantity: number;
    isBlockedForSale: boolean;
    blockReason: string | null;
    pharmacyName: string;
    pharmacyCity: string;
    pharmacyPhone: string;
  }>;
}

export function TraceabilityModal({
  batchId,
  user,
  onClose,
  onMutated,
  onRequireSignIn,
}: TraceabilityModalProps) {
  const [data, setData] = useState<TraceabilityPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [simTemp, setSimTemp] = useState('');
  const [simHumidity, setSimHumidity] = useState('');
  const [sensorId, setSensorId] = useState('IOT-CRYO-PRO-09');
  const [sourceType, setSourceType] = useState<'Simulated Telemetry' | 'IoT Sensor'>(
    'Simulated Telemetry',
  );
  const [submittingTemp, setSubmittingTemp] = useState(false);
  const [reviewNotes, setReviewNotes] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadTraceability = async (id: number) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/batches/${id}/traceability`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load traceability');
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch traceability.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (batchId) {
      loadTraceability(batchId);
    } else {
      setData(null);
    }
  }, [batchId]);

  if (!batchId) return null;

  const canModify = user && ['pharmacy', 'distributor', 'admin'].includes(user.role);

  const handleLogTemp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequireSignIn?.();
      return;
    }
    setSubmittingTemp(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/temperature/log', {
        method: 'POST',
        body: JSON.stringify({
          batchId,
          recordedTempC: Number(simTemp),
          humidityPct: simHumidity.trim() === '' ? null : Number(simHumidity),
          sensorId,
          sourceType,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to log temperature');
      setSimTemp('');
      setSimHumidity('');
      setFeedback(
        json.flagged
          ? `Alert triggered: reading recorded as ${json.tempStatus}. Batch quarantined pending quality review.`
          : `Temperature reading logged (${json.tempStatus}).`,
      );
      await loadTraceability(batchId);
      onMutated?.();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to log temperature.');
    } finally {
      setSubmittingTemp(false);
    }
  };

  const handleQualityReview = async (approveClearance: boolean) => {
    if (!user) {
      onRequireSignIn?.();
      return;
    }
    setSubmittingReview(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/temperature/review', {
        method: 'POST',
        body: JSON.stringify({
          batchId,
          reviewNotes:
            reviewNotes.trim() ||
            (approveClearance
              ? 'Stability verified against manufacturer excursion allowance.'
              : 'Batch remains quarantined after physical QA audit.'),
          approveClearance,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Quality review failed');
      setFeedback(
        approveClearance
          ? 'Batch cleared for dispensing after authorized quality review.'
          : 'Batch retained under quarantine.',
      );
      setReviewNotes('');
      await loadTraceability(batchId);
      onMutated?.();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Quality review failed.');
    } finally {
      setSubmittingReview(false);
    }
  };

  const chartData =
    data?.temperatureLogs.map((t) => ({
      time: new Date(t.recordedAt).toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
      }),
      temp: t.recordedTempC,
      humidity: t.humidityPct ?? null,
      status: t.status,
      sensor: t.sensorId,
    })) ?? [];

  const stages = ['Manufacturer', 'Distributor', 'Pharmacy', 'Patient'];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div className="relative flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-[#0b162c] px-6 py-4 text-white">
          <div>
            <div className="text-xs text-cyan-300">
              {data?.batch.isSampleData ? 'Demo Record' : 'Verified Live Record'}
              <span className="mx-2 text-slate-500">·</span>
              <span className="font-mono-tabular">{data?.batch.qrCode ?? 'Loading...'}</span>
            </div>
            <h2 className="mt-0.5 text-lg font-bold tracking-tight">
              {data
                ? `${data.medicine.brandName} — Batch ${data.batch.batchNumber}`
                : 'Loading Batch Traceability'}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-2 text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
            aria-label="Close traceability modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="overflow-y-auto p-6 space-y-6">
          {loading && <div className="py-12 text-center text-sm text-slate-500">Loading chain-of-custody ledger...</div>}
          {error && <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>}

          {data && (
            <>
              {/* Recall or Out-of-Range Safety Alert */}
              {(data.batch.isRecalled ||
                data.expiryInfo.isExpired ||
                (data.batch.tempStatus === 'Out of Range' && !data.batch.qualityCleared)) && (
                <div className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-red-900">
                  <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
                  <div className="text-sm">
                    <div className="font-semibold">Dispensing Safety Hold Active</div>
                    <p className="mt-0.5 text-red-800">
                      {data.batch.isRecalled && data.recalls[0]
                        ? `Recall Active (${data.recalls[0].severity}): ${data.recalls[0].recallReason}`
                        : data.expiryInfo.isExpired
                          ? `Batch expired on ${data.batch.expiryDate}. Blocked from sale.`
                          : 'Storage temperature violated permitted limits. Quality review required before dispensing clearance.'}
                    </p>
                  </div>
                </div>
              )}

              {/* Summary Telemetry Strip */}
              <div className="grid grid-cols-2 gap-4 border-b border-slate-200 pb-6 md:grid-cols-5">
                <div>
                  <div className="text-xs text-slate-500">Generic & Strength</div>
                  <div className="mt-1 text-sm font-semibold text-slate-900">
                    {data.medicine.genericName} ({data.medicine.strength})
                  </div>
                  <div className="text-xs text-slate-500">{data.medicine.dosageForm}</div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Mfg / Expiry Dates</div>
                  <div className="mt-1 font-mono-tabular text-sm font-semibold text-slate-900">
                    {data.batch.manufacturingDate} → {data.batch.expiryDate}
                  </div>
                  <div className="text-xs text-slate-600">{data.expiryInfo.classification}</div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Required Storage Range</div>
                  <div className="mt-1 font-mono-tabular text-sm font-semibold text-slate-900">
                    {data.batch.storageMinC}°C to {data.batch.storageMaxC}°C
                  </div>
                  <div className="text-xs text-slate-500">{data.medicine.storageCategory}</div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Verified Temp Status</div>
                  <div
                    className={`mt-1 inline-flex items-center gap-1.5 text-sm font-semibold ${
                      data.batch.tempStatus === 'Normal'
                        ? 'text-emerald-700'
                        : data.batch.tempStatus === 'Warning'
                          ? 'text-amber-700'
                          : data.batch.tempStatus === 'Out of Range'
                            ? 'text-red-700'
                            : 'text-slate-600'
                    }`}
                  >
                    <Thermometer className="h-4 w-4" />
                    <span className="font-mono-tabular">
                      {data.batch.currentTempC !== null ? `${data.batch.currentTempC}°C` : 'N/A'}
                    </span>
                    <span>· {data.batch.tempStatus}</span>
                  </div>
                  <div className="font-mono-tabular text-xs text-slate-500">
                    {data.batch.minRecordedTempC !== null
                      ? `Min ${data.batch.minRecordedTempC}°C / Max ${data.batch.maxRecordedTempC}°C`
                      : 'No telemetry records'}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Humidity & Batch Size</div>
                  <div className="mt-1 font-mono-tabular text-sm font-semibold text-slate-900">
                    {data.batch.currentHumidityPct !== null &&
                    data.batch.currentHumidityPct !== undefined
                      ? `${data.batch.currentHumidityPct}% RH`
                      : 'N/A'}
                  </div>
                  <div className="font-mono-tabular text-xs text-slate-500">
                    Limit {data.batch.humidityMinPct ?? 30}–{data.batch.humidityMaxPct ?? 65}%
                    {data.batch.batchQuantity ? ` · ${data.batch.batchQuantity} units` : ''}
                  </div>
                </div>
              </div>

              {/* 4-Stage Journey Header */}
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Medicine Journey Timeline (Manufacturer → Distributor → Pharmacy → Patient)
                </h3>
                <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
                  {stages.map((stageName) => {
                    const transfer = data.transfers.find((t) => t.stage === stageName);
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
                        className={`rounded-xl border p-3.5 ${
                          transfer
                            ? transfer.verificationStatus === 'Flagged'
                              ? 'border-red-200 bg-red-50/50'
                              : 'border-cyan-200 bg-cyan-50/30'
                            : 'border-slate-200 bg-slate-50 opacity-65'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                            <StageIcon className="h-3.5 w-3.5 text-cyan-700" />
                            {stageName}
                          </span>
                          {transfer ? (
                            transfer.verificationStatus === 'Flagged' ? (
                              <AlertTriangle className="h-3.5 w-3.5 text-red-600" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                            )
                          ) : (
                            <Clock className="h-3.5 w-3.5 text-slate-400" />
                          )}
                        </div>
                        {transfer ? (
                          <div className="mt-2 space-y-1 text-xs text-slate-600">
                            <div className="font-medium text-slate-900">{transfer.toEntity}</div>
                            <div className="flex items-center gap-1">
                              <MapPin className="h-3 w-3 shrink-0 text-slate-400" />
                              <span className="truncate">{transfer.location}</span>
                            </div>
                            <div className="font-mono-tabular text-[11px] text-slate-500">
                              {transfer.shipmentDate}
                              {transfer.tempAtTransferC !== null && ` · ${transfer.tempAtTransferC}°C`}
                              {transfer.quantity ? ` · ${transfer.quantity} units` : ''}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Officer: {transfer.responsibleUser}
                            </div>
                          </div>
                        ) : (
                          <div className="mt-2 text-xs text-slate-500">
                            Awaiting transfer / dispensing event
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Temperature & Humidity Graph + Logging */}
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
                <div className="lg:col-span-2 rounded-xl border border-slate-200 p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        Storage Temperature (°C) & Humidity (% RH) History
                      </h3>
                      <p className="text-xs text-slate-500">
                        Permitted corridor: {data.batch.storageMinC}°C to {data.batch.storageMaxC}°C ·{' '}
                        {data.batch.humidityMinPct ?? 30}–{data.batch.humidityMaxPct ?? 65}% RH
                        {data.batch.lastTempUpdatedAt &&
                          ` · Last reading ${new Date(data.batch.lastTempUpdatedAt).toLocaleString('en-IN')}`}
                      </p>
                    </div>
                    <span className="rounded-md border border-violet-200 bg-violet-50 px-2.5 py-1 text-[11px] font-semibold text-violet-800">
                      {data.temperatureLogs.some((l) => l.sourceType === 'Simulated Telemetry') ||
                      data.batch.isSampleData
                        ? 'Simulated Sensor Data (Demo)'
                        : 'IoT Telemetry Feed'}
                    </span>
                  </div>

                  {chartData.length > 0 ? (
                    <div className="h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={chartData} margin={{ top: 8, right: 16, left: -12, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                          <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#64748b' }} />
                          <YAxis
                            tick={{ fontSize: 11, fill: '#64748b' }}
                            domain={['auto', 'auto']}
                          />
                          <Tooltip
                            contentStyle={{
                              borderRadius: '8px',
                              border: '1px solid #cbd5e1',
                              fontSize: '12px',
                            }}
                          />
                          <ReferenceLine
                            y={data.batch.storageMaxC}
                            stroke="#dc2626"
                            strokeDasharray="4 4"
                            label={{ value: `Max ${data.batch.storageMaxC}°C`, fontSize: 10, fill: '#dc2626' }}
                          />
                          <ReferenceLine
                            y={data.batch.storageMinC}
                            stroke="#0891b2"
                            strokeDasharray="4 4"
                            label={{ value: `Min ${data.batch.storageMinC}°C`, fontSize: 10, fill: '#0891b2' }}
                          />
                          <Line
                            type="monotone"
                            name="Temp (°C)"
                            dataKey="temp"
                            stroke="#0f172a"
                            strokeWidth={2.5}
                            dot={{ r: 4, fill: '#0891b2', strokeWidth: 1.5, stroke: '#ffffff' }}
                            activeDot={{ r: 6 }}
                          />
                          <Line
                            type="monotone"
                            name="Humidity (%)"
                            dataKey="humidity"
                            stroke="#0d9488"
                            strokeWidth={2}
                            strokeDasharray="5 3"
                            dot={{ r: 3, fill: '#0d9488' }}
                            connectNulls
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  ) : (
                    <div className="flex h-56 flex-col items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 text-center px-4">
                      <Activity className="h-6 w-6 text-slate-400" />
                      <div className="mt-2 text-sm font-medium text-slate-700">
                        Temperature Data Unavailable
                      </div>
                      <p className="mt-1 max-w-sm text-xs text-slate-500">
                        No IoT sensor or verified audit readings have been recorded for this batch.
                        MedTraceX does not claim storage compliance without verified telemetry.
                      </p>
                    </div>
                  )}
                </div>

                {/* Sensor / Quality Review Controls */}
                <div className="space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <h4 className="text-sm font-semibold text-slate-900">
                    Sensor Telemetry & QA Control
                  </h4>
                  <form onSubmit={handleLogTemp} className="space-y-3">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-xs font-medium text-slate-700">
                          Temp (°C)
                        </label>
                        <input
                          type="number"
                          step="0.1"
                          required
                          value={simTemp}
                          onChange={(e) => setSimTemp(e.target.value)}
                          placeholder={`e.g. ${data.batch.storageMinC + 2}`}
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono-tabular text-sm text-slate-900 focus:border-cyan-600 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700">
                          Humidity (% RH)
                        </label>
                        <input
                          type="number"
                          step="0.5"
                          value={simHumidity}
                          onChange={(e) => setSimHumidity(e.target.value)}
                          placeholder="e.g. 46"
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono-tabular text-sm text-slate-900 focus:border-cyan-600 focus:outline-none"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700">
                        Telemetry Source
                      </label>
                      <select
                        value={sourceType}
                        onChange={(e) =>
                          setSourceType(e.target.value as 'Simulated Telemetry' | 'IoT Sensor')
                        }
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-cyan-600 focus:outline-none"
                      >
                        <option value="Simulated Telemetry">Simulated Telemetry (Demo)</option>
                        <option value="IoT Sensor">Verified IoT Sensor Probe</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700">Sensor ID</label>
                      <input
                        type="text"
                        value={sensorId}
                        onChange={(e) => setSensorId(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono-tabular text-xs text-slate-900 focus:border-cyan-600 focus:outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={submittingTemp || (user !== null && !canModify)}
                      className="w-full rounded-lg bg-[#0b162c] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-50"
                    >
                      {!user
                        ? 'Sign In to Log Reading'
                        : submittingTemp
                          ? 'Recording...'
                          : 'Log Sensor Reading'}
                    </button>
                  </form>

                  {data.batch.tempStatus === 'Out of Range' && !data.batch.qualityCleared && (
                    <div className="border-t border-slate-200 pt-3 space-y-2">
                      <div className="text-xs font-semibold text-red-700">
                        Authorized Quality Review Required
                      </div>
                      <input
                        type="text"
                        value={reviewNotes}
                        onChange={(e) => setReviewNotes(e.target.value)}
                        placeholder="Stability inspection notes..."
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={submittingReview}
                          onClick={() => handleQualityReview(true)}
                          className="flex-1 rounded-lg bg-cyan-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-800"
                        >
                          Clear Batch
                        </button>
                        <button
                          type="button"
                          disabled={submittingReview}
                          onClick={() => handleQualityReview(false)}
                          className="flex-1 rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50"
                        >
                          Keep Blocked
                        </button>
                      </div>
                    </div>
                  )}

                  {feedback && (
                    <div className="rounded-lg border border-cyan-200 bg-cyan-50 p-2.5 text-xs text-cyan-900">
                      {feedback}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
