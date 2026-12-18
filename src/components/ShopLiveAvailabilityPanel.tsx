import { useCallback, useEffect, useState } from 'react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import {
  CalendarClock,
  CheckCircle2,
  LocateFixed,
  LogIn,
  MapPin,
  Search,
  Store,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  formatArrivalDate,
  formatRelativeUpdateTime,
  INDIAN_CITY_CENTERS,
} from '../lib/domain.ts';
import { authFetch } from '../lib/firebase.ts';
import type { AppUser, LiveShopStatus } from '../types/matrix.ts';

interface ShopLiveAvailabilityPanelProps {
  user: AppUser | null;
  onRequireSignIn: () => void;
  refreshSignal: number;
}

interface PlaceCandidate {
  placeId: string;
  name: string;
  address: string;
  phone: string;
  lat: number;
  lng: number;
}

function getTomorrowIso(): string {
  return new Date(Date.now() + 86400000).toISOString().slice(0, 10);
}

export function ShopLiveAvailabilityPanel({
  user,
  onRequireSignIn,
  refreshSignal,
}: ShopLiveAvailabilityPanelProps) {
  const placesLib = useMapsLibrary('places');

  const [shopName, setShopName] = useState('');
  const [placeId, setPlaceId] = useState<string | null>(null);
  const [shopPhone, setShopPhone] = useState('');
  const [shopAddress, setShopAddress] = useState('');
  const [townName, setTownName] = useState('Ballari');
  const [latitude, setLatitude] = useState(INDIAN_CITY_CENTERS['Ballari'].lat);
  const [longitude, setLongitude] = useState(INDIAN_CITY_CENTERS['Ballari'].lng);

  // Google Places shop finder
  const [placeSearchText, setPlaceSearchText] = useState('');
  const [placeCandidates, setPlaceCandidates] = useState<PlaceCandidate[]>([]);
  const [searchingPlaces, setSearchingPlaces] = useState(false);

  // Medicine availability editor
  const [medicineName, setMedicineName] = useState('');
  const [genericName, setGenericName] = useState('');
  const [arrivingDate, setArrivingDate] = useState(getTomorrowIso());
  const [showArrivingPicker, setShowArrivingPicker] = useState(false);

  const [myStatuses, setMyStatuses] = useState<LiveShopStatus[]>([]);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadMyStatuses = useCallback(async () => {
    if (!user) {
      setMyStatuses([]);
      return;
    }
    try {
      const res = await authFetch('/api/pharmacy/my-statuses');
      if (!res.ok) return;
      const json = (await res.json()) as { statuses?: LiveShopStatus[] };
      const list = json.statuses ?? [];
      setMyStatuses(list);
      if (list.length > 0 && !shopName) {
        const latest = list[0];
        setShopName(latest.shopName);
        setPlaceId(latest.placeId);
        setShopPhone(latest.shopPhone);
        setShopAddress(latest.shopAddress);
        setTownName(latest.townName || 'Ballari');
        setLatitude(latest.latitude);
        setLongitude(latest.longitude);
      }
    } catch {
      // Ignore
    }
  }, [user, refreshSignal]);

  useEffect(() => {
    loadMyStatuses();
  }, [loadMyStatuses]);

  const handleUseShopGps = () => {
    if (!('geolocation' in navigator)) {
      setError('GPS not supported on this browser.');
      return;
    }
    setError(null);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        setLatitude(lat);
        setLongitude(lng);
        try {
          const res = await fetch(
            `/api/location/reverse?lat=${encodeURIComponent(String(lat))}&lng=${encodeURIComponent(
              String(lng),
            )}`,
          );
          const json = (await res.json()) as {
            location?: { townName?: string; displayName?: string };
          };
          if (res.ok && json.location?.townName) {
            setTownName(json.location.townName);
            if (!shopAddress) setShopAddress(json.location.displayName ?? json.location.townName);
          }
        } catch {
          // Coordinates still saved
        }
      },
      () => {
        setError('Could not read GPS location. Enter your town name manually.');
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  const handleLookupTownCoords = async (city: string) => {
    setTownName(city);
    try {
      const res = await fetch(`/api/location/search?q=${encodeURIComponent(city)}`);
      const json = (await res.json()) as {
        matches?: Array<{ townName: string; lat: number; lng: number }>;
      };
      if (res.ok && json.matches?.[0]) {
        setLatitude(json.matches[0].lat);
        setLongitude(json.matches[0].lng);
        setTownName(json.matches[0].townName);
      }
    } catch {
      // Ignore
    }
  };

  const handleFindMyShopOnGoogle = async () => {
    const q = placeSearchText.trim() || `${shopName.trim()} pharmacy ${townName}`.trim();
    if (!q || !placesLib) {
      setError('Enter your pharmacy shop name or town to search Google Places.');
      return;
    }
    setSearchingPlaces(true);
    setError(null);
    try {
      const result = await placesLib.Place.searchByText({
        textQuery: q,
        fields: [
          'id',
          'displayName',
          'formattedAddress',
          'location',
          'nationalPhoneNumber',
          'internationalPhoneNumber',
        ],
        maxResultCount: 5,
      });
      const mapped: PlaceCandidate[] = (result.places ?? [])
        .map((p: google.maps.places.Place): PlaceCandidate | null => {
          const loc = p.location as unknown as {
            lat?: number | (() => number);
            lng?: number | (() => number);
          };
          const lat = typeof loc?.lat === 'function' ? loc.lat() : loc?.lat;
          const lng = typeof loc?.lng === 'function' ? loc.lng() : loc?.lng;
          if (typeof lat !== 'number' || typeof lng !== 'number') return null;
          return {
            placeId: p.id || '',
            name: (typeof p.displayName === 'string' ? p.displayName : '') || q,
            address: p.formattedAddress || '',
            phone: p.nationalPhoneNumber || p.internationalPhoneNumber || '',
            lat,
            lng,
          };
        })
        .filter((x: PlaceCandidate | null): x is PlaceCandidate => x !== null);
      setPlaceCandidates(mapped);
      if (mapped.length === 0) {
        setError('No matching Google Place found — you can still enter your shop details directly.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('Quota')) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      setError('Could not search Google Places right now. Enter shop details manually.');
    } finally {
      setSearchingPlaces(false);
    }
  };

  const handleSelectCandidate = (c: PlaceCandidate) => {
    setShopName(c.name);
    setPlaceId(c.placeId || null);
    setShopAddress(c.address);
    if (c.phone) setShopPhone(c.phone);
    setLatitude(c.lat);
    setLongitude(c.lng);
    setPlaceCandidates([]);
    setFeedback(`Linked Google Place: ${c.name}`);
  };

  const submitStatus = async (
    state: 'available' | 'not_available' | 'arriving',
    medOverride?: string,
    existingRow?: LiveShopStatus,
  ) => {
    if (!user) {
      onRequireSignIn();
      return;
    }
    if (!['pharmacy', 'admin'].includes(user.role)) {
      setError('Please switch your workspace role to Pharmacist / Store Owner to save updates.');
      return;
    }

    const targetMed = (medOverride ?? medicineName).trim();
    const targetShop = (existingRow?.shopName ?? shopName).trim();

    if (!targetShop || !targetMed) {
      setError('Enter your Pharmacy Shop Name and Medicine Name first.');
      return;
    }
    if (state === 'arriving' && !arrivingDate) {
      setError('Choose the expected arrival date.');
      return;
    }

    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await authFetch('/api/pharmacy/live-statuses', {
        method: 'POST',
        body: JSON.stringify({
          shopName: targetShop,
          placeId: existingRow ? existingRow.placeId : placeId,
          shopPhone: existingRow ? existingRow.shopPhone : shopPhone,
          shopAddress: existingRow ? existingRow.shopAddress : shopAddress,
          townName: existingRow ? existingRow.townName : townName,
          latitude: existingRow ? existingRow.latitude : latitude,
          longitude: existingRow ? existingRow.longitude : longitude,
          medicineName: targetMed,
          genericName: existingRow ? existingRow.genericName : genericName,
          availabilityState: state,
          arrivingDate: state === 'arriving' ? arrivingDate : null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to save availability.');
      setFeedback(
        `${targetMed} marked as ${
          state === 'available'
            ? 'Available'
            : state === 'not_available'
              ? 'Not available'
              : `Arriving on ${formatArrivalDate(arrivingDate)}`
        }. Patients nearby can now see this live update.`,
      );
      if (!medOverride) {
        setMedicineName('');
        setGenericName('');
        setShowArrivingPicker(false);
      }
      await loadMyStatuses();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save update.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteStatus = async (id: number) => {
    try {
      const res = await authFetch(`/api/pharmacy/live-statuses/${id}`, { method: 'DELETE' });
      if (res.ok) {
        setMyStatuses((prev) => prev.filter((s) => s.id !== id));
      }
    } catch {
      // Ignore
    }
  };

  return (
    <div className="rounded-2xl border border-cyan-200 bg-white p-5 sm:p-6 shadow-xs">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-cyan-800">
            <Store className="h-4 w-4" />
            Pharmacy Shop Live Stock Portal
          </div>
          <h2 className="mt-1 text-xl font-bold text-slate-900">
            Update Medicine Availability (Available · Not available · Arriving)
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Signed-in pharmacy shops can mark each medicine Available, Not available, or Arriving
            with an arrival date so patients see real-time stock and last updated time.
          </p>
        </div>

        {!user && (
          <button
            type="button"
            onClick={onRequireSignIn}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-3 text-sm font-bold text-white shadow-sm hover:bg-emerald-700 whitespace-nowrap"
          >
            <LogIn className="h-4 w-4" />
            Pharmacy Sign In
          </button>
        )}
      </div>

      {feedback && (
        <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-900">
          {feedback}
        </div>
      )}
      {error && (
        <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-800">
          {error}
        </div>
      )}

      {/* Step 1: Shop Profile / Google Place Link */}
      <div className="mt-5 grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-slate-50/80 p-4 lg:grid-cols-2">
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-800">1. Your Medical Shop Details</span>
            <button
              type="button"
              onClick={handleUseShopGps}
              className="inline-flex items-center gap-1 rounded-lg border border-cyan-300 bg-white px-2.5 py-1 text-[11px] font-bold text-cyan-800 hover:bg-cyan-50"
            >
              <LocateFixed className="h-3.5 w-3.5" />
              Use Shop GPS
            </button>
          </div>

          {placesLib && (
            <div className="flex gap-2">
              <input
                type="text"
                value={placeSearchText}
                onChange={(e) => setPlaceSearchText(e.target.value)}
                placeholder="Link from Google Maps (e.g. Apollo Pharmacy Ballari)..."
                className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              />
              <button
                type="button"
                onClick={handleFindMyShopOnGoogle}
                disabled={searchingPlaces}
                className="inline-flex items-center gap-1 rounded-lg bg-[#0b162c] px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                <Search className="h-3.5 w-3.5" />
                {searchingPlaces ? 'Finding...' : 'Find Shop'}
              </button>
            </div>
          )}

          {placeCandidates.length > 0 && (
            <div className="space-y-1 rounded-lg border border-cyan-200 bg-white p-2 text-xs">
              <div className="text-[11px] font-semibold text-cyan-800">
                Tap your pharmacy to link Google Place ID:
              </div>
              {placeCandidates.map((c) => (
                <button
                  key={c.placeId || c.name}
                  type="button"
                  onClick={() => handleSelectCandidate(c)}
                  className="block w-full rounded-md px-2.5 py-1.5 text-left hover:bg-cyan-50"
                >
                  <div className="font-bold text-slate-900">{c.name}</div>
                  <div className="text-[11px] text-slate-500">{c.address}</div>
                </button>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600">
                Shop Name *
              </label>
              <input
                type="text"
                value={shopName}
                onChange={(e) => setShopName(e.target.value)}
                placeholder="e.g. Sri Sai Medicals"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600">
                Shop Phone (for patient Call button)
              </label>
              <input
                type="tel"
                value={shopPhone}
                onChange={(e) => setShopPhone(e.target.value)}
                placeholder="+91 98..."
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600">Town / City</label>
              <div className="mt-1 flex gap-1.5">
                <input
                  type="text"
                  value={townName}
                  onChange={(e) => setTownName(e.target.value)}
                  onBlur={() => townName.trim() && handleLookupTownCoords(townName)}
                  placeholder="Ballari / Guntakal"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                />
                {['Ballari', 'Guntakal'].map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => handleLookupTownCoords(c)}
                    className="rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600">Shop Address</label>
              <input
                type="text"
                value={shopAddress}
                onChange={(e) => setShopAddress(e.target.value)}
                placeholder="Main Road, Near Bus Stand"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <MapPin className="h-3.5 w-3.5 text-cyan-700" />
            <span className="font-mono-tabular">
              Coordinates: {latitude.toFixed(4)}, {longitude.toFixed(4)}
              {placeId ? ` · Place linked` : ''}
            </span>
          </div>
        </div>

        {/* Step 2: Quick Medicine Availability Toggle */}
        <div className="space-y-3">
          <div className="text-xs font-bold text-slate-800">
            2. Mark Medicine Status (1-Tap Update)
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600">
                Medicine Name *
              </label>
              <input
                type="text"
                value={medicineName}
                onChange={(e) => setMedicineName(e.target.value)}
                placeholder="e.g. Dolo 650, Insulin Glargine"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600">
                Generic / Salt (Optional)
              </label>
              <input
                type="text"
                value={genericName}
                onChange={(e) => setGenericName(e.target.value)}
                placeholder="e.g. Paracetamol"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {['Dolo 650', 'Paracetamol', 'Insulin Glargine', 'Augmentin', 'Azithromycin'].map(
              (m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMedicineName(m)}
                  className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:border-cyan-400 hover:bg-cyan-50"
                >
                  {m}
                </button>
              ),
            )}
          </div>

          <div className="grid grid-cols-3 gap-2.5 pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={() => submitStatus('available')}
              className="flex flex-col items-center justify-center gap-1 rounded-xl bg-emerald-600 px-3 py-3 text-xs font-extrabold text-white shadow-xs hover:bg-emerald-700 disabled:opacity-60"
            >
              <CheckCircle2 className="h-5 w-5" />
              Available
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => submitStatus('not_available')}
              className="flex flex-col items-center justify-center gap-1 rounded-xl bg-red-600 px-3 py-3 text-xs font-extrabold text-white shadow-xs hover:bg-red-700 disabled:opacity-60"
            >
              <XCircle className="h-5 w-5" />
              Not available
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => setShowArrivingPicker((v) => !v)}
              className="flex flex-col items-center justify-center gap-1 rounded-xl bg-amber-500 px-3 py-3 text-xs font-extrabold text-slate-950 shadow-xs hover:bg-amber-400 disabled:opacity-60"
            >
              <CalendarClock className="h-5 w-5" />
              Arriving
            </button>
          </div>

          {showArrivingPicker && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3">
              <label className="text-xs font-bold text-amber-950">Arrival Date:</label>
              <input
                type="date"
                value={arrivingDate}
                min={new Date().toISOString().slice(0, 10)}
                onChange={(e) => setArrivingDate(e.target.value)}
                className="rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 font-mono-tabular text-xs"
              />
              <button
                type="button"
                disabled={saving}
                onClick={() => submitStatus('arriving')}
                className="ml-auto rounded-lg bg-[#0b162c] px-4 py-1.5 text-xs font-bold text-white hover:bg-slate-800"
              >
                Save Arriving Date
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Saved Live Updates List */}
      {user && myStatuses.length > 0 && (
        <div className="mt-5">
          <div className="mb-2 text-xs font-bold text-slate-700">
            Your Live Shop Updates ({myStatuses.length})
          </div>
          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
            {myStatuses.map((row) => (
              <div
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
              >
                <div>
                  <div className="font-bold text-slate-900">
                    {row.medicineName}{' '}
                    <span className="font-normal text-slate-500">· {row.shopName}</span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Updated {formatRelativeUpdateTime(row.updatedAt)}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {row.availabilityState === 'available' && (
                    <span className="rounded-lg bg-emerald-100 px-2.5 py-1 font-bold text-emerald-800">
                      Available
                    </span>
                  )}
                  {row.availabilityState === 'not_available' && (
                    <span className="rounded-lg bg-red-100 px-2.5 py-1 font-bold text-red-800">
                      Not available
                    </span>
                  )}
                  {row.availabilityState === 'arriving' && (
                    <span className="rounded-lg bg-amber-100 px-2.5 py-1 font-bold text-amber-900">
                      Arriving on {formatArrivalDate(row.arrivingDate)}
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={() => submitStatus('available', row.medicineName, row)}
                    className="rounded-md border border-emerald-200 px-2 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-50"
                  >
                    Mark Available
                  </button>
                  <button
                    type="button"
                    onClick={() => submitStatus('not_available', row.medicineName, row)}
                    className="rounded-md border border-red-200 px-2 py-1 text-[11px] font-semibold text-red-800 hover:bg-red-50"
                  >
                    Mark Out
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteStatus(row.id)}
                    className="rounded-md border border-slate-200 p-1 text-slate-500 hover:bg-red-50 hover:text-red-700"
                    title="Remove status"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
