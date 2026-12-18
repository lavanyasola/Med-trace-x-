import { useEffect, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  PackageCheck,
  QrCode,
  Send,
  Thermometer,
  Truck,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import type { AppUser, Distributor, Pharmacy, ShipmentRecord } from '../types/matrix.ts';

interface DistributorDashboardProps {
  user: AppUser | null;
  onInspectBatch: (batchId: number) => void;
  onRequireSignIn: () => void;
  refreshSignal: number;
}

interface DistributorPayload {
  distributor: Distributor | null;
  allDistributors: Distributor[];
  batches: Array<{
    batch: {
      id: number;
      batchNumber: string;
      qrCode: string;
      expiryDate: string;
      currentTempC: number | null;
      currentHumidityPct: number | null;
      storageMinC: number;
      storageMaxC: number;
      tempStatus: string;
      isRecalled: boolean;
    };
    medicine: { brandName: string; genericName: string; storageCategory: string };
    manufacturer: { name: string; city: string };
    expiryInfo: { classification: string; isExpired: boolean };
  }>;
  transfers: Array<{
    transfer: {
      id: number;
      stage: string;
      fromEntity: string;
      toEntity: string;
      location: string;
      quantity?: number;
      responsibleUser: string;
      shipmentDate: string;
      receivedDate: string | null;
      storageCondition: string;
      tempAtTransferC: number | null;
      verificationStatus: string;
    };
    batchNumber: string;
    brandName: string;
  }>;
}

interface ShipmentJoinRow {
  shipment: ShipmentRecord;
  batchNumber: string;
  brandName: string;
  genericName: string;
  expiryDate: string;
}

export function DistributorDashboard({
  user,
  onInspectBatch,
  onRequireSignIn,
  refreshSignal,
}: DistributorDashboardProps) {
  const [selectedDistId, setSelectedDistId] = useState<number | null>(
    user?.distributorId ?? null,
  );
  const [data, setData] = useState<DistributorPayload | null>(null);
  const [shipments, setShipments] = useState<ShipmentJoinRow[]>([]);
  const [pharmacies, setPharmacies] = useState<Pharmacy[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Dispatch to pharmacy form
  const [batchId, setBatchId] = useState<number>(0);
  const [targetPharmacyId, setTargetPharmacyId] = useState<number>(0);
  const [dispatchQty, setDispatchQty] = useState('60');
  const [location, setLocation] = useState('Bengaluru Cold-Chain Corridor');
  const [transferTemp, setTransferTemp] = useState('4.4');
  const [transferHumidity, setTransferHumidity] = useState('45');
  const [expectedArrival, setExpectedArrival] = useState(
    new Date(Date.now() + 86400000).toISOString().slice(0, 10),
  );
  const [submitting, setSubmitting] = useState(false);

  // Receive Manufacturer Shipment via QR check
  const [receivingShipment, setReceivingShipment] = useState<ShipmentJoinRow | null>(null);
  const [receiveQrInput, setReceiveQrInput] = useState('');
  const [receiveTemp, setReceiveTemp] = useState('4.5');
  const [receiveHumidity, setReceiveHumidity] = useState('46');

  // Update outgoing shipment modal
  const [editingShipment, setEditingShipment] = useState<ShipmentJoinRow | null>(null);
  const [editStatus, setEditStatus] = useState<'Created' | 'In Transit' | 'Dispatched' | 'Delivered'>('In Transit');
  const [editLoc, setEditLoc] = useState('');
  const [editTemp, setEditTemp] = useState('');
  const [editHumidity, setEditHumidity] = useState('');

  // Register distributor modal
  const [showRegisterModal, setShowRegisterModal] = useState(false);
  const [regName, setRegName] = useState('');
  const [regLicense, setRegLicense] = useState('');
  const [regCity, setRegCity] = useState('');
  const [regState, setRegState] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regEmail, setRegEmail] = useState(user?.email ?? '');

  const loadData = async () => {
    setLoading(true);
    try {
      const qs = selectedDistId ? `?distributorId=${selectedDistId}` : '';
      const [dashRes, shipRes, catRes] = await Promise.all([
        fetch(`/api/distributor/dashboard${qs}`),
        fetch(`/api/distributor/shipments${qs}`),
        fetch('/api/catalog'),
      ]);
      const dashJson = await dashRes.json();
      const shipJson = await shipRes.json();
      const catJson = await catRes.json();
      if (!dashRes.ok) throw new Error(dashJson.error || 'Failed to load distributor dashboard');
      setData(dashJson);
      setShipments(shipJson.shipments ?? []);
      setPharmacies(catJson.pharmacies ?? []);
      if (!selectedDistId && dashJson.distributor?.id) setSelectedDistId(dashJson.distributor.id);
      if (dashJson.batches?.[0]?.batch?.id && !batchId) setBatchId(dashJson.batches[0].batch.id);
      if (catJson.pharmacies?.[0]?.id && !targetPharmacyId) {
        setTargetPharmacyId(catJson.pharmacies[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load distributor data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [selectedDistId, refreshSignal]);

  const ensureAuth = () => {
    if (!user) {
      onRequireSignIn();
      return false;
    }
    if (!['distributor', 'admin'].includes(user.role)) {
      setError('Switch your workspace role to Distributor or Super Admin to dispatch or receive.');
      return false;
    }
    return true;
  };

  const handleDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ensureAuth() || !data?.distributor) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/distributor/shipments', {
        method: 'POST',
        body: JSON.stringify({
          distributorId: data.distributor.id,
          pharmacyId: targetPharmacyId,
          batchId,
          quantity: Number(dispatchQty),
          expectedArrivalDate: expectedArrival,
          currentLocation: location,
          recordedTempC: transferTemp ? Number(transferTemp) : null,
          recordedHumidityPct: transferHumidity ? Number(transferHumidity) : null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Dispatch failed');
      setNotice(
        `Dispatch order ${json.shipment.shipmentCode} created for pharmacy. Pharmacy can now receive via QR scan.`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create dispatch order.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmReceive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!receivingShipment || !ensureAuth()) return;
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/distributor/shipments/${receivingShipment.shipment.id}/receive`,
        {
          method: 'POST',
          body: JSON.stringify({
            qrCode: receiveQrInput.trim() || undefined,
            recordedTempC: receiveTemp ? Number(receiveTemp) : null,
            recordedHumidityPct: receiveHumidity ? Number(receiveHumidity) : null,
            location: `${data?.distributor?.city ?? 'Hub'} Receiving Dock`,
          }),
        },
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'QR verification failed on receipt');
      setNotice(
        `Verified & received shipment ${receivingShipment.shipment.shipmentCode} (${receivingShipment.batchNumber}).`,
      );
      setReceivingShipment(null);
      setReceiveQrInput('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to receive shipment.');
    }
  };

  const handleUpdateOutgoing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingShipment || !ensureAuth()) return;
    setError(null);
    try {
      const res = await authFetch(
        `/api/distributor/shipments/${editingShipment.shipment.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            status: editStatus,
            currentLocation: editLoc,
            recordedTempC: editTemp ? Number(editTemp) : null,
            recordedHumidityPct: editHumidity ? Number(editHumidity) : null,
          }),
        },
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Update failed');
      setNotice(`Shipment ${editingShipment.shipment.shipmentCode} updated (${editStatus}).`);
      setEditingShipment(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update shipment.');
    }
  };

  const handleRegisterDistributor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequireSignIn();
      return;
    }
    try {
      const res = await authFetch('/api/distributor/register', {
        method: 'POST',
        body: JSON.stringify({
          name: regName,
          licenseNumber: regLicense,
          city: regCity,
          state: regState,
          contactPhone: regPhone,
          contactEmail: regEmail || user.email,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Registration failed');
      setShowRegisterModal(false);
      setSelectedDistId(json.distributor.id);
      setNotice(`Distributor ${json.distributor.name} registered for verification.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register distributor.');
    }
  };

  const incomingFromMfg = shipments.filter((s) => s.shipment.toRole === 'distributor');
  const outgoingToPharmacy = shipments.filter((s) => s.shipment.fromRole === 'distributor');

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-6 md:flex-row md:items-center md:justify-between">
        <div>
          <div className="text-xs font-medium text-cyan-700">
            Wholesale & Cold-Chain Distribution Ledger
          </div>
          <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-slate-900">
            {data?.distributor?.name ?? 'Distributor Logistics Console'}
          </h1>
          {data?.distributor && (
            <div className="mt-1 text-xs text-slate-500">
              License <span className="font-mono-tabular">{data.distributor.licenseNumber}</span>
              <span className="mx-1.5">·</span>
              <span>
                {data.distributor.city}, {data.distributor.state}
              </span>
              <span className="mx-1.5">·</span>
              <span>{data.distributor.coldChainCapable ? 'Cold-Chain Certified' : 'Ambient'}</span>
              <span className="mx-1.5">·</span>
              <span className="font-semibold text-emerald-700">
                {data.distributor.verificationStatus}
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data?.allDistributors && (
            <select
              value={selectedDistId ?? ''}
              onChange={(e) => setSelectedDistId(Number(e.target.value))}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800"
            >
              {data.allDistributors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => (user ? setShowRegisterModal(true) : onRequireSignIn())}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            <Building2 className="h-4 w-4 text-cyan-700" />
            Register Distributor
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}

      {loading ? (
        <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white" />
      ) : (
        data && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Create Dispatch Order to Pharmacy */}
            <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white p-5 h-fit">
              <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Truck className="h-4 w-4 text-cyan-700" />
                Dispatch Batch to Pharmacy
              </h2>
              <form onSubmit={handleDispatch} className="mt-4 space-y-3 text-xs">
                <div>
                  <label className="block font-medium text-slate-700">Medicine Batch</label>
                  <select
                    value={batchId}
                    onChange={(e) => setBatchId(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    {data.batches.map((b) => (
                      <option key={b.batch.id} value={b.batch.id}>
                        {b.medicine.brandName} ({b.batch.batchNumber})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700">Destination Pharmacy</label>
                  <select
                    value={targetPharmacyId}
                    onChange={(e) => setTargetPharmacyId(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    {pharmacies.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.city})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-medium text-slate-700">Quantity</label>
                    <input
                      type="number"
                      min={1}
                      required
                      value={dispatchQty}
                      onChange={(e) => setDispatchQty(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700">Expected Arrival</label>
                    <input
                      type="date"
                      value={expectedArrival}
                      onChange={(e) => setExpectedArrival(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono-tabular"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-medium text-slate-700">Transit Corridor</label>
                  <input
                    type="text"
                    required
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-medium text-slate-700">
                      Temp °C (Simulated)
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      value={transferTemp}
                      onChange={(e) => setTransferTemp(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700">
                      Humidity % (Simulated)
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      value={transferHumidity}
                      onChange={(e) => setTransferHumidity(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#0b162c] px-4 py-2 font-semibold text-white hover:bg-slate-800"
                >
                  <Send className="h-3.5 w-3.5" />
                  {submitting ? 'Dispatching...' : 'Create Dispatch Order'}
                </button>
              </form>
            </div>

            {/* Shipments, Batches & Transfer History */}
            <div className="lg:col-span-8 space-y-6">
              {/* Incoming Manufacturer Shipments */}
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                  <QrCode className="h-4 w-4 text-cyan-700" />
                  Incoming Manufacturer Shipments ({incomingFromMfg.length})
                </h2>
                {incomingFromMfg.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-500">No incoming manufacturer shipments.</p>
                ) : (
                  <div className="mt-3 divide-y divide-slate-100 text-xs">
                    {incomingFromMfg.map((row) => (
                      <div
                        key={row.shipment.id}
                        className="flex flex-wrap items-center justify-between gap-3 py-3"
                      >
                        <div>
                          <div className="font-semibold text-slate-900">
                            <span className="font-mono-tabular text-cyan-800">
                              {row.shipment.shipmentCode}
                            </span>{' '}
                            · {row.brandName} ({row.batchNumber})
                          </div>
                          <div className="text-slate-500">
                            From {row.shipment.fromEntity} · {row.shipment.quantity} units ·{' '}
                            {row.shipment.currentLocation}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono-tabular text-slate-600">
                            {row.shipment.recordedTempC ?? '--'}°C ·{' '}
                            {row.shipment.recordedHumidityPct ?? '--'}% RH
                          </span>
                          {row.shipment.status !== 'Delivered' ? (
                            <button
                              type="button"
                              onClick={() => {
                                if (!ensureAuth()) return;
                                setReceivingShipment(row);
                                setReceiveQrInput(row.shipment.qrCode);
                                setReceiveTemp(String(row.shipment.recordedTempC ?? 4.5));
                                setReceiveHumidity(
                                  String(row.shipment.recordedHumidityPct ?? 45),
                                );
                              }}
                              className="inline-flex items-center gap-1 rounded-lg bg-cyan-700 px-3 py-1.5 font-semibold text-white hover:bg-cyan-800"
                            >
                              <PackageCheck className="h-3.5 w-3.5" />
                              Verify QR & Receive
                            </button>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-700">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Delivered
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Outgoing Pharmacy Shipments */}
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                  <Truck className="h-4 w-4 text-cyan-700" />
                  Outgoing Pharmacy Shipments ({outgoingToPharmacy.length})
                </h2>
                {outgoingToPharmacy.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-500">No outgoing pharmacy shipments yet.</p>
                ) : (
                  <div className="mt-3 divide-y divide-slate-100 text-xs">
                    {outgoingToPharmacy.map((row) => (
                      <div
                        key={row.shipment.id}
                        className="flex flex-wrap items-center justify-between gap-3 py-3"
                      >
                        <div>
                          <div className="font-semibold text-slate-900">
                            <span className="font-mono-tabular text-cyan-800">
                              {row.shipment.shipmentCode}
                            </span>{' '}
                            · {row.brandName} ({row.batchNumber})
                          </div>
                          <div className="text-slate-500">
                            To {row.shipment.toEntity} · {row.shipment.quantity} units ·{' '}
                            {row.shipment.currentLocation}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">
                            {row.shipment.status}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              if (!ensureAuth()) return;
                              setEditingShipment(row);
                              setEditStatus(row.shipment.status);
                              setEditLoc(row.shipment.currentLocation);
                              setEditTemp(String(row.shipment.recordedTempC ?? 4.5));
                              setEditHumidity(String(row.shipment.recordedHumidityPct ?? 45));
                            }}
                            className="rounded-lg border border-slate-300 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            Update Telemetry / Status
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Assigned Batches */}
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-5 py-3.5 text-sm font-bold text-slate-900">
                  Batches Managed by Distributor
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">Medicine & Manufacturer</th>
                      <th className="px-4 py-2.5 font-semibold">Batch</th>
                      <th className="px-4 py-2.5 font-semibold">Temp & Humidity</th>
                      <th className="px-4 py-2.5 font-semibold">Expiry</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Ledger</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.batches.map((b) => (
                      <tr key={b.batch.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">{b.medicine.brandName}</div>
                          <div className="text-slate-500">{b.manufacturer.name}</div>
                        </td>
                        <td className="px-4 py-3 font-mono-tabular font-semibold text-slate-800">
                          {b.batch.batchNumber}
                        </td>
                        <td className="px-4 py-3 font-mono-tabular">
                          <span className="inline-flex items-center gap-1">
                            <Thermometer className="h-3.5 w-3.5 text-cyan-700" />
                            {b.batch.currentTempC !== null ? `${b.batch.currentTempC}°C` : 'N/A'} ·{' '}
                            {b.batch.currentHumidityPct ?? '--'}% RH
                          </span>
                        </td>
                        <td className="px-4 py-3 font-mono-tabular text-slate-700">
                          {b.batch.expiryDate} ({b.expiryInfo.classification})
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => onInspectBatch(b.batch.id)}
                            className="rounded-md border border-cyan-200 bg-cyan-50 px-2.5 py-1 font-semibold text-cyan-800"
                          >
                            Trace
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <h3 className="text-sm font-bold text-slate-900">Recent Custody Transfers</h3>
                <div className="mt-3 divide-y divide-slate-100 text-xs">
                  {data.transfers.map((t) => (
                    <div key={t.transfer.id} className="flex flex-wrap justify-between gap-2 py-2.5">
                      <div>
                        <div className="font-semibold text-slate-900">
                          {t.brandName} ({t.batchNumber}) · {t.transfer.stage}
                        </div>
                        <div className="text-slate-500">
                          {t.transfer.fromEntity} → {t.transfer.toEntity} · {t.transfer.location}
                        </div>
                      </div>
                      <div className="text-right font-mono-tabular text-slate-600">
                        <div>{t.transfer.shipmentDate}</div>
                        <div>
                          {t.transfer.tempAtTransferC !== null
                            ? `${t.transfer.tempAtTransferC}°C`
                            : 'No temp'}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )
      )}

      {/* Receive & Verify Shipment Modal */}
      {receivingShipment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between">
              <div>
                <div className="text-xs font-medium text-cyan-700">Distributor Dock Receiving</div>
                <h3 className="text-base font-bold text-slate-900">
                  Verify QR & Receive {receivingShipment.shipment.shipmentCode}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setReceivingShipment(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleConfirmReceive} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700">Scanned QR / Batch Code</label>
                <input
                  type="text"
                  required
                  value={receiveQrInput}
                  onChange={(e) => setReceiveQrInput(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700">
                    Dock Temp °C (Simulated)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    value={receiveTemp}
                    onChange={(e) => setReceiveTemp(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">
                    Dock Humidity % (Simulated)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    value={receiveHumidity}
                    onChange={(e) => setReceiveHumidity(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                  />
                </div>
              </div>
              <button
                type="submit"
                className="w-full rounded-lg bg-[#0b162c] px-4 py-2.5 font-semibold text-white hover:bg-slate-800"
              >
                Verify QR & Confirm Delivery
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Update Outgoing Shipment Modal */}
      {editingShipment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Update {editingShipment.shipment.shipmentCode}
              </h3>
              <button
                type="button"
                onClick={() => setEditingShipment(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleUpdateOutgoing} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700">Shipment Status</label>
                <select
                  value={editStatus}
                  onChange={(e) =>
                    setEditStatus(
                      e.target.value as 'Created' | 'In Transit' | 'Dispatched' | 'Delivered',
                    )
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                >
                  <option value="Created">Created</option>
                  <option value="In Transit">In Transit</option>
                  <option value="Dispatched">Dispatched</option>
                  <option value="Delivered">Delivered</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700">Current Location</label>
                <input
                  type="text"
                  required
                  value={editLoc}
                  onChange={(e) => setEditLoc(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700">Temp °C (Simulated)</label>
                  <input
                    type="number"
                    step="0.1"
                    value={editTemp}
                    onChange={(e) => setEditTemp(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">
                    Humidity % (Simulated)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    value={editHumidity}
                    onChange={(e) => setEditHumidity(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                  />
                </div>
              </div>
              <button
                type="submit"
                className="w-full rounded-lg bg-[#0b162c] px-4 py-2.5 font-semibold text-white hover:bg-slate-800"
              >
                Save Telemetry & Status
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Register Distributor Modal */}
      {showRegisterModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between">
              <h3 className="text-lg font-bold text-slate-900">Register Distributor</h3>
              <button
                type="button"
                onClick={() => setShowRegisterModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleRegisterDistributor} className="mt-4 space-y-3 text-xs">
              <input
                type="text"
                required
                value={regName}
                onChange={(e) => setRegName(e.target.value)}
                placeholder="Distributor Name"
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
              />
              <input
                type="text"
                required
                value={regLicense}
                onChange={(e) => setRegLicense(e.target.value)}
                placeholder="Wholesale Drug License (20B/21B)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular uppercase"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  value={regCity}
                  onChange={(e) => setRegCity(e.target.value)}
                  placeholder="City"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
                <input
                  type="text"
                  required
                  value={regState}
                  onChange={(e) => setRegState(e.target.value)}
                  placeholder="State"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  value={regPhone}
                  onChange={(e) => setRegPhone(e.target.value)}
                  placeholder="Contact Phone"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
                <input
                  type="email"
                  required
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                  placeholder="Contact Email"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <button
                type="submit"
                className="w-full rounded-lg bg-[#0b162c] px-4 py-2.5 font-semibold text-white hover:bg-slate-800"
              >
                Submit Distributor Registration
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
