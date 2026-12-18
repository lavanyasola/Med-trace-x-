import { useEffect, useState } from 'react';
import {
  AlertOctagon,
  Ban,
  CheckCircle2,
  Download,
  Lock,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  XCircle,
} from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { authFetch } from '../lib/firebase.ts';
import type {
  AppUser,
  AuditLogItem,
  Distributor,
  Manufacturer,
  Pharmacy,
  SuspiciousReportItem,
} from '../types/matrix.ts';

interface AdminDashboardProps {
  user: AppUser | null;
  onInspectBatch: (batchId: number) => void;
  onRequireSignIn: () => void;
  refreshSignal: number;
}

interface QrScanLogRow {
  id: number;
  scannedCode: string;
  batchId: number | null;
  verdict: string;
  reason: string;
  scannerName: string;
  scannerRole: string;
  scanLocation: string;
  city: string;
  isAnomaly: boolean;
  isResolved: boolean;
  resolvedNotes: string | null;
  scannedAt: string;
}

interface AdminPayload {
  metrics: {
    totalPatients: number;
    totalManufacturers: number;
    totalDistributors: number;
    totalPharmacies: number;
    verifiedPharmacies: number;
    totalMedicines: number;
    totalBatches: number;
    availableStock: number;
    qrScansCount: number;
    suspiciousScansCount: number;
    expiredBatchCount: number;
    tempViolationCount: number;
    recalledBatchCount: number;
    activeAlertsCount: number;
    activeUsers: number;
  };
  manufacturers?: Manufacturer[];
  distributors?: Distributor[];
  pharmacies: Pharmacy[];
  batches: Array<{
    batch: {
      id: number;
      batchNumber: string;
      expiryDate: string;
      tempStatus: string;
      currentTempC: number | null;
      isRecalled: boolean;
      verificationStatus: string;
      qualityCleared: boolean;
    };
    medicine: { brandName: string; genericName: string; storageCategory: string };
    manufacturer: { name: string };
    distributor: { name: string };
    expiryInfo: { classification: string; isExpired: boolean };
  }>;
  suspiciousRecords: Array<{
    batch: {
      id: number;
      batchNumber: string;
      tempStatus: string;
      isRecalled: boolean;
      verificationStatus: string;
    };
    medicine: { brandName: string; storageCategory: string };
    expiryInfo: { classification: string; isExpired: boolean };
  }>;
  qrScans?: QrScanLogRow[];
  suspiciousReports?: SuspiciousReportItem[];
  auditLogs: AuditLogItem[];
  auditChainStatus?: {
    valid: boolean;
    totalRecords: number;
    brokenAtId: number | null;
  };
  recalls: Array<{
    recall: {
      id: number;
      recallReason: string;
      issuedBy: string;
      severity: string;
      issuedAt: string;
    };
    batchNumber: string;
    brandName: string;
  }>;
}

export function AdminDashboard({
  user,
  onInspectBatch,
  onRequireSignIn,
  refreshSignal,
}: AdminDashboardProps) {
  const [data, setData] = useState<AdminPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'overview' | 'organizations' | 'security' | 'audit'>(
    'overview',
  );

  const [recallBatchId, setRecallBatchId] = useState<number>(0);
  const [recallReason, setRecallReason] = useState('');
  const [recallSeverity, setRecallSeverity] = useState<'Class I' | 'Class II' | 'Class III'>(
    'Class I',
  );
  const [issuingRecall, setIssuingRecall] = useState(false);

  const loadAdmin = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/dashboard');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load admin console');
      setData(json);
      if (json.batches?.[0]?.batch?.id && !recallBatchId) {
        setRecallBatchId(json.batches[0].batch.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load admin metrics.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAdmin();
  }, [refreshSignal]);

  const ensureAdmin = () => {
    if (!user) {
      onRequireSignIn();
      return false;
    }
    if (user.role !== 'admin') {
      setError('Switch your workspace role to Super Admin in the top bar to execute admin actions.');
      return false;
    }
    return true;
  };

  const handleVerifyPharmacy = async (
    pharmacyId: number,
    verificationStatus: 'verified' | 'rejected',
  ) => {
    if (!ensureAdmin()) return;
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(`/api/admin/pharmacies/${pharmacyId}/verify`, {
        method: 'PATCH',
        body: JSON.stringify({ verificationStatus }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Verification update failed');
      setNotice(`Pharmacy ${json.pharmacy.name} marked as ${verificationStatus}.`);
      await loadAdmin();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update pharmacy status.');
    }
  };

  const handleVerifyOrganization = async (
    type: 'manufacturer' | 'distributor',
    id: number,
    verificationStatus: string,
  ) => {
    if (!ensureAdmin()) return;
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(`/api/admin/organizations/${type}/${id}/verify`, {
        method: 'PATCH',
        body: JSON.stringify({ verificationStatus }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Organization verification update failed');
      setNotice(
        `${type === 'manufacturer' ? 'Manufacturer' : 'Distributor'} ${json.organization.name} updated to ${verificationStatus}.`,
      );
      await loadAdmin();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update organization status.');
    }
  };

  const handleToggleBlockBatch = async (batchId: number, block: boolean) => {
    if (!ensureAdmin()) return;
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(`/api/admin/batches/${batchId}/block`, {
        method: 'PATCH',
        body: JSON.stringify({
          block,
          reason: block
            ? 'Blocked by Super Admin regulatory hold.'
            : 'Cleared by Super Admin after verification.',
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Batch lock update failed');
      setNotice(block ? 'Batch blocked across all pharmacies.' : 'Batch unblocked.');
      await loadAdmin();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update batch block state.');
    }
  };

  const handleResolveScan = async (scanId: number) => {
    if (!ensureAdmin()) return;
    try {
      const res = await authFetch(`/api/admin/qr-scans/${scanId}/resolve`, {
        method: 'PATCH',
        body: JSON.stringify({ notes: 'Investigated and logged by Super Admin.' }),
      });
      if (!res.ok) throw new Error('Failed to resolve scan');
      setNotice('QR scan anomaly marked resolved.');
      await loadAdmin();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve scan.');
    }
  };

  const handleResolveReport = async (reportId: number, status: string) => {
    if (!ensureAdmin()) return;
    try {
      const res = await authFetch(`/api/admin/reports/${reportId}/resolve`, {
        method: 'PATCH',
        body: JSON.stringify({ status, adminNotes: `Marked ${status} by Super Admin.` }),
      });
      if (!res.ok) throw new Error('Failed to update report');
      setNotice(`Patient report marked as ${status}.`);
      await loadAdmin();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update report.');
    }
  };

  const handleIssueRecall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ensureAdmin()) return;
    setIssuingRecall(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/admin/recalls', {
        method: 'POST',
        body: JSON.stringify({
          batchId: recallBatchId,
          recallReason,
          severity: recallSeverity,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Recall failed');
      setRecallReason('');
      setNotice('Safety recall issued. Affected batch immediately blocked across all pharmacies.');
      await loadAdmin();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not issue recall.');
    } finally {
      setIssuingRecall(false);
    }
  };

  const downloadComplianceCsv = () => {
    if (!data) return;
    const headers = [
      'Batch Number',
      'Medicine',
      'Manufacturer',
      'Expiry Date',
      'Expiry Status',
      'Temp Status',
      'Recalled',
      'Verification',
    ];
    const rows = data.batches.map((b) => [
      b.batch.batchNumber,
      b.medicine.brandName,
      b.manufacturer.name,
      b.batch.expiryDate,
      b.expiryInfo.classification,
      b.batch.tempStatus,
      b.batch.isRecalled ? 'Yes' : 'No',
      b.batch.verificationStatus,
    ]);
    const csv = [headers, ...rows]
      .map((line) => line.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `medtracex-compliance-report-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const chartSummary = data
    ? [
        { name: 'Total Batches', count: data.metrics.totalBatches },
        { name: 'QR Scans', count: data.metrics.qrScansCount },
        { name: 'Suspicious QR', count: data.metrics.suspiciousScansCount },
        { name: 'Expired', count: data.metrics.expiredBatchCount },
        { name: 'Temp Alerts', count: data.metrics.tempViolationCount },
        { name: 'Recalled', count: data.metrics.recalledBatchCount },
      ]
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-6 md:flex-row md:items-center md:justify-between">
        <div>
          <div className="text-xs font-medium text-cyan-700">
            MedTraceX National Regulatory Oversight & Hash-Chained Audit Ledger
          </div>
          <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-slate-900">
            Super Admin Command Center
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data?.auditChainStatus && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-bold ${
                data.auditChainStatus.valid
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-red-200 bg-red-50 text-red-800'
              }`}
            >
              <ShieldCheck className="h-4 w-4" />
              {data.auditChainStatus.valid
                ? `SHA-256 Chain Verified (${data.auditChainStatus.totalRecords})`
                : `Chain Tamper Detected (#${data.auditChainStatus.brokenAtId})`}
            </span>
          )}
          <button
            type="button"
            onClick={downloadComplianceCsv}
            className="inline-flex items-center gap-2 rounded-lg bg-[#0b162c] px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
          >
            <Download className="h-4 w-4" />
            Export Compliance CSV
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800">
          {error}
        </div>
      )}

      {loading ? (
        <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white" />
      ) : (
        data && (
          <>
            {/* Complete 11-Metric Super Admin Overview Grid */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
              <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="text-[11px] text-slate-500">Patients / Users</div>
                <div className="mt-1 font-mono-tabular text-xl font-bold text-slate-900">
                  {data.metrics.totalPatients} / {data.metrics.activeUsers}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="text-[11px] text-slate-500">Manufacturers</div>
                <div className="mt-1 font-mono-tabular text-xl font-bold text-slate-900">
                  {data.metrics.totalManufacturers}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="text-[11px] text-slate-500">Distributors</div>
                <div className="mt-1 font-mono-tabular text-xl font-bold text-slate-900">
                  {data.metrics.totalDistributors}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="text-[11px] text-slate-500">Pharmacies (Verified)</div>
                <div className="mt-1 font-mono-tabular text-xl font-bold text-emerald-700">
                  {data.metrics.totalPharmacies} ({data.metrics.verifiedPharmacies})
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="text-[11px] text-slate-500">Medicines / Batches</div>
                <div className="mt-1 font-mono-tabular text-xl font-bold text-cyan-700">
                  {data.metrics.totalMedicines} / {data.metrics.totalBatches}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="text-[11px] text-slate-500">QR Scans (Suspicious)</div>
                <div className="mt-1 font-mono-tabular text-xl font-bold text-amber-700">
                  {data.metrics.qrScansCount} ({data.metrics.suspiciousScansCount})
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="text-[11px] text-slate-500">Recalls Issued</div>
                <div className="mt-1 font-mono-tabular text-xl font-bold text-red-600">
                  {data.metrics.recalledBatchCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="text-[11px] text-slate-500">Expired Batches</div>
                <div className="mt-1 font-mono-tabular text-xl font-bold text-red-600">
                  {data.metrics.expiredBatchCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="text-[11px] text-slate-500">Active Safety Alerts</div>
                <div className="mt-1 font-mono-tabular text-xl font-bold text-amber-700">
                  {data.metrics.activeAlertsCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="text-[11px] text-slate-500">Safe Dispensable Units</div>
                <div className="mt-1 font-mono-tabular text-xl font-bold text-emerald-700">
                  {data.metrics.availableStock}
                </div>
              </div>
            </div>

            {/* Segmented Navigation */}
            <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-200/70 p-1 w-fit">
              {(
                [
                  ['overview', 'Recalls & Batch Controls'],
                  ['organizations', 'Approve Organizations'],
                  [
                    'security',
                    `Suspicious QR & Reports (${
                      (data.qrScans ?? []).filter((q) => !q.isResolved).length +
                      (data.suspiciousReports ?? []).filter((r) => r.status === 'Open').length
                    })`,
                  ],
                  ['audit', 'SHA-256 Audit Ledger'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActiveTab(key)}
                  className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                    activeTab === key
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {activeTab === 'overview' && (
              <div className="space-y-6">
                {/* Chart + Recall Issuer */}
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                  <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5">
                    <h2 className="text-sm font-bold text-slate-900">
                      Network Risk & Compliance Distribution
                    </h2>
                    <div className="mt-4 h-60 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={chartSummary}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                          <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569' }} />
                          <YAxis tick={{ fontSize: 11, fill: '#475569' }} allowDecimals={false} />
                          <Tooltip />
                          <Bar dataKey="count" fill="#0891b2" radius={[6, 6, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5">
                    <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                      <AlertOctagon className="h-4 w-4 text-red-600" />
                      Issue Emergency Batch Recall
                    </h2>
                    <form onSubmit={handleIssueRecall} className="mt-4 space-y-3 text-xs">
                      <div>
                        <label className="block font-medium text-slate-700">Target Batch</label>
                        <select
                          value={recallBatchId}
                          onChange={(e) => setRecallBatchId(Number(e.target.value))}
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                        >
                          {data.batches.map((b) => (
                            <option key={b.batch.id} value={b.batch.id}>
                              {b.medicine.brandName} · {b.batch.batchNumber}{' '}
                              {b.batch.isRecalled ? '(Already Recalled)' : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700">Recall Severity</label>
                        <select
                          value={recallSeverity}
                          onChange={(e) =>
                            setRecallSeverity(
                              e.target.value as 'Class I' | 'Class II' | 'Class III',
                            )
                          }
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                        >
                          <option value="Class I">Class I (Immediate Health Hazard)</option>
                          <option value="Class II">Class II (Temporary / Reversible Risk)</option>
                          <option value="Class III">Class III (Labeling / Administrative)</option>
                        </select>
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700">
                          Official Recall Reason
                        </label>
                        <textarea
                          rows={2}
                          required
                          value={recallReason}
                          onChange={(e) => setRecallReason(e.target.value)}
                          placeholder="Specify CDSCO or manufacturer recall directive..."
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={issuingRecall}
                        className="w-full rounded-lg bg-red-600 px-4 py-2 font-semibold text-white hover:bg-red-700"
                      >
                        {issuingRecall ? 'Issuing Recall...' : 'Issue Recall & Lock Inventory'}
                      </button>
                    </form>
                  </div>
                </div>

                {/* All Batches Safety Governance Table */}
                <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                  <div className="border-b border-slate-200 px-5 py-3.5 text-sm font-bold text-slate-900">
                    Registered Batches — Block / Unblock & Recall Enforcement
                  </div>
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 font-semibold">Batch & Medicine</th>
                        <th className="px-4 py-2.5 font-semibold">Manufacturer</th>
                        <th className="px-4 py-2.5 font-semibold">Expiry & Temp</th>
                        <th className="px-4 py-2.5 font-semibold">Status</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.batches.map((b) => {
                        const isBlocked =
                          b.batch.verificationStatus === 'Blocked' || b.batch.isRecalled;
                        return (
                          <tr key={b.batch.id}>
                            <td className="px-4 py-3">
                              <div className="font-semibold text-slate-900">
                                {b.medicine.brandName} ({b.batch.batchNumber})
                              </div>
                              <div className="text-slate-500">{b.medicine.genericName}</div>
                            </td>
                            <td className="px-4 py-3 text-slate-700">{b.manufacturer.name}</td>
                            <td className="px-4 py-3 font-mono-tabular">
                              <div>
                                Exp {b.batch.expiryDate} ({b.expiryInfo.classification})
                              </div>
                              <div className="text-slate-500">
                                {b.batch.currentTempC !== null ? `${b.batch.currentTempC}°C` : 'N/A'}{' '}
                                · {b.batch.tempStatus}
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`rounded px-2 py-0.5 font-bold ${
                                  b.batch.isRecalled || b.batch.verificationStatus === 'Blocked'
                                    ? 'bg-red-100 text-red-700'
                                    : b.batch.verificationStatus === 'Flagged'
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-emerald-100 text-emerald-800'
                                }`}
                              >
                                {b.batch.verificationStatus}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => onInspectBatch(b.batch.id)}
                                  className="rounded-md border border-slate-200 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                                >
                                  Inspect
                                </button>
                                {!b.batch.isRecalled && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleToggleBlockBatch(b.batch.id, !isBlocked)
                                    }
                                    className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-semibold ${
                                      isBlocked
                                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                        : 'border-red-200 bg-red-50 text-red-700'
                                    }`}
                                  >
                                    {isBlocked ? (
                                      <>
                                        <Unlock className="h-3 w-3" /> Unblock
                                      </>
                                    ) : (
                                      <>
                                        <Ban className="h-3 w-3" /> Block
                                      </>
                                    )}
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {activeTab === 'organizations' && (
              <div className="space-y-6">
                {/* Manufacturers Verification */}
                <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                  <div className="border-b border-slate-200 px-5 py-3.5 text-sm font-bold text-slate-900">
                    Manufacturers — License Verification
                  </div>
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 font-semibold">Manufacturer</th>
                        <th className="px-4 py-2.5 font-semibold">License #</th>
                        <th className="px-4 py-2.5 font-semibold">Location</th>
                        <th className="px-4 py-2.5 font-semibold">Status</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Approval</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(data.manufacturers ?? []).map((m) => (
                        <tr key={m.id}>
                          <td className="px-4 py-3 font-semibold text-slate-900">{m.name}</td>
                          <td className="px-4 py-3 font-mono-tabular">{m.licenseNumber}</td>
                          <td className="px-4 py-3 text-slate-600">
                            {m.city}
                            {m.state ? `, ${m.state}` : ''}
                          </td>
                          <td className="px-4 py-3 font-semibold">
                            {m.verificationStatus || 'verified'}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  void handleVerifyOrganization('manufacturer', m.id, 'verified')
                                }
                                className="rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-800"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleVerifyOrganization('manufacturer', m.id, 'rejected')
                                }
                                className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1 font-semibold text-red-700"
                              >
                                Suspend
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Distributors Verification */}
                <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                  <div className="border-b border-slate-200 px-5 py-3.5 text-sm font-bold text-slate-900">
                    Distributors — Wholesale & Cold-Chain Approval
                  </div>
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 font-semibold">Distributor</th>
                        <th className="px-4 py-2.5 font-semibold">License #</th>
                        <th className="px-4 py-2.5 font-semibold">Location</th>
                        <th className="px-4 py-2.5 font-semibold">Status</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Approval</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(data.distributors ?? []).map((d) => (
                        <tr key={d.id}>
                          <td className="px-4 py-3 font-semibold text-slate-900">{d.name}</td>
                          <td className="px-4 py-3 font-mono-tabular">{d.licenseNumber}</td>
                          <td className="px-4 py-3 text-slate-600">
                            {d.city}, {d.state}
                          </td>
                          <td className="px-4 py-3 font-semibold">{d.verificationStatus}</td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  void handleVerifyOrganization('distributor', d.id, 'verified')
                                }
                                className="rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-800"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleVerifyOrganization('distributor', d.id, 'suspended')
                                }
                                className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1 font-semibold text-red-700"
                              >
                                Suspend
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Pharmacies Verification */}
                <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                  <div className="border-b border-slate-200 px-5 py-3.5 text-sm font-bold text-slate-900">
                    Pharmacy License Verification & Network Directory
                  </div>
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 font-semibold">Pharmacy</th>
                        <th className="px-4 py-2.5 font-semibold">License #</th>
                        <th className="px-4 py-2.5 font-semibold">Location</th>
                        <th className="px-4 py-2.5 font-semibold">Status</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Governance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.pharmacies.map((p) => (
                        <tr key={p.id}>
                          <td className="px-4 py-3">
                            <div className="font-semibold text-slate-900">{p.name}</div>
                            <div className="text-slate-500">
                              Owner: {p.ownerName} · {p.phone}
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono-tabular text-slate-800">
                            {p.licenseNumber}
                          </td>
                          <td className="px-4 py-3 text-slate-600">
                            {p.city}, {p.state}
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex items-center gap-1 font-semibold ${
                                p.verificationStatus === 'verified'
                                  ? 'text-emerald-700'
                                  : p.verificationStatus === 'pending'
                                    ? 'text-amber-700'
                                    : 'text-red-700'
                              }`}
                            >
                              {p.verificationStatus === 'verified' ? (
                                <ShieldCheck className="h-3.5 w-3.5" />
                              ) : (
                                <ShieldAlert className="h-3.5 w-3.5" />
                              )}
                              {p.verificationStatus}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => handleVerifyPharmacy(p.id, 'verified')}
                                className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-800 hover:bg-emerald-100"
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                Verify
                              </button>
                              <button
                                type="button"
                                onClick={() => handleVerifyPharmacy(p.id, 'rejected')}
                                className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2.5 py-1 font-semibold text-red-700 hover:bg-red-100"
                              >
                                <XCircle className="h-3 w-3" />
                                Suspend
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {activeTab === 'security' && (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                {/* QR Scan Logs & Anomaly Investigation */}
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                    <QrCode className="h-4 w-4 text-cyan-700" />
                    QR Scan Feed & Duplicate Anomaly Investigation
                  </h3>
                  <div className="mt-3 max-h-96 overflow-y-auto divide-y divide-slate-100 text-xs">
                    {(data.qrScans ?? []).map((scan) => (
                      <div key={scan.id} className="py-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span
                            className={`rounded px-2 py-0.5 text-[10px] font-extrabold ${
                              scan.verdict === 'VERIFIED'
                                ? 'bg-emerald-100 text-emerald-800'
                                : scan.verdict === 'UNVERIFIED'
                                  ? 'bg-red-100 text-red-800'
                                  : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {scan.verdict}
                          </span>
                          <span className="font-mono-tabular text-[11px] text-slate-400">
                            {new Date(scan.scannedAt).toLocaleString('en-IN')}
                          </span>
                        </div>
                        <div className="mt-1 font-mono-tabular font-semibold text-slate-900">
                          {scan.scannedCode} · {scan.scanLocation}
                        </div>
                        <div className="mt-0.5 text-slate-600">{scan.reason}</div>
                        <div className="mt-2 flex items-center justify-between">
                          <span className="text-[11px] text-slate-500">
                            Scanner: {scan.scannerName} ({scan.scannerRole})
                          </span>
                          {scan.isAnomaly && !scan.isResolved && (
                            <button
                              type="button"
                              onClick={() => void handleResolveScan(scan.id)}
                              className="rounded border border-cyan-300 bg-cyan-50 px-2.5 py-1 font-semibold text-cyan-900 hover:bg-cyan-100"
                            >
                              Mark Investigated
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Patient Suspicious Medicine Reports */}
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                    <ShieldAlert className="h-4 w-4 text-red-600" />
                    Patient Suspicious Medicine Reports
                  </h3>
                  {(data.suspiciousReports ?? []).length === 0 ? (
                    <p className="mt-4 text-xs text-slate-500">
                      No patient suspicious medicine reports filed yet.
                    </p>
                  ) : (
                    <div className="mt-3 max-h-96 overflow-y-auto divide-y divide-slate-100 text-xs">
                      {(data.suspiciousReports ?? []).map((rpt) => (
                        <div key={rpt.id} className="py-3">
                          <div className="flex items-center justify-between">
                            <span className="font-mono-tabular font-bold text-cyan-800">
                              {rpt.reportCode}
                            </span>
                            <span
                              className={`rounded px-2 py-0.5 font-bold ${
                                rpt.status === 'Open'
                                  ? 'bg-red-100 text-red-800'
                                  : 'bg-emerald-100 text-emerald-800'
                              }`}
                            >
                              {rpt.status}
                            </span>
                          </div>
                          <div className="mt-1 font-semibold text-slate-900">
                            {rpt.medicineName} {rpt.batchNumber ? `(${rpt.batchNumber})` : ''}
                          </div>
                          <div className="text-red-700 font-medium">{rpt.reason}</div>
                          <div className="mt-0.5 text-slate-600">{rpt.details}</div>
                          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] text-slate-500">
                              By {rpt.reporterName} · {rpt.location || 'India'}
                            </span>
                            {rpt.status === 'Open' && (
                              <div className="flex gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleResolveReport(rpt.id, 'Investigating')}
                                  className="rounded border border-amber-300 bg-amber-50 px-2 py-1 font-semibold text-amber-900"
                                >
                                  Investigate
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleResolveReport(rpt.id, 'Resolved')}
                                  className="rounded border border-emerald-300 bg-emerald-50 px-2 py-1 font-semibold text-emerald-800"
                                >
                                  Resolve
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'audit' && (
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                  <div>
                    <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                      <Lock className="h-4 w-4 text-cyan-700" />
                      SHA-256 Hash-Chained Immutable Audit Trail
                    </h3>
                    <p className="text-xs text-slate-500">
                      Every record links cryptographically to the preceding ledger entry hash.
                    </p>
                  </div>
                </div>
                <div className="mt-3 max-h-[460px] overflow-y-auto divide-y divide-slate-100 text-xs">
                  {data.auditLogs.map((log) => (
                    <div key={log.id} className="py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono-tabular font-bold text-slate-900">
                          #{log.id} · {log.action}
                        </span>
                        <span className="font-mono-tabular text-[11px] text-slate-400">
                          {new Date(log.createdAt).toLocaleString('en-IN')}
                        </span>
                      </div>
                      <div className="mt-0.5 text-slate-700">{log.details}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                        <span>
                          Actor: {log.actorName} ({log.actorRole})
                        </span>
                        <span className="font-mono-tabular text-cyan-800">
                          Prev: {log.previousHash?.slice(0, 12) || 'GENESIS'} → Hash:{' '}
                          {log.recordHash?.slice(0, 16) || 'PENDING'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )
      )}
    </div>
  );
}
