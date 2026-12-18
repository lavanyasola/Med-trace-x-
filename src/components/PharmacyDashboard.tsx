import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Edit3,
  PackageCheck,
  PackagePlus,
  QrCode,
  Search,
  ShieldAlert,
  ShoppingBag,
  Thermometer,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import type {
  AppUser,
  AuditLogItem,
  Distributor,
  Manufacturer,
  Medicine,
  OrderRecord,
  Pharmacy,
  ShipmentRecord,
} from '../types/matrix.ts';
import { ShopLiveAvailabilityPanel } from './ShopLiveAvailabilityPanel.tsx';

interface PharmacyDashboardProps {
  user: AppUser | null;
  onInspectBatch: (batchId: number) => void;
  onOpenScanner: () => void;
  onRequireSignIn: () => void;
  refreshSignal: number;
}

interface PharmacyInventoryRow {
  inventory: {
    id: number;
    stockQuantity: number;
    lowStockThreshold: number;
    unitPriceInr: number;
    isBlockedForSale: boolean;
    blockReason: string | null;
    isSampleData: boolean;
    updatedAt: string;
  };
  batch: {
    id: number;
    batchNumber: string;
    qrCode: string;
    manufacturingDate: string;
    expiryDate: string;
    purchaseDate: string;
    supplierName: string;
    storageMinC: number;
    storageMaxC: number;
    currentTempC: number | null;
    tempStatus: string;
    qualityCleared: boolean;
    isRecalled: boolean;
  };
  medicine: {
    id: number;
    brandName: string;
    genericName: string;
    strength: string;
    dosageForm: string;
    storageCategory: string;
  };
  manufacturer: { name: string };
  distributor: { name: string };
  expiryInfo: {
    daysRemaining: number;
    classification: string;
    isExpired: boolean;
    isExpiringSoon: boolean;
  };
}

interface PharmacyDashboardPayload {
  pharmacy: Pharmacy | null;
  allPharmacies: Pharmacy[];
  metrics: {
    totalMedicines: number;
    totalBatches: number;
    availableStock: number;
    expiringCount: number;
    expiredCount: number;
    tempCompliancePct: number;
    monitoredCount: number;
  };
  items: PharmacyInventoryRow[];
  recentSearches: Array<{
    id: number;
    query: string;
    locationFilter: string;
    resultCount: number;
    createdAt: string;
  }>;
  reservations: Array<{
    reservation: {
      id: number;
      reservationCode: string;
      patientName: string;
      patientPhone: string;
      quantity: number;
      status: string;
      createdAt: string;
    };
    brandName: string;
    batchNumber: string;
  }>;
  incomingShipments?: Array<{
    shipment: ShipmentRecord;
    batchNumber: string;
    brandName: string;
    genericName: string;
    expiryDate: string;
  }>;
  orders?: OrderRecord[];
  auditLogs: AuditLogItem[];
}

export function PharmacyDashboard({
  user,
  onInspectBatch,
  onOpenScanner,
  onRequireSignIn,
  refreshSignal,
}: PharmacyDashboardProps) {
  const [selectedPharmacyId, setSelectedPharmacyId] = useState<number | null>(
    user?.pharmacyId ?? null,
  );
  const [data, setData] = useState<PharmacyDashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<
    'inventory' | 'shipments' | 'reservations' | 'orders' | 'expiry' | 'searches'
  >('inventory');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Register Pharmacy modal state
  const [showRegisterModal, setShowRegisterModal] = useState(false);
  const [regName, setRegName] = useState('');
  const [regLicense, setRegLicense] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regAddress, setRegAddress] = useState('');
  const [regCity, setRegCity] = useState('');
  const [regState, setRegState] = useState('Karnataka');
  const [regPincode, setRegPincode] = useState('560001');
  const [regColdChain, setRegColdChain] = useState(true);
  const [reg24Hours, setReg24Hours] = useState(false);
  const [submittingReg, setSubmittingReg] = useState(false);

  // Receive shipment by QR state
  const [receiveQrCode, setReceiveQrCode] = useState('');
  const [receiveUnitPrice, setReceiveUnitPrice] = useState('145');
  const [receivingShipment, setReceivingShipment] = useState(false);

  // Add batch modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [medicinesList, setMedicinesList] = useState<Medicine[]>([]);
  const [distributorsList, setDistributorsList] = useState<Distributor[]>([]);
  const [manufacturersList, setManufacturersList] = useState<Manufacturer[]>([]);
  const [useNewMedicine, setUseNewMedicine] = useState(false);

  const [formMedId, setFormMedId] = useState<number>(0);
  const [newBrand, setNewBrand] = useState('');
  const [newGeneric, setNewGeneric] = useState('');
  const [newStrength, setNewStrength] = useState('500 mg');
  const [newDosageForm, setNewDosageForm] = useState('Tablet');
  const [newMfgId, setNewMfgId] = useState<number>(0);
  const [newTempMin, setNewTempMin] = useState('15');
  const [newTempMax, setNewTempMax] = useState('25');

  const [formDistId, setFormDistId] = useState<number>(0);
  const [batchNumber, setBatchNumber] = useState('');
  const [mfgDate, setMfgDate] = useState(new Date().toISOString().slice(0, 10));
  const [expDate, setExpDate] = useState(
    new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
  );
  const [purchaseDate, setPurchaseDate] = useState(new Date().toISOString().slice(0, 10));
  const [supplierName, setSupplierName] = useState('');
  const [stockQty, setStockQty] = useState('50');
  const [lowThreshold, setLowThreshold] = useState('15');
  const [unitPrice, setUnitPrice] = useState('145');
  const [initialTemp, setInitialTemp] = useState('');
  const [submittingAdd, setSubmittingAdd] = useState(false);

  // Edit modal
  const [editingRow, setEditingRow] = useState<PharmacyInventoryRow | null>(null);
  const [editQty, setEditQty] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [editThreshold, setEditThreshold] = useState('');

  const loadDashboard = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = selectedPharmacyId ? `?pharmacyId=${selectedPharmacyId}` : '';
      const res = await fetch(`/api/pharmacy/dashboard${qs}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load pharmacy console');
      setData(json);
      if (!selectedPharmacyId && json.pharmacy?.id) {
        setSelectedPharmacyId(json.pharmacy.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load pharmacy data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDashboard();
  }, [selectedPharmacyId, refreshSignal]);

  useEffect(() => {
    fetch('/api/catalog')
      .then((r) => r.json())
      .then((c) => {
        setMedicinesList(c.medicines ?? []);
        setDistributorsList(c.distributors ?? []);
        setManufacturersList(c.manufacturers ?? []);
        if (c.medicines?.[0]) setFormMedId(c.medicines[0].id);
        if (c.distributors?.[0]) {
          setFormDistId(c.distributors[0].id);
          setSupplierName(c.distributors[0].name);
        }
        if (c.manufacturers?.[0]) setNewMfgId(c.manufacturers[0].id);
      })
      .catch(() => {});
  }, []);

  const ensurePharmacistAuth = () => {
    if (!user) {
      onRequireSignIn();
      return false;
    }
    if (!['pharmacy', 'admin'].includes(user.role)) {
      setError('Switch your workspace role to Pharmacist or Super Admin in the top bar to modify inventory.');
      return false;
    }
    return true;
  };

  const handleAddBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ensurePharmacistAuth() || !data?.pharmacy) return;
    setSubmittingAdd(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/pharmacy/inventory', {
        method: 'POST',
        body: JSON.stringify({
          pharmacyId: data.pharmacy.id,
          medicineId: useNewMedicine ? undefined : formMedId,
          newMedicine: useNewMedicine
            ? {
                brandName: newBrand,
                genericName: newGeneric,
                composition: `${newGeneric} ${newStrength}`,
                dosageForm: newDosageForm,
                strength: newStrength,
                manufacturerId: newMfgId,
                storageCategory:
                  Number(newTempMax) <= 8 ? 'Cold Chain 2–8°C' : 'Controlled Room 15–25°C',
                tempMinC: Number(newTempMin),
                tempMaxC: Number(newTempMax),
                requiresPrescription: true,
              }
            : undefined,
          distributorId: formDistId,
          batchNumber,
          manufacturingDate: mfgDate,
          expiryDate: expDate,
          purchaseDate,
          supplierName,
          stockQuantity: Number(stockQty),
          lowStockThreshold: Number(lowThreshold),
          unitPriceInr: Number(unitPrice),
          initialTempC: initialTemp.trim() === '' ? null : Number(initialTemp),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to add batch');
      setShowAddModal(false);
      setBatchNumber('');
      setInitialTemp('');
      setNotice(`Batch ${json.batch.batchNumber} recorded into centralized PostgreSQL ledger.`);
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add inventory batch.');
    } finally {
      setSubmittingAdd(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRow || !ensurePharmacistAuth()) return;
    try {
      const res = await authFetch(`/api/pharmacy/inventory/${editingRow.inventory.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          stockQuantity: Number(editQty),
          unitPriceInr: Number(editPrice),
          lowStockThreshold: Number(editThreshold),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Update failed');
      setEditingRow(null);
      setNotice(`Updated stock for batch ${editingRow.batch.batchNumber}.`);
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update stock.');
    }
  };

  const handleDeleteRow = async (row: PharmacyInventoryRow) => {
    if (!ensurePharmacistAuth()) return;
    try {
      const res = await authFetch(`/api/pharmacy/inventory/${row.inventory.id}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const json = await res.json();
        throw new Error(json.error || 'Delete failed');
      }
      setNotice(
        `Inventory record for ${row.medicine.brandName} (${row.batch.batchNumber}) archived with audit history.`,
      );
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const handleReservationStatus = async (resId: number, status: string) => {
    if (!ensurePharmacistAuth()) return;
    try {
      const res = await authFetch(`/api/pharmacy/reservations/${resId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      if (!res.ok) {
        const json = await res.json();
        throw new Error(json.error || 'Status update failed');
      }
      setNotice(`Reservation updated to ${status}.`);
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update reservation.');
    }
  };

  const handleOrderStatus = async (orderId: number, status: string) => {
    if (!ensurePharmacistAuth()) return;
    try {
      const res = await authFetch(`/api/pharmacy/orders/${orderId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Order status update failed');
      setNotice(`Patient order updated to ${status}.`);
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update order status.');
    }
  };

  const handleReceiveShipmentByQr = async (codeOrShipment: {
    code?: string;
    shipmentId?: number;
  }) => {
    if (!ensurePharmacistAuth() || !data?.pharmacy) return;
    setReceivingShipment(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/pharmacy/shipments/receive-scan', {
        method: 'POST',
        body: JSON.stringify({
          pharmacyId: data.pharmacy.id,
          code: codeOrShipment.code || '',
          shipmentId: codeOrShipment.shipmentId,
          unitPriceInr: Number(receiveUnitPrice) || 120,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Shipment verification failed');
      setReceiveQrCode('');
      setNotice(
        `Shipment ${json.shipment.shipmentCode} QR verified and ${json.shipment.quantity} units stocked into ${data.pharmacy.name}.`,
      );
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not receive shipment.');
    } finally {
      setReceivingShipment(false);
    }
  };

  const handleRegisterPharmacy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequireSignIn();
      return;
    }
    setSubmittingReg(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/pharmacy/register', {
        method: 'POST',
        body: JSON.stringify({
          name: regName,
          licenseNumber: regLicense,
          phone: regPhone,
          address: regAddress,
          city: regCity,
          state: regState,
          pincode: regPincode,
          coldStorageCertified: regColdChain,
          is24Hours: reg24Hours,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Pharmacy registration failed');
      setShowRegisterModal(false);
      setRegName('');
      setRegLicense('');
      setRegAddress('');
      setSelectedPharmacyId(json.pharmacy.id);
      setNotice(
        `Registered ${json.pharmacy.name} (${json.pharmacy.licenseNumber}) — submitted for Super Admin license verification.`,
      );
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not register pharmacy.');
    } finally {
      setSubmittingReg(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Controls */}
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-6 md:flex-row md:items-center md:justify-between">
        <div>
          <div className="text-xs font-medium text-cyan-700">
            Pharmacy Operations & Cold-Chain Compliance
          </div>
          <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-slate-900">
            {data?.pharmacy?.name ?? 'Pharmacy Inventory Console'}
          </h1>
          {data?.pharmacy && (
            <div className="mt-1 text-xs text-slate-500">
              License <span className="font-mono-tabular">{data.pharmacy.licenseNumber}</span>
              <span className="mx-1.5">·</span>
              <span
                className={
                  data.pharmacy.verificationStatus === 'verified'
                    ? 'font-semibold text-emerald-700'
                    : 'font-semibold text-amber-700'
                }
              >
                {data.pharmacy.verificationStatus === 'verified'
                  ? 'Verified License'
                  : 'Verification Pending'}
              </span>
              <span className="mx-1.5">·</span>
              <span>
                {data.pharmacy.city}, {data.pharmacy.state}
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {data?.allPharmacies && (
            <select
              value={selectedPharmacyId ?? ''}
              onChange={(e) => setSelectedPharmacyId(Number(e.target.value))}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800"
            >
              {data.allPharmacies.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => {
              if (!user) {
                onRequireSignIn();
                return;
              }
              setShowRegisterModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
          >
            <Building2 className="h-4 w-4 text-cyan-700" />
            Register Pharmacy
          </button>
          <button
            type="button"
            onClick={onOpenScanner}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
          >
            <QrCode className="h-4 w-4 text-cyan-700" />
            Scan QR / Barcode
          </button>
          <button
            type="button"
            onClick={() => {
              if (ensurePharmacistAuth()) setShowAddModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0b162c] px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
          >
            <PackagePlus className="h-4 w-4" />
            Add Medicine Batch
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

      {/* Live Pharmacy Shop Medicine Availability Portal */}
      <ShopLiveAvailabilityPanel
        user={user}
        onRequireSignIn={onRequireSignIn}
        refreshSignal={refreshSignal}
      />

      {/* 6-Metric KPI Strip */}
      {data && (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Total Medicines</div>
            <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">
              {data.metrics.totalMedicines}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Active Batches</div>
            <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">
              {data.metrics.totalBatches}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Available Units</div>
            <div className="mt-1 font-mono-tabular text-2xl font-bold text-cyan-700">
              {data.metrics.availableStock}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Expiring (≤90d)</div>
            <div className="mt-1 font-mono-tabular text-2xl font-bold text-amber-600">
              {data.metrics.expiringCount}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Expired (Locked)</div>
            <div className="mt-1 font-mono-tabular text-2xl font-bold text-red-600">
              {data.metrics.expiredCount}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Temp Compliance</div>
            <div className="mt-1 font-mono-tabular text-2xl font-bold text-emerald-700">
              {data.metrics.monitoredCount > 0 ? `${data.metrics.tempCompliancePct}%` : 'N/A'}
            </div>
          </div>
        </div>
      )}

      {/* Workspace Segmented Tabs */}
      <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-200/70 p-1 w-fit">
        {(
          [
            ['inventory', 'Batch Inventory'],
            [
              'shipments',
              `Incoming Shipments (${
                (data?.incomingShipments ?? []).filter((s) => s.shipment.status !== 'Delivered')
                  .length
              })`,
            ],
            ['reservations', `Reservations (${data?.reservations.length ?? 0})`],
            ['orders', `Patient Orders (${data?.orders?.length ?? 0})`],
            ['expiry', 'Expiry Report'],
            ['searches', 'Customer Search Demand'],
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

      {loading ? (
        <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white" />
      ) : (
        data && (
          <>
            {activeTab === 'inventory' && (
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Medicine & Source</th>
                      <th className="px-4 py-3 font-semibold">Batch & Purchase</th>
                      <th className="px-4 py-3 font-semibold">Expiry Status</th>
                      <th className="px-4 py-3 font-semibold">Temperature</th>
                      <th className="px-4 py-3 font-semibold text-right">Stock</th>
                      <th className="px-4 py-3 font-semibold text-right">MRP (₹)</th>
                      <th className="px-4 py-3 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.items.map((row) => {
                      const blocked =
                        row.inventory.isBlockedForSale ||
                        row.expiryInfo.isExpired ||
                        row.batch.isRecalled;
                      return (
                        <tr key={row.inventory.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3">
                            <div className="font-semibold text-slate-900">
                              {row.medicine.brandName} ({row.medicine.strength})
                            </div>
                            <div className="text-slate-500">
                              {row.medicine.genericName} ·{' '}
                              {row.inventory.isSampleData ? 'Demo' : 'Live Entry'}
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono-tabular">
                            <div className="font-semibold text-slate-900">
                              {row.batch.batchNumber}
                            </div>
                            <div className="text-slate-500">
                              Bought {row.batch.purchaseDate} · {row.batch.supplierName}
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono-tabular">
                            <div
                              className={`font-semibold ${
                                row.expiryInfo.isExpired
                                  ? 'text-red-700'
                                  : row.expiryInfo.isExpiringSoon
                                    ? 'text-amber-700'
                                    : 'text-slate-800'
                              }`}
                            >
                              {row.batch.expiryDate}
                            </div>
                            <div className="text-slate-500">{row.expiryInfo.classification}</div>
                          </td>
                          <td className="px-4 py-3 font-mono-tabular">
                            <div
                              className={`flex items-center gap-1 font-semibold ${
                                row.batch.tempStatus === 'Normal'
                                  ? 'text-emerald-700'
                                  : row.batch.tempStatus === 'Warning'
                                    ? 'text-amber-700'
                                    : row.batch.tempStatus === 'Out of Range'
                                      ? 'text-red-700'
                                      : 'text-slate-500'
                              }`}
                            >
                              <Thermometer className="h-3.5 w-3.5" />
                              <span>
                                {row.batch.currentTempC !== null
                                  ? `${row.batch.currentTempC}°C`
                                  : 'N/A'}
                              </span>
                              <span>· {row.batch.tempStatus}</span>
                            </div>
                            <div className="text-slate-500">
                              Req {row.batch.storageMinC}–{row.batch.storageMaxC}°C
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right font-mono-tabular">
                            <div className="font-semibold text-slate-900">
                              {row.inventory.stockQuantity}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {blocked
                                ? 'Blocked'
                                : row.inventory.stockQuantity <= row.inventory.lowStockThreshold
                                  ? 'Low Stock'
                                  : 'Available'}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right font-mono-tabular text-slate-900">
                            ₹{row.inventory.unitPriceInr.toFixed(2)}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => onInspectBatch(row.batch.id)}
                                className="rounded-md border border-cyan-200 bg-cyan-50 px-2.5 py-1 text-xs font-semibold text-cyan-800 hover:bg-cyan-100"
                              >
                                Trace / Temp
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (!ensurePharmacistAuth()) return;
                                  setEditingRow(row);
                                  setEditQty(String(row.inventory.stockQuantity));
                                  setEditPrice(String(row.inventory.unitPriceInr));
                                  setEditThreshold(String(row.inventory.lowStockThreshold));
                                }}
                                className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100"
                                title="Edit stock"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteRow(row)}
                                className="rounded-md border border-slate-200 p-1.5 text-red-600 hover:bg-red-50"
                                title="Archive with audit log"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {activeTab === 'expiry' && (
              <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Smart Expiry Management Report (90 / 60 / 30 / 7 Days & Expired)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Expired batches are automatically blocked from patient discovery and counter
                    dispensing.
                  </p>
                </div>
                <div className="divide-y divide-slate-100">
                  {data.items
                    .slice()
                    .sort((a, b) => a.expiryInfo.daysRemaining - b.expiryInfo.daysRemaining)
                    .map((row) => (
                      <div
                        key={row.inventory.id}
                        className="flex flex-wrap items-center justify-between gap-4 py-3 text-xs"
                      >
                        <div>
                          <div className="font-semibold text-slate-900">
                            {row.medicine.brandName} · Batch{' '}
                            <span className="font-mono-tabular">{row.batch.batchNumber}</span>
                          </div>
                          <div className="text-slate-500">
                            {row.inventory.stockQuantity} units · Expiry{' '}
                            <span className="font-mono-tabular">{row.batch.expiryDate}</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <span
                            className={`inline-flex items-center gap-1 font-semibold ${
                              row.expiryInfo.isExpired
                                ? 'text-red-700'
                                : row.expiryInfo.isExpiringSoon
                                  ? 'text-amber-700'
                                  : 'text-emerald-700'
                            }`}
                          >
                            {row.expiryInfo.isExpired ? (
                              <ShieldAlert className="h-4 w-4" />
                            ) : row.expiryInfo.isExpiringSoon ? (
                              <AlertTriangle className="h-4 w-4" />
                            ) : null}
                            {row.expiryInfo.classification} ({row.expiryInfo.daysRemaining}d)
                          </span>
                          <button
                            type="button"
                            onClick={() => onInspectBatch(row.batch.id)}
                            className="rounded-md border border-slate-200 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                          >
                            Inspect
                          </button>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            )}

            {activeTab === 'shipments' && (
              <div className="space-y-4">
                {/* Receive Incoming Shipment by QR Code */}
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
                        <Truck className="h-4 w-4 text-cyan-700" />
                        Receive Distributor Shipment via QR Scan
                      </h2>
                      <p className="text-xs text-slate-500">
                        Verify batch QR or shipment code on arrival to add stock and log the
                        Pharmacy stage in the immutable chain of custody.
                      </p>
                    </div>
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleReceiveShipmentByQr({ code: receiveQrCode });
                    }}
                    className="mt-4 flex flex-wrap gap-2 text-xs"
                  >
                    <input
                      type="text"
                      required
                      value={receiveQrCode}
                      onChange={(e) => setReceiveQrCode(e.target.value)}
                      placeholder="Enter QR Code, Shipment ID (SHP-DST-...), or Batch #"
                      className="min-w-[240px] flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                    />
                    <input
                      type="number"
                      step="0.5"
                      min={1}
                      value={receiveUnitPrice}
                      onChange={(e) => setReceiveUnitPrice(e.target.value)}
                      placeholder="MRP ₹"
                      className="w-28 rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                    />
                    <button
                      type="submit"
                      disabled={receivingShipment}
                      className="rounded-lg bg-[#0b162c] px-4 py-2 font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
                    >
                      {receivingShipment ? 'Verifying...' : 'Verify QR & Stock In'}
                    </button>
                  </form>
                </div>

                {/* Incoming Shipments List */}
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h3 className="text-sm font-bold text-slate-900">
                    Distributor Shipments to {data.pharmacy?.name}
                  </h3>
                  {(data.incomingShipments ?? []).length === 0 ? (
                    <p className="mt-3 text-xs text-slate-500">
                      No incoming distributor shipments assigned to this pharmacy yet.
                    </p>
                  ) : (
                    <div className="mt-3 divide-y divide-slate-100">
                      {(data.incomingShipments ?? []).map((item) => (
                        <div
                          key={item.shipment.id}
                          className="flex flex-wrap items-center justify-between gap-4 py-3 text-xs"
                        >
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-mono-tabular font-bold text-cyan-800">
                                {item.shipment.shipmentCode}
                              </span>
                              <span
                                className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                                  item.shipment.status === 'Delivered'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {item.shipment.status}
                              </span>
                            </div>
                            <div className="mt-0.5 font-semibold text-slate-900">
                              {item.brandName} · Batch {item.batchNumber} ({item.shipment.quantity}{' '}
                              units)
                            </div>
                            <div className="text-slate-500">
                              From {item.shipment.fromEntity} · QR {item.shipment.qrCode} · Exp{' '}
                              {item.expiryDate}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            {item.shipment.status !== 'Delivered' ? (
                              <button
                                type="button"
                                disabled={receivingShipment}
                                onClick={() =>
                                  void handleReceiveShipmentByQr({ shipmentId: item.shipment.id })
                                }
                                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Verify QR & Receive
                              </button>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                                <PackageCheck className="h-3.5 w-3.5" />
                                Stocked
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'reservations' && (
              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <h2 className="text-base font-bold text-slate-900">Patient Pickup Reservations</h2>
                {data.reservations.length === 0 ? (
                  <p className="mt-3 text-xs text-slate-500">
                    No active patient reservations for this pharmacy branch yet.
                  </p>
                ) : (
                  <div className="mt-4 divide-y divide-slate-100">
                    {data.reservations.map((r) => (
                      <div
                        key={r.reservation.id}
                        className="flex flex-wrap items-center justify-between gap-4 py-3 text-xs"
                      >
                        <div>
                          <div className="font-semibold text-slate-900">
                            <span className="font-mono-tabular text-cyan-800">
                              {r.reservation.reservationCode}
                            </span>{' '}
                            · {r.brandName} ({r.reservation.quantity} units)
                          </div>
                          <div className="text-slate-500">
                            {r.reservation.patientName} · {r.reservation.patientPhone} · Batch{' '}
                            {r.batchNumber}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded px-2 py-0.5 font-bold ${
                              r.reservation.status === 'Completed'
                                ? 'bg-emerald-100 text-emerald-800'
                                : r.reservation.status === 'Cancelled'
                                  ? 'bg-red-100 text-red-700'
                                  : r.reservation.status === 'Ready for Pickup'
                                    ? 'bg-cyan-100 text-cyan-800'
                                    : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {r.reservation.status}
                          </span>
                          {r.reservation.status === 'Pending' && (
                            <button
                              type="button"
                              onClick={() => handleReservationStatus(r.reservation.id, 'Confirmed')}
                              className="rounded-lg border border-cyan-300 bg-cyan-50 px-2.5 py-1.5 font-semibold text-cyan-900 hover:bg-cyan-100"
                            >
                              Accept
                            </button>
                          )}
                          {['Pending', 'Confirmed'].includes(r.reservation.status) && (
                            <button
                              type="button"
                              onClick={() =>
                                handleReservationStatus(r.reservation.id, 'Ready for Pickup')
                              }
                              className="rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 font-semibold text-emerald-800 hover:bg-emerald-100"
                            >
                              Ready for Pickup
                            </button>
                          )}
                          {!['Completed', 'Cancelled'].includes(r.reservation.status) && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  handleReservationStatus(r.reservation.id, 'Completed')
                                }
                                className="rounded-lg bg-[#0b162c] px-3 py-1.5 font-semibold text-white hover:bg-slate-800"
                              >
                                Mark Dispensed
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  handleReservationStatus(r.reservation.id, 'Cancelled')
                                }
                                className="rounded-lg border border-red-200 px-2.5 py-1.5 font-semibold text-red-700 hover:bg-red-50"
                              >
                                Reject
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'orders' && (
              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
                  <ShoppingBag className="h-4 w-4 text-cyan-700" />
                  Patient Cart Orders & Pickup Queue
                </h2>
                {(data.orders ?? []).length === 0 ? (
                  <p className="mt-3 text-xs text-slate-500">
                    No patient cart orders placed at this pharmacy branch yet.
                  </p>
                ) : (
                  <div className="mt-4 divide-y divide-slate-100">
                    {(data.orders ?? []).map((ord) => (
                      <div
                        key={ord.id}
                        className="flex flex-wrap items-start justify-between gap-4 py-4 text-xs"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-mono-tabular font-bold text-cyan-800">
                              {ord.orderCode}
                            </span>
                            <span className="font-mono-tabular font-bold text-slate-900">
                              ₹{ord.totalAmountInr.toFixed(2)}
                            </span>
                          </div>
                          <div className="font-semibold text-slate-800">
                            {ord.patientName} · {ord.patientPhone}
                          </div>
                          <div className="text-slate-500">{ord.deliveryAddress}</div>
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            {ord.items.map((it) => (
                              <span
                                key={it.id}
                                className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono-tabular text-[11px] text-slate-700"
                              >
                                {it.medicineName} × {it.quantity} ({it.batchNumber})
                              </span>
                            ))}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-slate-100 px-2.5 py-1 font-bold text-slate-800">
                            {ord.status}
                          </span>
                          {ord.status === 'Placed' && (
                            <button
                              type="button"
                              onClick={() => void handleOrderStatus(ord.id, 'Confirmed')}
                              className="rounded-lg border border-cyan-300 bg-cyan-50 px-2.5 py-1.5 font-semibold text-cyan-900 hover:bg-cyan-100"
                            >
                              Confirm
                            </button>
                          )}
                          {['Placed', 'Confirmed'].includes(ord.status) && (
                            <button
                              type="button"
                              onClick={() => void handleOrderStatus(ord.id, 'Ready for Pickup')}
                              className="rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 font-semibold text-emerald-800 hover:bg-emerald-100"
                            >
                              Ready for Pickup
                            </button>
                          )}
                          {!['Completed', 'Cancelled'].includes(ord.status) && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleOrderStatus(ord.id, 'Completed')}
                                className="rounded-lg bg-[#0b162c] px-3 py-1.5 font-semibold text-white hover:bg-slate-800"
                              >
                                Complete Dispense
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleOrderStatus(ord.id, 'Cancelled')}
                                className="rounded-lg border border-red-200 px-2.5 py-1.5 font-semibold text-red-700 hover:bg-red-50"
                              >
                                Cancel
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'searches' && (
              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <h2 className="text-base font-bold text-slate-900">
                  Recent Customer Medicine Searches
                </h2>
                <p className="text-xs text-slate-500">
                  Anonymized demand signals across MedTraceX patient searches.
                </p>
                {data.recentSearches.length === 0 ? (
                  <div className="mt-4 flex items-center gap-2 text-xs text-slate-500">
                    <Search className="h-4 w-4" />
                    <span>Customer search terms will appear here as patients search.</span>
                  </div>
                ) : (
                  <div className="mt-4 divide-y divide-slate-100">
                    {data.recentSearches.map((s) => (
                      <div key={s.id} className="flex items-center justify-between py-2.5 text-xs">
                        <div>
                          <span className="font-semibold text-slate-900">"{s.query}"</span>
                          <span className="mx-2 text-slate-300">·</span>
                          <span className="text-slate-500">City filter: {s.locationFilter}</span>
                        </div>
                        <div className="font-mono-tabular text-slate-600">
                          {s.resultCount} matches
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )
      )}

      {/* Add Medicine Batch Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between">
              <div>
                <div className="text-xs font-medium text-cyan-700">Batch Intake & Traceability</div>
                <h3 className="mt-0.5 text-lg font-bold text-slate-900">
                  Add Medicine Batch to Inventory
                </h3>
              </div>
              <button
                onClick={() => setShowAddModal(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleAddBatch} className="mt-4 space-y-3 text-xs">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setUseNewMedicine(false)}
                  className={`rounded-md px-3 py-1.5 font-semibold ${
                    !useNewMedicine ? 'bg-[#0b162c] text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  Existing Catalog Medicine
                </button>
                <button
                  type="button"
                  onClick={() => setUseNewMedicine(true)}
                  className={`rounded-md px-3 py-1.5 font-semibold ${
                    useNewMedicine ? 'bg-[#0b162c] text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  Register New Medicine
                </button>
              </div>

              {!useNewMedicine ? (
                <div>
                  <label className="block font-medium text-slate-700">Medicine</label>
                  <select
                    value={formMedId}
                    onChange={(e) => setFormMedId(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    {medicinesList.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.brandName} ({m.genericName} · {m.tempMinC}–{m.tempMaxC}°C)
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div>
                    <label className="block font-medium text-slate-700">Brand Name</label>
                    <input
                      type="text"
                      required
                      value={newBrand}
                      onChange={(e) => setNewBrand(e.target.value)}
                      placeholder="e.g. Mixtard 30"
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700">Generic Name</label>
                    <input
                      type="text"
                      required
                      value={newGeneric}
                      onChange={(e) => setNewGeneric(e.target.value)}
                      placeholder="e.g. Human Insulin"
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700">Strength</label>
                    <input
                      type="text"
                      required
                      value={newStrength}
                      onChange={(e) => setNewStrength(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700">Manufacturer</label>
                    <select
                      value={newMfgId}
                      onChange={(e) => setNewMfgId(Number(e.target.value))}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                    >
                      {manufacturersList.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700">Min Temp (°C)</label>
                    <input
                      type="number"
                      step="0.1"
                      value={newTempMin}
                      onChange={(e) => setNewTempMin(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700">Max Temp (°C)</label>
                    <input
                      type="number"
                      step="0.1"
                      value={newTempMax}
                      onChange={(e) => setNewTempMax(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700">Batch Number (Unique)</label>
                  <input
                    type="text"
                    required
                    value={batchNumber}
                    onChange={(e) => setBatchNumber(e.target.value)}
                    placeholder="e.g. BCN-2026-881"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular uppercase"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">Distributor</label>
                  <select
                    value={formDistId}
                    onChange={(e) => {
                      const id = Number(e.target.value);
                      setFormDistId(id);
                      const d = distributorsList.find((x) => x.id === id);
                      if (d) setSupplierName(d.name);
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    {distributorsList.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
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
                <div>
                  <label className="block font-medium text-slate-700">Purchase Date</label>
                  <input
                    type="date"
                    required
                    value={purchaseDate}
                    onChange={(e) => setPurchaseDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono-tabular"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <label className="block font-medium text-slate-700">Stock Qty</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={stockQty}
                    onChange={(e) => setStockQty(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">Low Alert Qty</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={lowThreshold}
                    onChange={(e) => setLowThreshold(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">MRP (₹)</label>
                  <input
                    type="number"
                    step="0.5"
                    min={0}
                    required
                    value={unitPrice}
                    onChange={(e) => setUnitPrice(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">Intake Temp (°C)</label>
                  <input
                    type="number"
                    step="0.1"
                    value={initialTemp}
                    onChange={(e) => setInitialTemp(e.target.value)}
                    placeholder="Optional"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono-tabular"
                  />
                </div>
              </div>

              <div className="flex gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="flex-1 rounded-lg border border-slate-200 px-4 py-2 font-semibold text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingAdd}
                  className="flex-1 rounded-lg bg-[#0b162c] px-4 py-2 font-semibold text-white hover:bg-slate-800"
                >
                  {submittingAdd ? 'Saving Batch...' : 'Register Batch & Stock'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Register Pharmacy Modal */}
      {showRegisterModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between">
              <div>
                <div className="text-xs font-medium text-cyan-700">Pharmacy Onboarding</div>
                <h3 className="mt-0.5 text-lg font-bold text-slate-900">
                  Register Pharmacy & Drug License
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowRegisterModal(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleRegisterPharmacy} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700">Pharmacy Name</label>
                <input
                  type="text"
                  required
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  placeholder="e.g. Sri Sai Medicals"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700">Drug License Number</label>
                  <input
                    type="text"
                    required
                    value={regLicense}
                    onChange={(e) => setRegLicense(e.target.value)}
                    placeholder="KA-BLR-2026-8812"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular uppercase"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">Phone Number</label>
                  <input
                    type="tel"
                    required
                    value={regPhone}
                    onChange={(e) => setRegPhone(e.target.value)}
                    placeholder="+91 98..."
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700">Street Address</label>
                <input
                  type="text"
                  required
                  value={regAddress}
                  onChange={(e) => setRegAddress(e.target.value)}
                  placeholder="Shop 4, Main Road..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-slate-700">City / Town</label>
                  <input
                    type="text"
                    required
                    value={regCity}
                    onChange={(e) => setRegCity(e.target.value)}
                    placeholder="Ballari"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">State</label>
                  <input
                    type="text"
                    required
                    value={regState}
                    onChange={(e) => setRegState(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">PIN Code</label>
                  <input
                    type="text"
                    required
                    value={regPincode}
                    onChange={(e) => setRegPincode(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-4 pt-1">
                <label className="flex items-center gap-2 font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={regColdChain}
                    onChange={(e) => setRegColdChain(e.target.checked)}
                  />
                  Cold-Chain 2–8°C Refrigerator Certified
                </label>
                <label className="flex items-center gap-2 font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={reg24Hours}
                    onChange={(e) => setReg24Hours(e.target.checked)}
                  />
                  Open 24 Hours
                </label>
              </div>
              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowRegisterModal(false)}
                  className="flex-1 rounded-lg border border-slate-200 px-4 py-2 font-semibold text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingReg}
                  className="flex-1 rounded-lg bg-[#0b162c] px-4 py-2 font-semibold text-white hover:bg-slate-800"
                >
                  {submittingReg ? 'Submitting...' : 'Register for Verification'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Stock Modal */}
      {editingRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <h3 className="text-base font-bold text-slate-900">
              Update Stock · {editingRow.medicine.brandName}
            </h3>
            <p className="text-xs text-slate-500 font-mono-tabular">
              Batch {editingRow.batch.batchNumber}
            </p>
            <form onSubmit={handleSaveEdit} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700">Stock Quantity</label>
                <input
                  type="number"
                  min={0}
                  required
                  value={editQty}
                  onChange={(e) => setEditQty(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700">Low-Stock Threshold</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={editThreshold}
                  onChange={(e) => setEditThreshold(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700">Unit Price (₹)</label>
                <input
                  type="number"
                  step="0.5"
                  min={0}
                  required
                  value={editPrice}
                  onChange={(e) => setEditPrice(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                />
              </div>
              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingRow(null)}
                  className="flex-1 rounded-lg border border-slate-200 px-3 py-2 font-semibold text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 rounded-lg bg-[#0b162c] px-3 py-2 font-semibold text-white"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
