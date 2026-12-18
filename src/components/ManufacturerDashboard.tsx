import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Building2,
  CheckCircle2,
  Download,
  Factory,
  PackagePlus,
  QrCode,
  Send,
  ShieldAlert,
  Truck,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import type {
  AppUser,
  Distributor,
  Manufacturer,
  Medicine,
  ShipmentRecord,
} from '../types/matrix.ts';

interface ManufacturerDashboardProps {
  user: AppUser | null;
  onInspectBatch: (batchId: number) => void;
  onRequireSignIn: () => void;
  refreshSignal: number;
}

interface ManufacturerPayload {
  manufacturer: Manufacturer | null;
  allManufacturers: Manufacturer[];
  medicines: Medicine[];
  batches: Array<{
    batch: {
      id: number;
      batchNumber: string;
      qrCode: string;
      batchQuantity: number;
      manufacturingDate: string;
      expiryDate: string;
      storageMinC: number;
      storageMaxC: number;
      currentTempC: number | null;
      tempStatus: string;
      humidityMinPct: number;
      humidityMaxPct: number;
      currentHumidityPct: number | null;
      isRecalled: boolean;
      verificationStatus: string;
    };
    medicine: Medicine;
    distributor: Distributor;
    expiryInfo: { classification: string; isExpired: boolean };
  }>;
  shipments: Array<{
    shipment: ShipmentRecord;
    batchNumber: string;
    brandName: string;
  }>;
  distributors: Distributor[];
}

export function ManufacturerDashboard({
  user,
  onInspectBatch,
  onRequireSignIn,
  refreshSignal,
}: ManufacturerDashboardProps) {
  const [selectedMfgId, setSelectedMfgId] = useState<number | null>(
    user?.manufacturerId ?? null,
  );
  const [data, setData] = useState<ManufacturerPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Batch & QR registration form
  const [useNewMed, setUseNewMed] = useState(false);
  const [medicineId, setMedicineId] = useState<number>(0);
  const [newBrand, setNewBrand] = useState('');
  const [newGeneric, setNewGeneric] = useState('');
  const [newStrength, setNewStrength] = useState('500 mg');
  const [newDosageForm, setNewDosageForm] = useState('Tablet');
  const [distributorId, setDistributorId] = useState<number>(0);
  const [batchNumber, setBatchNumber] = useState('');
  const [batchQty, setBatchQty] = useState('500');
  const [mfgDate, setMfgDate] = useState(new Date().toISOString().slice(0, 10));
  const [expDate, setExpDate] = useState(
    new Date(Date.now() + 540 * 86400000).toISOString().slice(0, 10),
  );
  const [storageMinC, setStorageMinC] = useState('15');
  const [storageMaxC, setStorageMaxC] = useState('25');
  const [humMin, setHumMin] = useState('30');
  const [humMax, setHumMax] = useState('65');
  const [initialTemp, setInitialTemp] = useState('21.5');
  const [initialHum, setInitialHum] = useState('46');
  const [submittingBatch, setSubmittingBatch] = useState(false);

  // QR preview modal
  const [qrPreview, setQrPreview] = useState<{
    batchNumber: string;
    qrCode: string;
    brandName: string;
    expiryDate: string;
    dataUrl: string;
  } | null>(null);

  // Shipment creation form
  const [shipBatchId, setShipBatchId] = useState<number>(0);
  const [shipDistId, setShipDistId] = useState<number>(0);
  const [shipQty, setShipQty] = useState('200');
  const [shipLocation, setShipLocation] = useState('');
  const [shipExpectedDate, setShipExpectedDate] = useState(
    new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10),
  );
  const [shipNotes, setShipNotes] = useState('');
  const [submittingShip, setSubmittingShip] = useState(false);

  // Register manufacturer modal
  const [showRegisterModal, setShowRegisterModal] = useState(false);
  const [regName, setRegName] = useState('');
  const [regLicense, setRegLicense] = useState('');
  const [regCity, setRegCity] = useState('');
  const [regState, setRegState] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regEmail, setRegEmail] = useState(user?.email ?? '');
  const [submittingReg, setSubmittingReg] = useState(false);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = selectedMfgId ? `?manufacturerId=${selectedMfgId}` : '';
      const res = await fetch(`/api/manufacturer/dashboard${qs}`);
      const json = (await res.json()) as ManufacturerPayload & { error?: string };
      if (!res.ok) throw new Error(json.error || 'Failed to load manufacturer dashboard.');
      setData(json);
      if (!selectedMfgId && json.manufacturer?.id) setSelectedMfgId(json.manufacturer.id);
      if (json.medicines?.[0]?.id && !medicineId) setMedicineId(json.medicines[0].id);
      if (json.distributors?.[0]?.id) {
        if (!distributorId) setDistributorId(json.distributors[0].id);
        if (!shipDistId) setShipDistId(json.distributors[0].id);
      }
      if (json.batches?.[0]?.batch?.id && !shipBatchId) {
        setShipBatchId(json.batches[0].batch.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load manufacturer console.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [selectedMfgId, refreshSignal]);

  const ensureAuth = () => {
    if (!user) {
      onRequireSignIn();
      return false;
    }
    if (!['manufacturer', 'admin'].includes(user.role)) {
      setError('Switch workspace role to Manufacturer or Super Admin in the sidebar to edit.');
      return false;
    }
    return true;
  };

  const openQrPreview = async (
    bNumber: string,
    qrCode: string,
    brandName: string,
    expiryDate: string,
  ) => {
    try {
      const dataUrl = await QRCode.toDataURL(qrCode, {
        width: 320,
        margin: 2,
        color: { dark: '#0b162c', light: '#ffffff' },
      });
      setQrPreview({ batchNumber: bNumber, qrCode, brandName, expiryDate, dataUrl });
    } catch {
      setError('Failed to render QR code.');
    }
  };

  const handleDownloadQr = () => {
    if (!qrPreview) return;
    const link = document.createElement('a');
    link.href = qrPreview.dataUrl;
    link.download = `${qrPreview.batchNumber}-MedTraceX-QR.png`;
    link.click();
  };

  const handleCreateBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ensureAuth() || !data?.manufacturer) return;
    setSubmittingBatch(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/manufacturer/batches', {
        method: 'POST',
        body: JSON.stringify({
          manufacturerId: data.manufacturer.id,
          distributorId,
          medicineId: useNewMed ? undefined : medicineId,
          newMedicine: useNewMed
            ? {
                brandName: newBrand,
                genericName: newGeneric,
                composition: `${newGeneric} ${newStrength}`,
                dosageForm: newDosageForm,
                strength: newStrength,
                storageCategory:
                  Number(storageMaxC) <= 8 ? 'Cold Chain 2–8°C' : 'Controlled Room 15–25°C',
                tempMinC: Number(storageMinC),
                tempMaxC: Number(storageMaxC),
                requiresPrescription: true,
              }
            : undefined,
          batchNumber: batchNumber.trim() || undefined,
          batchQuantity: Number(batchQty),
          manufacturingDate: mfgDate,
          expiryDate: expDate,
          storageMinC: Number(storageMinC),
          storageMaxC: Number(storageMaxC),
          humidityMinPct: Number(humMin),
          humidityMaxPct: Number(humMax),
          initialTempC: initialTemp ? Number(initialTemp) : null,
          initialHumidityPct: initialHum ? Number(initialHum) : null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Batch registration failed');
      setBatchNumber('');
      setNotice(`Registered Batch ${json.batch.batchNumber} with QR ${json.batch.qrCode}.`);
      await loadData();
      await openQrPreview(
        json.batch.batchNumber,
        json.batch.qrCode,
        json.medicine?.brandName || newBrand || 'Medicine Batch',
        json.batch.expiryDate,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create batch.');
    } finally {
      setSubmittingBatch(false);
    }
  };

  const handleCreateShipment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ensureAuth() || !data?.manufacturer) return;
    setSubmittingShip(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/manufacturer/shipments', {
        method: 'POST',
        body: JSON.stringify({
          manufacturerId: data.manufacturer.id,
          distributorId: shipDistId,
          batchId: shipBatchId,
          quantity: Number(shipQty),
          expectedArrivalDate: shipExpectedDate,
          currentLocation: shipLocation.trim() || undefined,
          notes: shipNotes,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Shipment dispatch failed');
      setNotice(`Shipment ${json.shipment.shipmentCode} dispatched to distributor.`);
      setShipNotes('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to dispatch shipment.');
    } finally {
      setSubmittingShip(false);
    }
  };

  const handleRegisterManufacturer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequireSignIn();
      return;
    }
    setSubmittingReg(true);
    setError(null);
    try {
      const res = await authFetch('/api/manufacturer/register', {
        method: 'POST',
        body: JSON.stringify({
          name: regName,
          licenseNumber: regLicense,
          city: regCity,
          state: regState,
          phone: regPhone,
          contactEmail: regEmail || user.email,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Registration failed');
      setShowRegisterModal(false);
      setSelectedMfgId(json.manufacturer.id);
      setNotice(
        `Registered ${json.manufacturer.name} (${json.manufacturer.licenseNumber}). Super Admin approval pending.`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register manufacturer.');
    } finally {
      setSubmittingReg(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-6 md:flex-row md:items-center md:justify-between">
        <div>
          <div className="text-xs font-medium text-cyan-700">
            GMP Production, Serialization & Batch QR Issuance
          </div>
          <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-slate-900">
            {data?.manufacturer?.name ?? 'Manufacturer Operations'}
          </h1>
          {data?.manufacturer && (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="font-mono-tabular">
                License {data.manufacturer.licenseNumber}
              </span>
              <span>·</span>
              <span>{data.manufacturer.city}</span>
              <span>·</span>
              <span
                className={`inline-flex items-center gap-1 font-semibold ${
                  data.manufacturer.verificationStatus === 'verified'
                    ? 'text-emerald-700'
                    : 'text-amber-700'
                }`}
              >
                {data.manufacturer.verificationStatus === 'verified' ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <ShieldAlert className="h-3.5 w-3.5" />
                )}
                {data.manufacturer.verificationStatus === 'verified'
                  ? 'Verified GMP License'
                  : `Status: ${data.manufacturer.verificationStatus}`}
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data?.allManufacturers && (
            <select
              value={selectedMfgId ?? ''}
              onChange={(e) => setSelectedMfgId(Number(e.target.value))}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800"
            >
              {data.allManufacturers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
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
            Register Manufacturer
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
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Register Medicine Batch + Generate QR */}
            <div className="lg:col-span-5 space-y-6">
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                  <PackagePlus className="h-4 w-4 text-cyan-700" />
                  Register Medicine Batch & Generate QR
                </h2>
                <form onSubmit={handleCreateBatch} className="mt-4 space-y-3 text-xs">
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setUseNewMed(false)}
                      className={`rounded-md px-3 py-1.5 font-semibold ${
                        !useNewMed ? 'bg-[#0b162c] text-white' : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      Existing Medicine
                    </button>
                    <button
                      type="button"
                      onClick={() => setUseNewMed(true)}
                      className={`rounded-md px-3 py-1.5 font-semibold ${
                        useNewMed ? 'bg-[#0b162c] text-white' : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      New Medicine Formula
                    </button>
                  </div>

                  {!useNewMed ? (
                    <div>
                      <label className="block font-medium text-slate-700">Medicine Catalog</label>
                      <select
                        value={medicineId}
                        onChange={(e) => {
                          const id = Number(e.target.value);
                          setMedicineId(id);
                          const m = data.medicines.find((x) => x.id === id);
                          if (m) {
                            setStorageMinC(String(m.tempMinC));
                            setStorageMaxC(String(m.tempMaxC));
                          }
                        }}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                      >
                        {data.medicines.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.brandName} ({m.genericName} · {m.strength})
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <input
                        type="text"
                        required
                        value={newBrand}
                        onChange={(e) => setNewBrand(e.target.value)}
                        placeholder="Brand Name"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                      />
                      <input
                        type="text"
                        required
                        value={newGeneric}
                        onChange={(e) => setNewGeneric(e.target.value)}
                        placeholder="Generic Name"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                      />
                      <input
                        type="text"
                        value={newStrength}
                        onChange={(e) => setNewStrength(e.target.value)}
                        placeholder="Strength"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                      />
                      <input
                        type="text"
                        value={newDosageForm}
                        onChange={(e) => setNewDosageForm(e.target.value)}
                        placeholder="Form (Tablet/Vial)"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                      />
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-medium text-slate-700">
                        Batch ID (blank = auto)
                      </label>
                      <input
                        type="text"
                        value={batchNumber}
                        onChange={(e) => setBatchNumber(e.target.value)}
                        placeholder="Auto-generate MTX-..."
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono-tabular uppercase"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700">Batch Quantity</label>
                      <input
                        type="number"
                        min={1}
                        required
                        value={batchQty}
                        onChange={(e) => setBatchQty(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono-tabular"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-medium text-slate-700">Assigned Distributor</label>
                    <select
                      value={distributorId}
                      onChange={(e) => setDistributorId(Number(e.target.value))}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                    >
                      {data.distributors.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.city})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-medium text-slate-700">Mfg Date</label>
                      <input
                        type="date"
                        required
                        value={mfgDate}
                        onChange={(e) => setMfgDate(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono-tabular"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700">Expiry Date</label>
                      <input
                        type="date"
                        required
                        value={expDate}
                        onChange={(e) => setExpDate(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono-tabular"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600">Min °C</label>
                      <input
                        type="number"
                        step="0.1"
                        value={storageMinC}
                        onChange={(e) => setStorageMinC(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono-tabular"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600">Max °C</label>
                      <input
                        type="number"
                        step="0.1"
                        value={storageMaxC}
                        onChange={(e) => setStorageMaxC(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono-tabular"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600">
                        Min % RH
                      </label>
                      <input
                        type="number"
                        value={humMin}
                        onChange={(e) => setHumMin(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono-tabular"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600">
                        Max % RH
                      </label>
                      <input
                        type="number"
                        value={humMax}
                        onChange={(e) => setHumMax(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono-tabular"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600">
                        Release Temp °C (Simulated)
                      </label>
                      <input
                        type="number"
                        step="0.1"
                        value={initialTemp}
                        onChange={(e) => setInitialTemp(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono-tabular"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600">
                        Release Humidity % (Simulated)
                      </label>
                      <input
                        type="number"
                        step="0.1"
                        value={initialHum}
                        onChange={(e) => setInitialHum(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono-tabular"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={submittingBatch}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#0b162c] px-4 py-2.5 font-semibold text-white hover:bg-slate-800"
                  >
                    <QrCode className="h-4 w-4 text-cyan-400" />
                    {submittingBatch ? 'Issuing Batch & QR...' : 'Register Batch & Generate QR'}
                  </button>
                </form>
              </div>

              {/* Dispatch Shipment to Distributor */}
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                  <Truck className="h-4 w-4 text-cyan-700" />
                  Create Shipment to Distributor
                </h2>
                <form onSubmit={handleCreateShipment} className="mt-4 space-y-3 text-xs">
                  <div>
                    <label className="block font-medium text-slate-700">Select Batch</label>
                    <select
                      value={shipBatchId}
                      onChange={(e) => setShipBatchId(Number(e.target.value))}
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
                    <label className="block font-medium text-slate-700">
                      Destination Distributor
                    </label>
                    <select
                      value={shipDistId}
                      onChange={(e) => setShipDistId(Number(e.target.value))}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                    >
                      {data.distributors.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.city})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-medium text-slate-700">Dispatch Qty</label>
                      <input
                        type="number"
                        min={1}
                        required
                        value={shipQty}
                        onChange={(e) => setShipQty(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono-tabular"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700">Expected Arrival</label>
                      <input
                        type="date"
                        value={shipExpectedDate}
                        onChange={(e) => setShipExpectedDate(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono-tabular"
                      />
                    </div>
                  </div>
                  <input
                    type="text"
                    value={shipLocation}
                    onChange={(e) => setShipLocation(e.target.value)}
                    placeholder="Current transit checkpoint (optional)"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                  <button
                    type="submit"
                    disabled={submittingShip || data.batches.length === 0}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-cyan-700 px-4 py-2 font-semibold text-white hover:bg-cyan-800 disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {submittingShip ? 'Dispatching...' : 'Dispatch Manufacturer Shipment'}
                  </button>
                </form>
              </div>
            </div>

            {/* Right: Registered Batches & Active Shipments */}
            <div className="lg:col-span-7 space-y-6">
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
                  <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                    <Factory className="h-4 w-4 text-cyan-700" />
                    Manufactured Batches & QR Codes ({data.batches.length})
                  </div>
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">Medicine</th>
                      <th className="px-4 py-2.5 font-semibold">Batch & QR ID</th>
                      <th className="px-4 py-2.5 font-semibold">Qty & Dates</th>
                      <th className="px-4 py-2.5 font-semibold">Storage</th>
                      <th className="px-4 py-2.5 font-semibold text-right">QR / Trace</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.batches.map((b) => (
                      <tr key={b.batch.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">{b.medicine.brandName}</div>
                          <div className="text-slate-500">{b.medicine.genericName}</div>
                        </td>
                        <td className="px-4 py-3 font-mono-tabular">
                          <div className="font-semibold text-slate-900">{b.batch.batchNumber}</div>
                          <div className="text-[11px] text-cyan-800">{b.batch.qrCode}</div>
                        </td>
                        <td className="px-4 py-3 font-mono-tabular">
                          <div className="font-semibold text-slate-800">
                            {b.batch.batchQuantity} units
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Exp {b.batch.expiryDate}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono-tabular">
                          <div>
                            {b.batch.storageMinC}–{b.batch.storageMaxC}°C · {b.batch.tempStatus}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            RH {b.batch.currentHumidityPct ?? '--'}%
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                openQrPreview(
                                  b.batch.batchNumber,
                                  b.batch.qrCode,
                                  b.medicine.brandName,
                                  b.batch.expiryDate,
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              <QrCode className="h-3.5 w-3.5 text-cyan-700" />
                              QR
                            </button>
                            <button
                              type="button"
                              onClick={() => onInspectBatch(b.batch.id)}
                              className="rounded-md border border-cyan-200 bg-cyan-50 px-2.5 py-1 font-semibold text-cyan-800"
                            >
                              Trace
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <h3 className="text-sm font-bold text-slate-900">
                  Outbound Manufacturer Shipments ({data.shipments.length})
                </h3>
                {data.shipments.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-500">
                    No outbound manufacturer shipments dispatched yet.
                  </p>
                ) : (
                  <div className="mt-3 divide-y divide-slate-100 text-xs">
                    {data.shipments.map((s) => (
                      <div key={s.shipment.id} className="flex flex-wrap justify-between gap-2 py-3">
                        <div>
                          <div className="font-semibold text-slate-900">
                            <span className="font-mono-tabular text-cyan-800">
                              {s.shipment.shipmentCode}
                            </span>{' '}
                            · {s.brandName} ({s.batchNumber})
                          </div>
                          <div className="text-slate-500">
                            To: {s.shipment.toEntity} · {s.shipment.quantity} units ·{' '}
                            {s.shipment.currentLocation}
                          </div>
                        </div>
                        <div className="text-right font-mono-tabular">
                          <span
                            className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                              s.shipment.status === 'Delivered'
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-cyan-50 text-cyan-800'
                            }`}
                          >
                            {s.shipment.status}
                          </span>
                          <div className="mt-1 text-[11px] text-slate-500">
                            Dispatched {s.shipment.dispatchDate}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )
      )}

      {/* QR Code Preview & Download Modal */}
      {qrPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-2xl">
            <div className="flex items-start justify-between text-left">
              <div>
                <div className="text-xs font-medium text-cyan-700">Serialized MedTraceX QR</div>
                <h3 className="text-base font-bold text-slate-900">{qrPreview.brandName}</h3>
              </div>
              <button
                type="button"
                onClick={() => setQrPreview(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 flex justify-center rounded-xl border border-slate-200 bg-slate-50 p-4">
              <img src={qrPreview.dataUrl} alt={qrPreview.qrCode} className="h-52 w-52" />
            </div>
            <div className="mt-3 font-mono-tabular text-xs font-semibold text-slate-800">
              {qrPreview.qrCode}
            </div>
            <div className="text-[11px] text-slate-500">
              Batch {qrPreview.batchNumber} · Expiry {qrPreview.expiryDate}
            </div>
            <button
              type="button"
              onClick={handleDownloadQr}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#0b162c] px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <Download className="h-4 w-4 text-cyan-400" />
              Download QR Code (PNG)
            </button>
          </div>
        </div>
      )}

      {/* Manufacturer Registration Modal */}
      {showRegisterModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between">
              <div>
                <div className="text-xs font-medium text-cyan-700">GMP Facility Onboarding</div>
                <h3 className="text-lg font-bold text-slate-900">Register Manufacturer</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowRegisterModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleRegisterManufacturer} className="mt-4 space-y-3 text-xs">
              <input
                type="text"
                required
                value={regName}
                onChange={(e) => setRegName(e.target.value)}
                placeholder="Company Legal Name (e.g. Dr. Reddy's Labs)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
              />
              <input
                type="text"
                required
                value={regLicense}
                onChange={(e) => setRegLicense(e.target.value)}
                placeholder="Manufacturing License # (e.g. MFG-TS-HYD-9021)"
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
                  value={regState}
                  onChange={(e) => setRegState(e.target.value)}
                  placeholder="State"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={regPhone}
                  onChange={(e) => setRegPhone(e.target.value)}
                  placeholder="Phone"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
                <input
                  type="email"
                  required
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                  placeholder="QA Contact Email"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <button
                type="submit"
                disabled={submittingReg}
                className="w-full rounded-lg bg-[#0b162c] px-4 py-2.5 font-semibold text-white hover:bg-slate-800"
              >
                {submittingReg ? 'Submitting...' : 'Submit for License Verification'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
