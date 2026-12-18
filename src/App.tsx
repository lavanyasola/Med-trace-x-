import { useEffect, useState, type ReactNode } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { onAuthStateChanged } from 'firebase/auth';
import {
  AlertTriangle,
  Bell,
  BookmarkCheck,
  Building2,
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  Factory,
  LogIn,
  LogOut,
  Menu,
  Minus,
  Plus,
  QrCode,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShoppingCart,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import { auth, authFetch, logOut, signInWithGoogle } from './lib/firebase.ts';
import type { UserRole } from './lib/domain.ts';
import type {
  AlertItem,
  AppUser,
  CartItem,
  DiscoveryResult,
  OrderRecord,
  SavedMedicineItem,
} from './types/matrix.ts';
import { AdminDashboard } from './components/AdminDashboard.tsx';
import { AlertsPanel } from './components/AlertsPanel.tsx';
import { DistributorDashboard } from './components/DistributorDashboard.tsx';
import { ManufacturerDashboard } from './components/ManufacturerDashboard.tsx';
import { PatientDashboard } from './components/PatientDashboard.tsx';
import { PharmacyDashboard } from './components/PharmacyDashboard.tsx';
import { QrScannerModal } from './components/QrScannerModal.tsx';
import { TraceabilityModal } from './components/TraceabilityModal.tsx';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton.tsx';

type NavSection =
  | 'discovery'
  | 'orders'
  | 'saved'
  | 'manufacturer'
  | 'distributor'
  | 'pharmacy'
  | 'admin'
  | 'alerts';

interface MyReservationRow {
  reservation: {
    id: number;
    reservationCode: string;
    quantity: number;
    status: string;
    createdAt: string;
  };
  pharmacyName: string;
  pharmacyAddress: string;
  pharmacyPhone: string;
  brandName: string;
  genericName: string;
  batchNumber: string;
}

interface ReportPrefill {
  batchId?: number | null;
  batchNumber?: string;
  qrCode?: string;
  medicineName?: string;
  pharmacyName?: string;
  reason?: string;
}

const ENV_MAPS_KEY = (
  (import.meta.env['VITE_GOOGLE_MAPS_API_KEY'] as string | undefined) ?? ''
).trim();

const CART_STORAGE_KEY = 'medtracex_cart_v1';

function MapsProviderGate({
  apiKey,
  children,
}: {
  apiKey: string;
  children: ReactNode;
}) {
  if (!apiKey) {
    return <>{children}</>;
  }
  return (
    <APIProvider
      apiKey={apiKey}
      libraries={['marker', 'places']}
      language="en"
      region="IN"
    >
      {children}
    </APIProvider>
  );
}

export default function App() {
  const [section, setSection] = useState<NavSection>('discovery');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mapsApiKey, setMapsApiKey] = useState(ENV_MAPS_KEY);
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  const [user, setUser] = useState<AppUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);

  const [largeTextMode, setLargeTextMode] = useState(false);
  const [inspectBatchId, setInspectBatchId] = useState<number | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [myReservations, setMyReservations] = useState<MyReservationRow[]>([]);
  const [myOrders, setMyOrders] = useState<OrderRecord[]>([]);
  const [savedMedicines, setSavedMedicines] = useState<SavedMedicineItem[]>([]);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [wsConnected, setWsConnected] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Shopping Cart Drawer
  const [cart, setCart] = useState<CartItem[]>(() => {
    try {
      const raw = localStorage.getItem(CART_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as CartItem[]) : [];
    } catch {
      return [];
    }
  });
  const [cartOpen, setCartOpen] = useState(false);
  const [checkoutName, setCheckoutName] = useState('');
  const [checkoutPhone, setCheckoutPhone] = useState('');
  const [checkoutAddress, setCheckoutAddress] = useState('Self Pickup at Pharmacy Counter');
  const [checkoutNotes, setCheckoutNotes] = useState('');
  const [placingOrder, setPlacingOrder] = useState(false);
  const [cartError, setCartError] = useState<string | null>(null);

  // Saved Medicine Reminder form
  const [newSavedMedName, setNewSavedMedName] = useState('');
  const [newSavedGeneric, setNewSavedGeneric] = useState('');
  const [newSavedLabel, setNewSavedLabel] = useState('Refill / Pickup Reminder');
  const [newSavedTime, setNewSavedTime] = useState('09:00');
  const [newSavedRefillDate, setNewSavedRefillDate] = useState('');
  const [savingMed, setSavingMed] = useState(false);

  // Suspicious Report Modal
  const [reportOpen, setReportOpen] = useState(false);
  const [reportBatchId, setReportBatchId] = useState<number | null>(null);
  const [reportBatchNum, setReportBatchNum] = useState('');
  const [reportQrCode, setReportQrCode] = useState('');
  const [reportMedName, setReportMedName] = useState('');
  const [reportPharmacyName, setReportPharmacyName] = useState('');
  const [reportLocation, setReportLocation] = useState('');
  const [reportReason, setReportReason] = useState('Suspected Counterfeit / Tampered Seal');
  const [reportDetails, setReportDetails] = useState('');
  const [submittingReport, setSubmittingReport] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
    } catch {
      // Ignore storage failure
    }
  }, [cart]);

  useEffect(() => {
    if (user?.fullName && !checkoutName) setCheckoutName(user.fullName);
    if (user?.phone && !checkoutPhone) setCheckoutPhone(user.phone);
  }, [user]);

  useEffect(() => {
    const onQuota = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuota);
  }, []);

  useEffect(() => {
    if (mapsApiKey) return;
    fetch('/api/maps/config')
      .then((r) => r.json())
      .then((d: { apiKey?: string }) => {
        if (d.apiKey) setMapsApiKey(d.apiKey);
      })
      .catch(() => {});
  }, [mapsApiKey]);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 4500);
  };

  const loadAlerts = async () => {
    try {
      const res = await fetch('/api/alerts');
      const json = await res.json();
      if (res.ok) setAlerts(json.alerts ?? []);
    } catch {
      // Ignore transient alert error
    }
  };

  const loadPatientRecords = async () => {
    if (!auth.currentUser) {
      setMyReservations([]);
      setMyOrders([]);
      setSavedMedicines([]);
      return;
    }
    try {
      const [resvRes, ordRes, savedRes] = await Promise.all([
        authFetch('/api/reservations/mine'),
        authFetch('/api/orders/mine'),
        authFetch('/api/saved-medicines'),
      ]);
      if (resvRes.ok) {
        const j = await resvRes.json();
        setMyReservations(j.reservations ?? []);
      }
      if (ordRes.ok) {
        const j = await ordRes.json();
        setMyOrders(j.orders ?? []);
      }
      if (savedRes.ok) {
        const j = await savedRes.json();
        setSavedMedicines(j.savedMedicines ?? []);
      }
    } catch {
      // Ignore
    }
  };

  useEffect(() => {
    loadAlerts();
    if (auth.currentUser) {
      loadPatientRecords();
    }
  }, [refreshSignal]);

  // Firebase Auth listener -> sync PostgreSQL user
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser) {
        setUser(null);
        setMyReservations([]);
        setMyOrders([]);
        setSavedMedicines([]);
        setAuthReady(true);
        return;
      }
      try {
        const res = await authFetch('/api/auth/me');
        const json = await res.json();
        if (res.ok && json.user) {
          setUser(json.user);
          await loadPatientRecords();
        }
      } catch (err) {
        console.error('Failed to sync user:', err);
      } finally {
        setAuthReady(true);
      }
    });
    return () => unsub();
  }, []);

  // Real-time WebSocket client
  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onopen = () => setWsConnected(true);
      ws.onclose = () => {
        setWsConnected(false);
        reconnectTimer = setTimeout(connect, 3500);
      };
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type && msg.type !== 'connection:established') {
            setRefreshSignal((s) => s + 1);
          }
        } catch {
          // Ignore malformed ws event
        }
      };
    };

    connect();
    return () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, []);

  const navigateForRole = (role: UserRole) => {
    if (role === 'manufacturer') setSection('manufacturer');
    if (role === 'distributor') setSection('distributor');
    if (role === 'pharmacy') setSection('pharmacy');
    if (role === 'admin') setSection('admin');
    if (role === 'patient') setSection('discovery');
  };

  const handleSignInWithRole = async (targetRole?: UserRole) => {
    setAuthError(null);
    try {
      await signInWithGoogle();
      if (targetRole) {
        const res = await authFetch('/api/auth/role', {
          method: 'POST',
          body: JSON.stringify({ role: targetRole }),
        });
        const json = await res.json();
        if (res.ok && json.user) {
          setUser(json.user);
        }
      } else {
        const res = await authFetch('/api/auth/me');
        const json = await res.json();
        if (res.ok && json.user) setUser(json.user);
      }
      setShowAuthModal(false);
      if (targetRole) navigateForRole(targetRole);
      await loadPatientRecords();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google Sign-In was cancelled or failed.');
    }
  };

  const handleSwitchWorkspaceRole = async (newRole: UserRole) => {
    if (!user) {
      setShowAuthModal(true);
      return;
    }
    try {
      const res = await authFetch('/api/auth/role', {
        method: 'POST',
        body: JSON.stringify({ role: newRole }),
      });
      const json = await res.json();
      if (res.ok && json.user) {
        setUser(json.user);
        navigateForRole(newRole);
      }
    } catch {
      // Ignore
    }
  };

  const handleMarkAlertRead = async (id: number) => {
    await fetch(`/api/alerts/${id}/read`, { method: 'PATCH' });
    setAlerts((prev) => prev.map((a) => (a.id === id ? { ...a, isRead: true } : a)));
  };

  const handleMarkAllRead = async () => {
    await fetch('/api/alerts/read-all', { method: 'PATCH' });
    setAlerts((prev) => prev.map((a) => ({ ...a, isRead: true })));
  };

  // Cart Actions
  const handleAddToCart = (item: DiscoveryResult) => {
    if (item.safetyBlocked || item.stockQuantity <= 0) {
      showToast('This batch is blocked or out of stock and cannot be added.');
      return;
    }
    setCart((prev) => {
      const existing = prev.find((c) => c.inventoryId === item.inventoryId);
      if (existing) {
        const nextQty = Math.min(item.stockQuantity, existing.quantity + 1);
        return prev.map((c) =>
          c.inventoryId === item.inventoryId ? { ...c, quantity: nextQty } : c,
        );
      }
      return [
        ...prev,
        {
          inventoryId: item.inventoryId,
          batchId: item.batchId,
          pharmacyId: item.pharmacyId,
          pharmacyName: item.pharmacyName,
          brandName: item.brandName,
          genericName: item.genericName,
          batchNumber: item.batchNumber,
          expiryDate: item.expiryDate,
          unitPriceInr: item.unitPriceInr,
          maxStock: item.stockQuantity,
          quantity: 1,
        },
      ];
    });
    showToast(`Added ${item.brandName} to cart.`);
  };

  const handleCheckoutOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setShowAuthModal(true);
      return;
    }
    if (cart.length === 0) return;
    setPlacingOrder(true);
    setCartError(null);
    try {
      const res = await authFetch('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          items: cart.map((c) => ({ inventoryId: c.inventoryId, quantity: c.quantity })),
          patientName: checkoutName,
          patientPhone: checkoutPhone,
          deliveryAddress: checkoutAddress,
          notes: checkoutNotes,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Checkout failed');
      setCart([]);
      setCartOpen(false);
      setCheckoutNotes('');
      setSection('orders');
      setRefreshSignal((s) => s + 1);
      await loadPatientRecords();
      showToast(`Order placed successfully (${json.orders?.[0]?.orderCode ?? 'Confirmed'}).`);
    } catch (err) {
      setCartError(err instanceof Error ? err.message : 'Unable to place order.');
    } finally {
      setPlacingOrder(false);
    }
  };

  // Saved Medicine & Reminder Actions
  const handleSaveMedicineFromCard = async (item: DiscoveryResult) => {
    if (!user) {
      setShowAuthModal(true);
      return;
    }
    try {
      const res = await authFetch('/api/saved-medicines', {
        method: 'POST',
        body: JSON.stringify({
          medicineId: item.medicineId,
          medicineName: `${item.brandName} (${item.strength})`,
          genericName: item.genericName,
          reminderLabel: 'Refill / Pickup Reminder',
          reminderTime: '09:00',
          reminderFrequency: 'Refill Reminder',
          notes: `Preferred pharmacy: ${item.pharmacyName}`,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to save medicine');
      await loadPatientRecords();
      showToast(`Saved ${item.brandName} to My Medicines & Reminders.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not save medicine.');
    }
  };

  const handleAddSavedMedicine = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setShowAuthModal(true);
      return;
    }
    setSavingMed(true);
    try {
      const res = await authFetch('/api/saved-medicines', {
        method: 'POST',
        body: JSON.stringify({
          medicineName: newSavedMedName,
          genericName: newSavedGeneric,
          reminderLabel: newSavedLabel,
          reminderTime: newSavedTime,
          nextRefillDate: newSavedRefillDate || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Save failed');
      setNewSavedMedName('');
      setNewSavedGeneric('');
      setNewSavedRefillDate('');
      await loadPatientRecords();
      showToast('Medicine & reminder saved.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save reminder.');
    } finally {
      setSavingMed(false);
    }
  };

  const handleDeleteSavedMedicine = async (id: number) => {
    if (!user) return;
    await authFetch(`/api/saved-medicines/${id}`, { method: 'DELETE' });
    setSavedMedicines((prev) => prev.filter((m) => m.id !== id));
  };

  // Suspicious Report Modal Handler
  const openReportModal = (prefill?: ReportPrefill) => {
    setReportBatchId(prefill?.batchId ?? null);
    setReportBatchNum(prefill?.batchNumber ?? '');
    setReportQrCode(prefill?.qrCode ?? '');
    setReportMedName(prefill?.medicineName ?? '');
    setReportPharmacyName(prefill?.pharmacyName ?? '');
    setReportReason(prefill?.reason || 'Suspected Counterfeit / Tampered Seal');
    setReportDetails('');
    setReportError(null);
    setReportOpen(true);
  };

  const handleSubmitSuspiciousReport = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingReport(true);
    setReportError(null);
    try {
      const payload = JSON.stringify({
        batchId: reportBatchId,
        batchNumber: reportBatchNum,
        qrCode: reportQrCode,
        medicineName: reportMedName,
        pharmacyName: reportPharmacyName,
        location: reportLocation || user?.city || 'India',
        reason: reportReason,
        details: reportDetails,
      });
      const res = auth.currentUser
        ? await authFetch('/api/reports/suspicious', { method: 'POST', body: payload })
        : await fetch('/api/reports/suspicious', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: payload,
          });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Report submission failed');
      setReportOpen(false);
      setRefreshSignal((s) => s + 1);
      showToast(`Suspicious medicine report ${json.report.reportCode} sent to Super Admin.`);
    } catch (err) {
      setReportError(err instanceof Error ? err.message : 'Unable to submit report.');
    } finally {
      setSubmittingReport(false);
    }
  };

  const unreadAlertCount = alerts.filter((a) => !a.isRead).length;
  const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);
  const cartTotal = cart.reduce((sum, item) => sum + item.quantity * item.unitPriceInr, 0);

  const navItems: Array<{ id: NavSection; label: string; icon: typeof Search }> = [
    { id: 'discovery', label: 'Find Medicine', icon: Search },
    { id: 'orders', label: 'My Orders & Holds', icon: ClipboardList },
    { id: 'saved', label: 'My Medicines & Reminders', icon: BookmarkCheck },
    { id: 'manufacturer', label: 'Manufacturer Portal', icon: Factory },
    { id: 'distributor', label: 'Distributor Hub', icon: Truck },
    { id: 'pharmacy', label: 'Pharmacy Portal', icon: Building2 },
    { id: 'admin', label: 'Super Admin', icon: ShieldCheck },
    { id: 'alerts', label: `Alerts (${unreadAlertCount})`, icon: Bell },
  ];

  const sectionLabelMap: Record<NavSection, string> = {
    discovery: 'Medicine Discovery & Verification',
    orders: 'My Orders & Pickup Reservations',
    saved: 'My Medicines & Refill Reminders',
    manufacturer: 'Manufacturer Batch & QR Portal',
    distributor: 'Distributor Cold-Chain Hub',
    pharmacy: 'Pharmacy Inventory & Stock Console',
    admin: 'Super Admin Governance Console',
    alerts: 'Real-Time Alerts & Compliance Feed',
  };

  const orderSteps = ['Placed', 'Confirmed', 'Ready for Pickup', 'Completed'];

  return (
    <MapsProviderGate apiKey={mapsApiKey}>
      {quotaExceeded && (
        <div className="sticky top-0 z-50 flex flex-wrap items-center justify-between gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-medium text-amber-950">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
            <span>
              Your Google Maps Demo Key daily quota has been reached. Upgrade to your own Maps API
              key or wait until the quota resets to continue using Maps features.
            </span>
          </div>
          <a
            href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-md border border-amber-400 bg-white px-2.5 py-1 font-semibold text-amber-900 hover:bg-amber-100"
          >
            Learn more
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      )}
      <div className="flex min-h-screen bg-slate-50 text-slate-900">
        {/* Dark Navy Sidebar */}
        <aside
          className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col bg-[#0b162c] text-slate-200 transition-transform lg:static lg:translate-x-0 ${
            mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          <div className="flex items-center justify-between border-b border-white/10 px-6 py-5">
            <div>
              <div className="font-display text-lg font-extrabold tracking-tight text-white">
                MEDTRACE<span className="text-cyan-400">X</span>
              </div>
              <div className="mt-0.5 text-[10px] font-semibold tracking-wider text-cyan-300/80">
                FIND. VERIFY. TRACK. TRUST.
              </div>
            </div>
            <button
              onClick={() => setMobileMenuOpen(false)}
              className="rounded-lg p-1 text-slate-400 hover:text-white lg:hidden"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <nav className="flex-1 space-y-1 px-3 py-5 overflow-y-auto">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSection(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium transition-colors ${
                    active
                      ? 'bg-cyan-500/15 text-cyan-300'
                      : 'text-slate-300 hover:bg-white/5 hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}

            <div className="space-y-2 pt-4">
              <button
                type="button"
                onClick={() => {
                  setScannerOpen(true);
                  setMobileMenuOpen(false);
                }}
                className="flex w-full items-center gap-3 rounded-xl border border-cyan-400/25 bg-cyan-500/10 px-3.5 py-2.5 text-left text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20"
              >
                <QrCode className="h-4 w-4 shrink-0" />
                <span>Verify Batch QR / Barcode</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  openReportModal();
                  setMobileMenuOpen(false);
                }}
                className="flex w-full items-center gap-3 rounded-xl border border-red-400/25 bg-red-500/10 px-3.5 py-2.5 text-left text-xs font-semibold text-red-200 hover:bg-red-500/20"
              >
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>Report Suspicious Medicine</span>
              </button>
              <PWAInstallButton variant="sidebar" />
            </div>
          </nav>

          {/* Bottom Workspace Role Switcher / Account */}
          <div className="border-t border-white/10 p-4 text-xs">
            {user ? (
              <div className="space-y-3">
                <div>
                  <div className="font-semibold text-white truncate">{user.fullName}</div>
                  <div className="text-slate-400 truncate">{user.email}</div>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400">Active Role Workspace</label>
                  <select
                    value={user.role}
                    onChange={(e) => handleSwitchWorkspaceRole(e.target.value as UserRole)}
                    className="mt-1 w-full rounded-lg border border-white/15 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                  >
                    <option value="patient">Patient / Customer</option>
                    <option value="manufacturer">Medicine Manufacturer</option>
                    <option value="distributor">Medicine Distributor</option>
                    <option value="pharmacy">Pharmacist / Store Owner</option>
                    <option value="admin">Super Admin</option>
                  </select>
                </div>
                <button
                  type="button"
                  onClick={() => logOut()}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/15 py-1.5 text-xs font-medium text-slate-300 hover:bg-white/5"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sign Out
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setShowAuthModal(true)}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-cyan-500"
              >
                <LogIn className="h-4 w-4" />
                Sign In / Select Role
              </button>
            )}
          </div>
        </aside>

        {/* Main Content Area */}
        <div className="flex flex-1 flex-col min-w-0">
          {/* Top Bar */}
          <header className="sticky top-0 z-30 flex items-center justify-between gap-4 border-b border-slate-200 bg-white px-6 py-3.5">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
                aria-label="Open menu"
              >
                <Menu className="h-5 w-5" />
              </button>
              <div className="flex items-center gap-2 text-sm min-w-0">
                <span className="font-bold text-slate-900 whitespace-nowrap">MedTraceX</span>
                <span className="text-slate-300">/</span>
                <span className="truncate text-slate-600">{sectionLabelMap[section]}</span>
              </div>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              {wsConnected && (
                <span className="hidden md:inline-flex items-center gap-1.5 text-xs text-slate-500 whitespace-nowrap">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  Live Sync
                </span>
              )}
              <button
                type="button"
                onClick={() => setCartOpen(true)}
                className="relative inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
              >
                <ShoppingCart className="h-4 w-4 text-cyan-700" />
                <span>Cart</span>
                {cartCount > 0 && (
                  <span className="rounded bg-cyan-700 px-1.5 py-0.5 font-mono-tabular text-[10px] font-bold text-white">
                    {cartCount}
                  </span>
                )}
              </button>
              <PWAInstallButton variant="topbar" />
              <button
                type="button"
                onClick={() => (user ? setSection('alerts') : setShowAuthModal(true))}
                className="rounded-lg bg-[#0b162c] px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
              >
                {user ? `Alerts (${unreadAlertCount})` : authReady ? 'Sign In' : 'Loading...'}
              </button>
            </div>
          </header>

          {toastMsg && (
            <div className="mx-auto mt-4 w-full max-w-7xl px-6">
              <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-900">
                <span className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  {toastMsg}
                </span>
                <button type="button" onClick={() => setToastMsg(null)} className="underline">
                  Dismiss
                </button>
              </div>
            </div>
          )}

          <main className="mx-auto w-full max-w-7xl flex-1 p-6">
            {section === 'discovery' && (
              <PatientDashboard
                user={user}
                onInspectBatch={(id) => setInspectBatchId(id)}
                onRequireSignIn={() => setShowAuthModal(true)}
                onOpenScanner={() => setScannerOpen(true)}
                onAddToCart={handleAddToCart}
                onSaveMedicine={handleSaveMedicineFromCard}
                onReportSuspicious={(prefill) => openReportModal(prefill)}
                largeTextMode={largeTextMode}
                onToggleLargeText={() => setLargeTextMode((v) => !v)}
                refreshSignal={refreshSignal}
              />
            )}

            {section === 'orders' && (
              <div className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-6">
                  <div>
                    <div className="text-xs font-medium text-cyan-700">
                      MedTraceX Patient Orders & Reservations
                    </div>
                    <h1 className="mt-0.5 text-2xl font-bold text-slate-900">
                      My Orders & Pickup Holds
                    </h1>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSection('discovery')}
                    className="rounded-lg bg-[#0b162c] px-4 py-2 text-xs font-semibold text-white"
                  >
                    Browse Medicines
                  </button>
                </div>

                {!user ? (
                  <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
                    <p className="text-sm text-slate-600">
                      Sign in to track your medicine orders and pharmacy pickup holds.
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowAuthModal(true)}
                      className="mt-4 rounded-lg bg-[#0b162c] px-4 py-2 text-xs font-semibold text-white"
                    >
                      Sign In with Google
                    </button>
                  </div>
                ) : (
                  <div className="space-y-6">
                    {/* Cart Orders with Live Stepper */}
                    <div className="rounded-2xl border border-slate-200 bg-white p-6">
                      <h2 className="text-base font-bold text-slate-900">
                        Medicine Orders ({myOrders.length})
                      </h2>
                      {myOrders.length === 0 ? (
                        <p className="mt-2 text-xs text-slate-500">
                          No cart orders placed yet. Add safe medicines to your cart from Find
                          Medicine.
                        </p>
                      ) : (
                        <div className="mt-4 space-y-4">
                          {myOrders.map((ord) => {
                            const activeStepIdx = Math.max(0, orderSteps.indexOf(ord.status));
                            return (
                              <div
                                key={ord.id}
                                className="rounded-xl border border-slate-200 p-4 text-xs space-y-3"
                              >
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                  <div>
                                    <div className="font-mono-tabular font-bold text-cyan-800">
                                      {ord.orderCode} · ₹{ord.totalAmountInr.toFixed(2)}
                                    </div>
                                    <div className="mt-0.5 font-semibold text-slate-900">
                                      {ord.pharmacyName}
                                    </div>
                                    <div className="text-slate-500">
                                      {ord.pharmacyAddress} · {ord.pharmacyPhone}
                                    </div>
                                  </div>
                                  <span
                                    className={`rounded px-2.5 py-1 font-bold ${
                                      ord.status === 'Completed'
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : ord.status === 'Cancelled'
                                          ? 'bg-red-100 text-red-700'
                                          : 'bg-cyan-100 text-cyan-900'
                                    }`}
                                  >
                                    {ord.status}
                                  </span>
                                </div>

                                <div className="flex flex-wrap gap-1.5">
                                  {ord.items.map((it) => (
                                    <span
                                      key={it.id}
                                      className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono-tabular text-[11px]"
                                    >
                                      {it.medicineName} × {it.quantity} (Batch {it.batchNumber}) — ₹
                                      {(it.quantity * it.unitPriceInr).toFixed(2)}
                                    </span>
                                  ))}
                                </div>

                                {ord.status !== 'Cancelled' && (
                                  <div className="grid grid-cols-4 gap-2 pt-1">
                                    {orderSteps.map((stepName, idx) => (
                                      <div
                                        key={stepName}
                                        className={`rounded-lg border px-2.5 py-1.5 text-center font-semibold ${
                                          idx <= activeStepIdx
                                            ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                                            : 'border-slate-200 bg-slate-50 text-slate-400'
                                        }`}
                                      >
                                        {stepName}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Counter Pickup Reservations */}
                    <div className="rounded-2xl border border-slate-200 bg-white p-6">
                      <h2 className="text-base font-bold text-slate-900">
                        Counter Pickup Reservations ({myReservations.length})
                      </h2>
                      {myReservations.length === 0 ? (
                        <p className="mt-2 text-xs text-slate-500">
                          You have not placed any counter pickup reservations yet.
                        </p>
                      ) : (
                        <div className="mt-4 divide-y divide-slate-200">
                          {myReservations.map((item) => (
                            <div
                              key={item.reservation.id}
                              className="flex flex-wrap items-center justify-between gap-4 py-4 text-xs"
                            >
                              <div>
                                <div className="font-mono-tabular font-bold text-cyan-800">
                                  {item.reservation.reservationCode}
                                </div>
                                <div className="mt-0.5 text-sm font-bold text-slate-900">
                                  {item.brandName} ({item.reservation.quantity} unit(s))
                                </div>
                                <div className="text-slate-600">
                                  {item.pharmacyName} · {item.pharmacyAddress} ·{' '}
                                  {item.pharmacyPhone}
                                </div>
                              </div>
                              <div className="text-right">
                                <div className="font-semibold text-slate-900">
                                  {item.reservation.status}
                                </div>
                                <div className="font-mono-tabular text-slate-500">
                                  Batch {item.batchNumber}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {section === 'saved' && (
              <div className="space-y-6">
                <div className="rounded-2xl border border-slate-200 bg-white p-6">
                  <div className="text-xs font-medium text-cyan-700">
                    MedTraceX Personal Tracker (Refill & Pickup Alerts)
                  </div>
                  <h1 className="mt-0.5 text-2xl font-bold text-slate-900">
                    My Medicines & Refill Reminders
                  </h1>
                  <p className="mt-1 text-xs text-slate-500">
                    Keep your prescribed medicines handy for fast availability checks and refill
                    dates. MedTraceX never recommends dosages or alters prescriptions.
                  </p>
                </div>

                {!user ? (
                  <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
                    <p className="text-sm text-slate-600">
                      Sign in to save medicines and track refill dates across devices.
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowAuthModal(true)}
                      className="mt-4 rounded-lg bg-[#0b162c] px-4 py-2 text-xs font-semibold text-white"
                    >
                      Sign In with Google
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                    <div className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-5">
                      <h2 className="text-sm font-bold text-slate-900">
                        Add Saved Medicine / Refill Reminder
                      </h2>
                      <form onSubmit={handleAddSavedMedicine} className="mt-4 space-y-3 text-xs">
                        <div>
                          <label className="block font-medium text-slate-700">Medicine Name</label>
                          <input
                            type="text"
                            required
                            value={newSavedMedName}
                            onChange={(e) => setNewSavedMedName(e.target.value)}
                            placeholder="e.g. Dolo 650 / Lantus SoloStar"
                            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                          />
                        </div>
                        <div>
                          <label className="block font-medium text-slate-700">
                            Generic / Salt (Optional)
                          </label>
                          <input
                            type="text"
                            value={newSavedGeneric}
                            onChange={(e) => setNewSavedGeneric(e.target.value)}
                            placeholder="e.g. Paracetamol"
                            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block font-medium text-slate-700">
                              Reminder Label
                            </label>
                            <input
                              type="text"
                              value={newSavedLabel}
                              onChange={(e) => setNewSavedLabel(e.target.value)}
                              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                            />
                          </div>
                          <div>
                            <label className="block font-medium text-slate-700">
                              Reminder Time
                            </label>
                            <input
                              type="time"
                              value={newSavedTime}
                              onChange={(e) => setNewSavedTime(e.target.value)}
                              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                            />
                          </div>
                        </div>
                        <div>
                          <label className="block font-medium text-slate-700">
                            Next Refill Date (Optional)
                          </label>
                          <input
                            type="date"
                            value={newSavedRefillDate}
                            onChange={(e) => setNewSavedRefillDate(e.target.value)}
                            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={savingMed}
                          className="w-full rounded-lg bg-[#0b162c] px-4 py-2 font-semibold text-white hover:bg-slate-800"
                        >
                          {savingMed ? 'Saving...' : 'Save Medicine Reminder'}
                        </button>
                      </form>
                    </div>

                    <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white p-5">
                      <h2 className="text-sm font-bold text-slate-900">
                        Saved Medicines ({savedMedicines.length})
                      </h2>
                      {savedMedicines.length === 0 ? (
                        <p className="mt-3 text-xs text-slate-500">
                          No medicines saved yet. Click Save on any search result or add one on the
                          left.
                        </p>
                      ) : (
                        <div className="mt-3 divide-y divide-slate-100">
                          {savedMedicines.map((m) => (
                            <div
                              key={m.id}
                              className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
                            >
                              <div>
                                <div className="text-sm font-bold text-slate-900">
                                  {m.medicineName}
                                </div>
                                {m.genericName && (
                                  <div className="text-slate-500">{m.genericName}</div>
                                )}
                                <div className="mt-0.5 font-mono-tabular text-cyan-800">
                                  {m.reminderLabel || 'Refill Reminder'} · {m.reminderTime || '09:00'}
                                  {m.nextRefillDate ? ` · Refill ${m.nextRefillDate}` : ''}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleDeleteSavedMedicine(m.id)}
                                className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1.5 font-semibold text-red-700 hover:bg-red-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                Remove
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {section === 'manufacturer' && (
              <ManufacturerDashboard
                user={user}
                onInspectBatch={(id) => setInspectBatchId(id)}
                onRequireSignIn={() => setShowAuthModal(true)}
                refreshSignal={refreshSignal}
              />
            )}

            {section === 'distributor' && (
              <DistributorDashboard
                user={user}
                onInspectBatch={(id) => setInspectBatchId(id)}
                onRequireSignIn={() => setShowAuthModal(true)}
                refreshSignal={refreshSignal}
              />
            )}

            {section === 'pharmacy' && (
              <PharmacyDashboard
                user={user}
                onInspectBatch={(id) => setInspectBatchId(id)}
                onOpenScanner={() => setScannerOpen(true)}
                onRequireSignIn={() => setShowAuthModal(true)}
                refreshSignal={refreshSignal}
              />
            )}

            {section === 'admin' && (
              <AdminDashboard
                user={user}
                onInspectBatch={(id) => setInspectBatchId(id)}
                onRequireSignIn={() => setShowAuthModal(true)}
                refreshSignal={refreshSignal}
              />
            )}

            {section === 'alerts' && (
              <AlertsPanel
                alerts={alerts}
                onMarkRead={handleMarkAlertRead}
                onMarkAllRead={handleMarkAllRead}
                onInspectBatch={(id) => setInspectBatchId(id)}
              />
            )}
          </main>
        </div>

        {/* Shopping Cart Modal */}
        {cartOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
            <div className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
              <div className="flex items-center justify-between border-b border-slate-200 bg-[#0b162c] px-6 py-4 text-white">
                <div>
                  <div className="text-xs text-cyan-300">MedTraceX Verified Checkout</div>
                  <h2 className="mt-0.5 flex items-center gap-2 text-lg font-bold">
                    <ShoppingCart className="h-5 w-5 text-cyan-400" />
                    Medicine Cart ({cartCount})
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setCartOpen(false)}
                  className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="overflow-y-auto p-6 space-y-4 text-xs">
                {cart.length === 0 ? (
                  <div className="py-10 text-center text-slate-500">
                    Your medicine cart is empty. Add verified in-stock medicines from Find Medicine.
                  </div>
                ) : (
                  <>
                    <div className="divide-y divide-slate-100">
                      {cart.map((item) => (
                        <div
                          key={item.inventoryId}
                          className="flex items-center justify-between gap-3 py-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-bold text-slate-900">{item.brandName}</div>
                            <div className="text-slate-500">
                              {item.pharmacyName} · Batch {item.batchNumber}
                            </div>
                            <div className="font-mono-tabular text-cyan-800">
                              ₹{item.unitPriceInr.toFixed(2)} / unit
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setCart((prev) =>
                                  prev
                                    .map((c) =>
                                      c.inventoryId === item.inventoryId
                                        ? { ...c, quantity: c.quantity - 1 }
                                        : c,
                                    )
                                    .filter((c) => c.quantity > 0),
                                )
                              }
                              className="rounded border border-slate-300 p-1 hover:bg-slate-100"
                            >
                              <Minus className="h-3 w-3" />
                            </button>
                            <span className="w-6 text-center font-mono-tabular font-bold">
                              {item.quantity}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setCart((prev) =>
                                  prev.map((c) =>
                                    c.inventoryId === item.inventoryId
                                      ? { ...c, quantity: Math.min(c.maxStock, c.quantity + 1) }
                                      : c,
                                  ),
                                )
                              }
                              className="rounded border border-slate-300 p-1 hover:bg-slate-100"
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="flex items-center justify-between border-t border-slate-200 pt-3 text-sm font-bold text-slate-900">
                      <span>Order Total</span>
                      <span className="font-mono-tabular">₹{cartTotal.toFixed(2)}</span>
                    </div>

                    <form onSubmit={handleCheckoutOrder} className="space-y-3 border-t border-slate-200 pt-3">
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block font-medium text-slate-700">Patient Name</label>
                          <input
                            type="text"
                            required
                            value={checkoutName}
                            onChange={(e) => setCheckoutName(e.target.value)}
                            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                          />
                        </div>
                        <div>
                          <label className="block font-medium text-slate-700">Phone Number</label>
                          <input
                            type="tel"
                            required
                            value={checkoutPhone}
                            onChange={(e) => setCheckoutPhone(e.target.value)}
                            placeholder="+91 98..."
                            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700">
                          Pickup / Delivery Address
                        </label>
                        <input
                          type="text"
                          required
                          value={checkoutAddress}
                          onChange={(e) => setCheckoutAddress(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700">Notes (Optional)</label>
                        <input
                          type="text"
                          value={checkoutNotes}
                          onChange={(e) => setCheckoutNotes(e.target.value)}
                          placeholder="Prescription verification at pickup"
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                        />
                      </div>
                      {cartError && (
                        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                          {cartError}
                        </div>
                      )}
                      <button
                        type="submit"
                        disabled={placingOrder}
                        className="w-full rounded-lg bg-[#0b162c] px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800"
                      >
                        {!user
                          ? 'Sign In to Place Order'
                          : placingOrder
                            ? 'Placing Order...'
                            : `Place Medicine Order · ₹${cartTotal.toFixed(2)}`}
                      </button>
                    </form>
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Report Suspicious Medicine Modal */}
        {reportOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
            <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
              <div className="flex items-start justify-between">
                <div>
                  <div className="text-xs font-medium text-red-700">Pharmacovigilance Alert</div>
                  <h3 className="mt-0.5 flex items-center gap-2 text-lg font-bold text-slate-900">
                    <ShieldAlert className="h-5 w-5 text-red-600" />
                    Report Suspicious Medicine
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setReportOpen(false)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <form onSubmit={handleSubmitSuspiciousReport} className="mt-4 space-y-3 text-xs">
                <div>
                  <label className="block font-medium text-slate-700">Medicine Name</label>
                  <input
                    type="text"
                    required
                    value={reportMedName}
                    onChange={(e) => setReportMedName(e.target.value)}
                    placeholder="e.g. Dolo 650 / Rabipur"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-slate-700">Batch # (if known)</label>
                    <input
                      type="text"
                      value={reportBatchNum}
                      onChange={(e) => setReportBatchNum(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular uppercase"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700">City / Location</label>
                    <input
                      type="text"
                      value={reportLocation}
                      onChange={(e) => setReportLocation(e.target.value)}
                      placeholder="e.g. Ballari"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-medium text-slate-700">
                    Pharmacy / Seller Name (Optional)
                  </label>
                  <input
                    type="text"
                    value={reportPharmacyName}
                    onChange={(e) => setReportPharmacyName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">Issue Category</label>
                  <select
                    value={reportReason}
                    onChange={(e) => setReportReason(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    <option value="Suspected Counterfeit / Tampered Seal">
                      Suspected Counterfeit / Tampered Seal
                    </option>
                    <option value="Duplicate or Unverified QR Code">
                      Duplicate or Unverified QR Code
                    </option>
                    <option value="Expired Stock Sold">Expired Stock Sold</option>
                    <option value="Improper Cold-Chain Storage">Improper Cold-Chain Storage</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700">Observation Details</label>
                  <textarea
                    rows={3}
                    required
                    value={reportDetails}
                    onChange={(e) => setReportDetails(e.target.value)}
                    placeholder="Describe packaging, QR mismatch, or storage concern..."
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                {reportError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                    {reportError}
                  </div>
                )}
                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setReportOpen(false)}
                    className="flex-1 rounded-lg border border-slate-200 px-4 py-2 font-semibold text-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submittingReport}
                    className="flex-1 rounded-lg bg-red-600 px-4 py-2 font-semibold text-white hover:bg-red-700"
                  >
                    {submittingReport ? 'Submitting...' : 'Submit Safety Report'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Role-Based Sign-In Modal (5 Roles) */}
        {showAuthModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
            <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
              <div className="flex items-start justify-between">
                <div>
                  <div className="text-xs font-medium text-cyan-700">Role-Based Access Control</div>
                  <h2 className="mt-0.5 text-lg font-bold text-slate-900">Sign In to MedTraceX</h2>
                  <p className="mt-1 text-xs text-slate-500">
                    Authenticate securely via Google and choose your healthcare workspace role.
                  </p>
                </div>
                <button
                  onClick={() => setShowAuthModal(false)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-5 space-y-2.5">
                {(
                  [
                    ['patient', 'Continue as Patient / Customer', 'Search, verify QR, cart orders & reminders'],
                    ['manufacturer', 'Continue as Medicine Manufacturer', 'Register batches, generate QR & dispatch shipments'],
                    ['distributor', 'Continue as Medicine Distributor', 'Verify QR receipts, dispatch to pharmacies & log telemetry'],
                    ['pharmacy', 'Continue as Pharmacist / Store Owner', 'Manage inventory, receive shipments & fulfill orders'],
                    ['admin', 'Continue as Super Admin', 'Approve organizations, issue recalls & inspect audit logs'],
                  ] as const
                ).map(([roleKey, title, desc]) => (
                  <button
                    key={roleKey}
                    type="button"
                    onClick={() => handleSignInWithRole(roleKey)}
                    className="flex w-full items-center justify-between rounded-xl border border-slate-200 px-4 py-3 text-left transition-colors hover:border-cyan-500 hover:bg-cyan-50/40"
                  >
                    <div>
                      <div className="text-sm font-semibold text-slate-900">{title}</div>
                      <div className="text-xs text-slate-500">{desc}</div>
                    </div>
                    <LogIn className="h-4 w-4 text-cyan-700 shrink-0" />
                  </button>
                ))}
              </div>

              {authError && (
                <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {authError}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Modals */}
        <TraceabilityModal
          batchId={inspectBatchId}
          user={user}
          onClose={() => setInspectBatchId(null)}
          onMutated={() => setRefreshSignal((s) => s + 1)}
          onRequireSignIn={() => setShowAuthModal(true)}
        />

        <QrScannerModal
          open={scannerOpen}
          onClose={() => setScannerOpen(false)}
          onBatchFound={(id) => setInspectBatchId(id)}
          onReportSuspicious={(prefill) => openReportModal(prefill)}
          defaultCity={user?.city || 'Bengaluru'}
        />

        <OfflineIndicator />
      </div>
    </MapsProviderGate>
  );
}
