import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import {
  AlertTriangle,
  BookmarkPlus,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Mic,
  MicOff,
  Navigation,
  Phone,
  QrCode,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShoppingCart,
  Store,
  Table as TableIcon,
  Thermometer,
  Type,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import {
  formatArrivalDate,
  formatRelativeUpdateTime,
  getGoogleMapsDirectionsUrl,
  getGoogleMapsSearchTownUrl,
  haversineDistanceKm,
  INDIAN_CITY_CENTERS,
} from '../lib/domain.ts';
import { authFetch } from '../lib/firebase.ts';
import {
  buildResultSpokenSummary,
  buildSinglePharmacySpeech,
  SIMPLE_COPY,
  speakText,
  VOICE_LANG_OPTIONS,
} from '../lib/voice.ts';
import type {
  AppUser,
  DiscoveryResult,
  LiveShopStatus,
  LocationMatch,
  RealNearbyPharmacy,
  VoiceLang,
} from '../types/matrix.ts';
import { PharmacyMap } from './PharmacyMap.tsx';

interface PatientDashboardProps {
  user: AppUser | null;
  onInspectBatch: (batchId: number) => void;
  onRequireSignIn: () => void;
  onOpenScanner?: () => void;
  onAddToCart?: (item: DiscoveryResult) => void;
  onSaveMedicine?: (item: DiscoveryResult) => void;
  onReportSuspicious?: (prefill?: {
    batchId?: number | null;
    batchNumber?: string;
    qrCode?: string;
    medicineName?: string;
    pharmacyName?: string;
  }) => void;
  largeTextMode?: boolean;
  onToggleLargeText?: () => void;
  refreshSignal: number;
}

interface SpellcheckSuggestion {
  original: string;
  corrected: string;
  didYouMeanText: string;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const NEARBY_RADIUS_KM = 10;

// 5 overlapping search centers covering the town (center + N/S/E/W ~2.7 km offsets)
const MULTI_AREA_OFFSETS: Array<{ dLat: number; dLng: number }> = [
  { dLat: 0, dLng: 0 },
  { dLat: 0.024, dLng: 0 },
  { dLat: -0.024, dLng: 0 },
  { dLat: 0, dLng: 0.024 },
  { dLat: 0, dLng: -0.024 },
];

function isQuotaError(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return (
    text.includes('429') ||
    text.includes('RESOURCE_EXHAUSTED') ||
    text.includes('OVER_QUERY_LIMIT') ||
    text.toLowerCase().includes('quota')
  );
}

function extractPlaceLatLng(loc: unknown): { lat: number; lng: number } | null {
  if (!loc || typeof loc !== 'object') return null;
  const obj = loc as { lat?: number | (() => number); lng?: number | (() => number) };
  const lat = typeof obj.lat === 'function' ? obj.lat() : obj.lat;
  const lng = typeof obj.lng === 'function' ? obj.lng() : obj.lng;
  if (typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng)) {
    return { lat, lng };
  }
  return null;
}

function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function matchLiveStatusToPharmacy(
  pharmacy: RealNearbyPharmacy,
  statuses: LiveShopStatus[],
): LiveShopStatus | null {
  if (statuses.length === 0) return null;
  if (pharmacy.placeId) {
    const byId = statuses.find((s) => s.placeId && s.placeId === pharmacy.placeId);
    if (byId) return byId;
  }
  const pNorm = normalizeName(pharmacy.name);
  return (
    statuses.find((s) => {
      const sNorm = normalizeName(s.shopName);
      const nameClose = sNorm === pNorm || (pNorm.length > 4 && (sNorm.includes(pNorm) || pNorm.includes(sNorm)));
      const dist = haversineDistanceKm(pharmacy.lat, pharmacy.lng, s.latitude, s.longitude);
      return nameClose && dist <= 0.8;
    }) ?? null
  );
}

export function PatientDashboard({
  user,
  onInspectBatch,
  onRequireSignIn,
  onOpenScanner,
  onAddToCart,
  onSaveMedicine,
  onReportSuspicious,
  largeTextMode: controlledLargeText,
  onToggleLargeText,
  refreshSignal,
}: PatientDashboardProps) {
  const placesLib = useMapsLibrary('places');

  // Accessible / Illiterate-friendly simple icon mode + Large Text mode
  const [simpleMode, setSimpleMode] = useState(false);
  const [localLargeText, setLocalLargeText] = useState(false);
  const largeTextMode = controlledLargeText ?? localLargeText;
  const toggleLargeText = onToggleLargeText ?? (() => setLocalLargeText((v) => !v));

  // Voice & Multilingual state
  const [voiceLang, setVoiceLang] = useState<VoiceLang>('en-IN');
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  // Medicine input vs confirmed search query (for "Did you mean ...?" confirmation)
  const [draftQuery, setDraftQuery] = useState('');
  const [query, setQuery] = useState('');
  const [spellchecking, setSpellchecking] = useState(false);
  const [spellSuggestion, setSpellSuggestion] = useState<SpellcheckSuggestion | null>(null);
  const shouldSpeakNextResultsRef = useRef(false);

  // Filters & view mode
  const [availability, setAvailability] = useState('All');
  const [expiry, setExpiry] = useState('All');
  const [nameType, setNameType] = useState<'all' | 'brand' | 'generic'>('all');
  const [maxDistanceKm, setMaxDistanceKm] = useState(5000);
  const [viewMode, setViewMode] = useState<'split' | 'table'>('split');

  // Dynamic GPS & Geocoding Location State
  const [activeLocation, setActiveLocation] = useState<LocationMatch | null>(null);
  const [locationQuery, setLocationQuery] = useState('');
  const [locationMatches, setLocationMatches] = useState<LocationMatch[]>([]);
  const [searchingLocation, setSearchingLocation] = useState(false);
  const [detectingGps, setDetectingGps] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);

  // Google Places nearby pharmacies cache (by rounded lat,lng — avoids re-billing on filter changes)
  const placesCacheRef = useRef<Record<string, RealNearbyPharmacy[]>>({});
  const lastFailedLocationKeyRef = useRef<string | null>(null);
  const [basePlaces, setBasePlaces] = useState<RealNearbyPharmacy[]>([]);
  const [loadingRealPharmacies, setLoadingRealPharmacies] = useState(false);
  const [realPharmaciesError, setRealPharmaciesError] = useState<string | null>(null);
  const [selectedOsmId, setSelectedOsmId] = useState<string | null>(null);

  // Live shop statuses updated by signed-in pharmacies
  const [liveStatuses, setLiveStatuses] = useState<LiveShopStatus[]>([]);

  // Med Trace X Cold-Chain / Demo Network Inventory
  const [results, setResults] = useState<DiscoveryResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedItem, setSelectedItem] = useState<DiscoveryResult | null>(null);

  // Reservation modal
  const [reservingItem, setReservingItem] = useState<DiscoveryResult | null>(null);
  const [patientName, setPatientName] = useState(user?.fullName ?? '');
  const [patientPhone, setPatientPhone] = useState(user?.phone ?? '');
  const [reserveQty, setReserveQty] = useState(1);
  const [reserveNotes, setReserveNotes] = useState('');
  const [submittingRes, setSubmittingRes] = useState(false);
  const [reservationSuccess, setReservationSuccess] = useState<string | null>(null);

  const t = SIMPLE_COPY[voiceLang];

  useEffect(() => {
    if (user?.fullName && !patientName) setPatientName(user.fullName);
    if (user?.phone && !patientPhone) setPatientPhone(user.phone);
  }, [user]);

  // Load live shop medicine statuses from backend
  const loadLiveStatuses = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('medicine', query.trim());
      if (activeLocation) {
        params.set('lat', String(activeLocation.lat));
        params.set('lng', String(activeLocation.lng));
        params.set('radiusKm', '15');
      }
      const res = await fetch(`/api/pharmacy/live-statuses?${params.toString()}`);
      if (!res.ok) return;
      const json = (await res.json()) as { statuses?: LiveShopStatus[] };
      setLiveStatuses(json.statuses ?? []);
    } catch {
      // Ignore transient status fetch error
    }
  }, [query, activeLocation, refreshSignal]);

  useEffect(() => {
    loadLiveStatuses();
  }, [loadLiveStatuses]);

  // Multi-area Google Places search (merges 5 overlapping town areas & removes duplicates)
  const fetchNearbyGooglePlaces = useCallback(
    async (loc: LocationMatch) => {
      const coordKey = `${loc.lat.toFixed(3)},${loc.lng.toFixed(3)}`;

      if (placesCacheRef.current[coordKey]) {
        const cached = placesCacheRef.current[coordKey];
        setBasePlaces(cached);
        setSelectedOsmId(cached[0]?.osmId ?? null);
        setRealPharmaciesError(null);
        return;
      }

      if (lastFailedLocationKeyRef.current === coordKey) {
        return;
      }

      if (!placesLib) {
        // Fallback to server Overpass if Places library is not yet ready
        setLoadingRealPharmacies(true);
        setRealPharmaciesError(null);
        try {
          const res = await fetch(
            `/api/pharmacies/nearby?lat=${encodeURIComponent(String(loc.lat))}&lng=${encodeURIComponent(
              String(loc.lng),
            )}&radiusKm=${NEARBY_RADIUS_KM}`,
          );
          if (res.ok) {
            const json = (await res.json()) as { pharmacies?: RealNearbyPharmacy[] };
            const list = (json.pharmacies ?? []).sort((a, b) => a.distanceKm - b.distanceKm);
            setBasePlaces(list);
            setSelectedOsmId(list[0]?.osmId ?? null);
          }
        } catch {
          // Will upgrade once placesLib mounts
        } finally {
          setLoadingRealPharmacies(false);
        }
        return;
      }

      setLoadingRealPharmacies(true);
      setRealPharmaciesError(null);

      try {
        const areaPromises = MULTI_AREA_OFFSETS.map((offset) =>
          placesLib.Place.searchNearby({
            fields: [
              'id',
              'displayName',
              'formattedAddress',
              'location',
              'googleMapsURI',
              'businessStatus',
              'nationalPhoneNumber',
              'internationalPhoneNumber',
              'regularOpeningHours',
            ],
            includedTypes: ['pharmacy', 'drugstore'],
            maxResultCount: 20,
            rankPreference: placesLib.SearchNearbyRankPreference.DISTANCE,
            locationRestriction: {
              center: {
                lat: loc.lat + offset.dLat,
                lng: loc.lng + offset.dLng,
              },
              radius: 4500,
            },
          }),
        );

        const settled = await Promise.allSettled(areaPromises);

        // Check if any call hit quota / 429
        for (const item of settled) {
          if (item.status === 'rejected' && isQuotaError(item.reason)) {
            lastFailedLocationKeyRef.current = coordKey;
            window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
            setRealPharmaciesError(
              'Google Places daily Demo Key quota was reached. Use "See more in Google Maps" or switch to your own key.',
            );
            setLoadingRealPharmacies(false);
            return;
          }
        }

        const dedupByKey: Record<string, RealNearbyPharmacy> = {};
        let anySuccess = false;

        for (const item of settled) {
          if (item.status !== 'fulfilled') continue;
          anySuccess = true;
          const places = item.value?.places ?? [];
          for (const place of places) {
            const coords = extractPlaceLatLng(place.location);
            if (!coords) continue;
            const distanceKm = haversineDistanceKm(loc.lat, loc.lng, coords.lat, coords.lng);
            if (distanceKm > 15) continue;

            const name =
              (typeof place.displayName === 'string' && place.displayName.trim()) ||
              'Pharmacy / Medical Store';
            const placeId = place.id || undefined;
            const dedupKey =
              placeId ||
              `${normalizeName(name)}:${coords.lat.toFixed(4)}:${coords.lng.toFixed(4)}`;

            if (dedupByKey[dedupKey]) continue;

            const phone =
              place.nationalPhoneNumber || place.internationalPhoneNumber || null;

            dedupByKey[dedupKey] = {
              osmId: placeId || dedupKey,
              placeId,
              name,
              address: place.formattedAddress || loc.townName,
              phone,
              openingHours: place.regularOpeningHours?.weekdayDescriptions?.[0] ?? null,
              lat: coords.lat,
              lng: coords.lng,
              distanceKm,
              category: 'Google Places Pharmacy',
              googleMapsUri: place.googleMapsURI ?? null,
              businessStatus: place.businessStatus ?? null,
              stockStatus: 'Call to confirm',
              liveStatus: null,
              source: 'google_places',
            };
          }
        }

        if (!anySuccess) {
          const firstRejected = settled.find((s) => s.status === 'rejected') as
            | PromiseRejectedResult
            | undefined;
          throw firstRejected?.reason ?? new Error('Google Places search failed.');
        }

        const merged = Object.values(dedupByKey).sort((a, b) => a.distanceKm - b.distanceKm);
        placesCacheRef.current[coordKey] = merged;
        setBasePlaces(merged);
        setSelectedOsmId(merged[0]?.osmId ?? null);
      } catch (err) {
        lastFailedLocationKeyRef.current = coordKey;
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        setRealPharmaciesError(
          err instanceof Error
            ? err.message
            : 'Unable to load nearby pharmacies from Google Places API.',
        );
      } finally {
        setLoadingRealPharmacies(false);
      }
    },
    [placesLib],
  );

  // When placesLib finishes loading for an already selected location, upgrade results once
  useEffect(() => {
    if (!activeLocation || !placesLib) return;
    const coordKey = `${activeLocation.lat.toFixed(3)},${activeLocation.lng.toFixed(3)}`;
    if (!placesCacheRef.current[coordKey] && lastFailedLocationKeyRef.current !== coordKey) {
      fetchNearbyGooglePlaces(activeLocation);
    }
  }, [placesLib, activeLocation, fetchNearbyGooglePlaces]);

  // Combine Google Places pharmacies + live shop statuses into final sorted display list
  const realPharmacies = useMemo<RealNearbyPharmacy[]>(() => {
    const matchedStatusIds: Record<number, boolean> = {};

    const mergedFromPlaces = basePlaces.map((p) => {
      const live = matchLiveStatusToPharmacy(p, liveStatuses);
      if (live) {
        matchedStatusIds[live.id] = true;
        const mappedState: RealNearbyPharmacy['stockStatus'] =
          live.availabilityState === 'available'
            ? 'Available'
            : live.availabilityState === 'arriving'
              ? 'Arriving'
              : 'Not available';
        return {
          ...p,
          phone: p.phone || (live.shopPhone ? live.shopPhone : null),
          stockStatus: mappedState,
          liveStatus: live,
        };
      }
      return {
        ...p,
        stockStatus: 'Call to confirm' as const,
        liveStatus: null,
      };
    });

    // Also include registered shop statuses that aren't already matched to a Google Place
    const extraShops: RealNearbyPharmacy[] = [];
    const seenExtraShops: Record<string, boolean> = {};

    for (const st of liveStatuses) {
      if (matchedStatusIds[st.id]) continue;
      const shopKey = `${st.placeId || normalizeName(st.shopName)}`;
      if (seenExtraShops[shopKey]) continue;
      seenExtraShops[shopKey] = true;

      const dist = activeLocation
        ? haversineDistanceKm(activeLocation.lat, activeLocation.lng, st.latitude, st.longitude)
        : 0;
      if (activeLocation && dist > 15) continue;

      const mappedState: RealNearbyPharmacy['stockStatus'] =
        st.availabilityState === 'available'
          ? 'Available'
          : st.availabilityState === 'arriving'
            ? 'Arriving'
            : 'Not available';

      extraShops.push({
        osmId: st.placeId || `shop-status-${st.id}`,
        placeId: st.placeId || undefined,
        name: st.shopName,
        address: st.shopAddress || st.townName || 'Registered Pharmacy',
        phone: st.shopPhone || null,
        openingHours: null,
        lat: st.latitude,
        lng: st.longitude,
        distanceKm: dist,
        category: 'Registered Shop',
        stockStatus: mappedState,
        liveStatus: st,
        source: 'shop_status',
      });
    }

    // Prioritize shops with Available / Arriving updates or sort by distance
    return [...extraShops, ...mergedFromPlaces].sort((a, b) => a.distanceKm - b.distanceKm);
  }, [basePlaces, liveStatuses, activeLocation]);

  // Read results aloud when voice search or spellcheck confirmation requested it
  useEffect(() => {
    if (!shouldSpeakNextResultsRef.current || loadingRealPharmacies) return;
    if (!activeLocation && realPharmacies.length === 0) return;
    shouldSpeakNextResultsRef.current = false;
    const summary = buildResultSpokenSummary(
      realPharmacies,
      query,
      activeLocation?.townName || 'your area',
      voiceLang,
    );
    speakText(summary, voiceLang);
  }, [realPharmacies, loadingRealPharmacies, activeLocation, query, voiceLang]);

  const applySelectedLocation = useCallback(
    async (loc: LocationMatch) => {
      setActiveLocation(loc);
      setLocationMatches([]);
      setLocationError(null);
      setMaxDistanceKm(NEARBY_RADIUS_KM);
      await fetchNearbyGooglePlaces(loc);
    },
    [fetchNearbyGooglePlaces],
  );

  const handleUseMyLocation = useCallback(() => {
    if (!('geolocation' in navigator)) {
      setLocationError(
        'Browser geolocation is not supported on this device. Search Ballari, Guntakal, or any town manually.',
      );
      return;
    }

    setDetectingGps(true);
    setLocationError(null);

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        try {
          const res = await fetch(
            `/api/location/reverse?lat=${encodeURIComponent(String(lat))}&lng=${encodeURIComponent(
              String(lng),
            )}`,
          );
          if (res.status === 429) {
            window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
          }
          const json = (await res.json()) as { location?: LocationMatch; error?: string };
          if (res.ok && json.location) {
            setLocationQuery(json.location.townName);
            await applySelectedLocation(json.location);
          } else {
            await applySelectedLocation({
              townName: 'Current GPS Location',
              state: '',
              postcode: null,
              displayName: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
              lat,
              lng,
              source: 'gps',
            });
          }
        } catch {
          await applySelectedLocation({
            townName: 'Current GPS Location',
            state: '',
            postcode: null,
            displayName: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
            lat,
            lng,
            source: 'gps',
          });
        } finally {
          setDetectingGps(false);
        }
      },
      (geoErr) => {
        setDetectingGps(false);
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          setLocationError(
            'Location permission denied. Allow location access or tap Ballari / Guntakal below.',
          );
        } else if (geoErr.code === geoErr.TIMEOUT) {
          setLocationError('GPS timed out. Try again or tap Ballari / Guntakal below.');
        } else {
          setLocationError('Could not detect GPS. Enter any town or PIN code manually.');
        }
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 },
    );
  }, [applySelectedLocation]);

  // If user previously granted GPS permission, auto-center on their GPS location on load
  useEffect(() => {
    if (activeLocation) return;
    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'geolocation' })
        .then((status) => {
          if (status.state === 'granted') {
            handleUseMyLocation();
          }
        })
        .catch(() => {});
    }
  }, [activeLocation, handleUseMyLocation]);

  const searchManualLocation = async (rawQuery?: string) => {
    const q = (rawQuery ?? locationQuery).trim();
    if (q.length < 2) {
      setLocationError('Enter an Indian town name (e.g. Ballari, Guntakal) or 6-digit PIN code.');
      return;
    }

    setSearchingLocation(true);
    setLocationError(null);
    setLocationMatches([]);

    try {
      const res = await fetch(`/api/location/search?q=${encodeURIComponent(q)}`);
      if (res.status === 429) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      const json = (await res.json()) as { matches?: LocationMatch[]; error?: string };
      if (!res.ok) {
        throw new Error(json.error || 'Location lookup failed.');
      }
      const matches = json.matches ?? [];
      if (matches.length === 0) {
        setLocationError(
          `No town matched "${q}". Try Ballari, Guntakal, or a 6-digit PIN code.`,
        );
        return;
      }

      await applySelectedLocation(matches[0]);
      if (matches.length > 1) {
        setLocationMatches(matches.slice(1));
      }
    } catch (err) {
      setLocationError(err instanceof Error ? err.message : 'Unable to search location.');
    } finally {
      setSearchingLocation(false);
    }
  };

  const handleManualLocationSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await searchManualLocation();
  };

  const clearActiveLocation = () => {
    setActiveLocation(null);
    setBasePlaces([]);
    setRealPharmaciesError(null);
    setLocationMatches([]);
    setLocationQuery('');
    setLocationError(null);
    setMaxDistanceKm(5000);
  };

  // Spellcheck & mandatory "Did you mean ...?" confirmation before searching
  const runMedicineSpellcheckAndSearch = async (rawInput: string, speakResults: boolean) => {
    const trimmed = rawInput.trim();
    setVoiceError(null);
    if (!trimmed) {
      setSpellSuggestion(null);
      setQuery('');
      return;
    }

    setSpellchecking(true);
    try {
      const res = await fetch('/api/medicine/spellcheck', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: trimmed, lang: voiceLang }),
      });
      const data = (await res.json()) as {
        corrected?: string;
        needsConfirmation?: boolean;
        didYouMeanText?: string;
      };

      if (res.ok && data.needsConfirmation && data.corrected) {
        const promptText =
          data.didYouMeanText || `Did you mean ${data.corrected}?`;
        setSpellSuggestion({
          original: trimmed,
          corrected: data.corrected,
          didYouMeanText: promptText,
        });
        shouldSpeakNextResultsRef.current = speakResults;
        speakText(promptText, voiceLang);
        return;
      }

      const finalTerm = data.corrected?.trim() || trimmed;
      setSpellSuggestion(null);
      setDraftQuery(finalTerm);
      shouldSpeakNextResultsRef.current = speakResults;
      setQuery(finalTerm);
      if (speakResults && activeLocation) {
        // Trigger read-aloud even if query text stayed the same
        const summary = buildResultSpokenSummary(
          realPharmacies,
          finalTerm,
          activeLocation.townName,
          voiceLang,
        );
        speakText(summary, voiceLang);
      }
    } catch {
      setSpellSuggestion(null);
      shouldSpeakNextResultsRef.current = speakResults;
      setQuery(trimmed);
    } finally {
      setSpellchecking(false);
    }
  };

  const handleConfirmSpellSuggestion = (accepted: boolean) => {
    if (!spellSuggestion) return;
    const chosen = accepted ? spellSuggestion.corrected : spellSuggestion.original;
    setDraftQuery(chosen);
    setSpellSuggestion(null);
    shouldSpeakNextResultsRef.current = true;
    setQuery(chosen);
    if (activeLocation) {
      setTimeout(() => {
        const summary = buildResultSpokenSummary(
          realPharmacies,
          chosen,
          activeLocation.townName,
          voiceLang,
        );
        speakText(summary, voiceLang);
      }, 350);
    }
  };

  const handleMedicineSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await runMedicineSpellcheckAndSearch(draftQuery, false);
  };

  // Big Voice Microphone Search (Telugu, Kannada, Hindi, English)
  const handleToggleVoiceMic = () => {
    setVoiceError(null);
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRec) {
      setVoiceError(
        'Voice input is not supported in this browser. Please type the medicine name in the box.',
      );
      return;
    }

    try {
      const recognition = new SpeechRec();
      recognition.lang = voiceLang;
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;

      recognition.onresult = (event) => {
        const spoken = event.results?.[0]?.[0]?.transcript?.trim() ?? '';
        setListening(false);
        if (spoken) {
          setDraftQuery(spoken);
          runMedicineSpellcheckAndSearch(spoken, true);
        }
      };

      recognition.onerror = (ev) => {
        setListening(false);
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          setVoiceError('Microphone permission denied. Allow mic access in browser settings.');
        } else {
          setVoiceError('Could not hear clearly. Please tap the mic and speak again.');
        }
      };

      recognition.onend = () => {
        setListening(false);
      };

      recognitionRef.current = recognition;
      setListening(true);
      recognition.start();
    } catch {
      setListening(false);
      setVoiceError('Unable to start microphone right now.');
    }
  };

  const handleSpeakAllResults = () => {
    const summary = buildResultSpokenSummary(
      realPharmacies,
      query,
      activeLocation?.townName || 'your area',
      voiceLang,
    );
    speakText(summary, voiceLang);
  };

  const fetchDiscovery = async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        q: query,
        city: 'All',
        availability,
        expiry,
        nameType,
        maxDistanceKm: String(maxDistanceKm),
      });
      if (activeLocation) {
        params.set('userLat', String(activeLocation.lat));
        params.set('userLng', String(activeLocation.lng));
      }
      const res = await fetch(`/api/discovery/search?${params.toString()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Search failed');
      setResults(json.results ?? []);
      if (json.results?.length && !selectedItem) {
        setSelectedItem(json.results[0]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to search medicines.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchDiscovery();
    }, 180);
    return () => clearTimeout(timer);
  }, [
    query,
    availability,
    expiry,
    nameType,
    maxDistanceKm,
    activeLocation?.lat,
    activeLocation?.lng,
    refreshSignal,
  ]);

  const centerCoords = activeLocation
    ? { lat: activeLocation.lat, lng: activeLocation.lng }
    : INDIAN_CITY_CENTERS['Bengaluru'];

  const googleMapsSearchNearbyUrl = getGoogleMapsSearchTownUrl(
    activeLocation?.townName,
    activeLocation?.lat,
    activeLocation?.lng,
  );

  const handleReserveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reservingItem) return;
    if (!user) {
      onRequireSignIn();
      return;
    }
    setSubmittingRes(true);
    setReservationSuccess(null);
    try {
      const res = await authFetch('/api/reservations', {
        method: 'POST',
        body: JSON.stringify({
          inventoryId: reservingItem.inventoryId,
          quantity: reserveQty,
          patientName,
          patientPhone,
          notes: reserveNotes,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Reservation failed');
      setReservationSuccess(
        `Reservation confirmed (${json.reservation.reservationCode}) at ${reservingItem.pharmacyName}.`,
      );
      setReservingItem(null);
      await fetchDiscovery();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not complete reservation.');
    } finally {
      setSubmittingRes(false);
    }
  };

  const renderStatusBadge = (pharmacy: RealNearbyPharmacy) => {
    if (pharmacy.stockStatus === 'Available') {
      return (
        <div className="inline-flex flex-col items-end">
          <span className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white shadow-xs">
            <CheckCircle2 className="h-4 w-4" />
            {t.available}
          </span>
          {pharmacy.liveStatus?.updatedAt && (
            <span className="mt-1 text-[11px] text-slate-500">
              Updated {formatRelativeUpdateTime(pharmacy.liveStatus.updatedAt)}
            </span>
          )}
        </div>
      );
    }
    if (pharmacy.stockStatus === 'Arriving') {
      const formattedDate = formatArrivalDate(pharmacy.liveStatus?.arrivingDate);
      return (
        <div className="inline-flex flex-col items-end">
          <span className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950 shadow-xs">
            <CalendarClock className="h-4 w-4" />
            Arriving on {formattedDate}
          </span>
          {pharmacy.liveStatus?.updatedAt && (
            <span className="mt-1 text-[11px] text-slate-500">
              Updated {formatRelativeUpdateTime(pharmacy.liveStatus.updatedAt)}
            </span>
          )}
        </div>
      );
    }
    if (pharmacy.stockStatus === 'Not available') {
      return (
        <div className="inline-flex flex-col items-end">
          <span className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-3 py-1.5 text-xs font-bold text-white shadow-xs">
            <XCircle className="h-4 w-4" />
            {t.notAvailable}
          </span>
          {pharmacy.liveStatus?.updatedAt && (
            <span className="mt-1 text-[11px] text-slate-500">
              Updated {formatRelativeUpdateTime(pharmacy.liveStatus.updatedAt)}
            </span>
          )}
        </div>
      );
    }
    return (
      <div className="inline-flex flex-col items-end">
        <span className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-900">
          <Phone className="h-4 w-4" />
          Call to confirm
        </span>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Search, Voice & Google Maps Location Hero */}
      <div
        className={`rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-xs ${
          largeTextMode ? 'text-base' : ''
        }`}
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="text-xs font-semibold text-cyan-700">
              FIND. VERIFY. TRACK. TRUST. · Telugu, Kannada, Hindi & English Voice
            </div>
            <h1
              className={`mt-1 font-bold tracking-tight text-slate-900 ${
                largeTextMode ? 'text-2xl sm:text-3xl' : 'text-2xl'
              }`}
            >
              MedTraceX — Find & Verify Safe Medicines Near You
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onOpenScanner && (
              <button
                type="button"
                onClick={onOpenScanner}
                className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-cyan-800"
              >
                <QrCode className="h-4 w-4" />
                {t.scanQr}
              </button>
            )}
            {onReportSuspicious && (
              <button
                type="button"
                onClick={() => onReportSuspicious()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-800 hover:bg-red-100"
              >
                <ShieldAlert className="h-4 w-4" />
                {t.reportSuspicious}
              </button>
            )}
            <button
              type="button"
              onClick={toggleLargeText}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition-colors ${
                largeTextMode
                  ? 'border-[#0b162c] bg-[#0b162c] text-white'
                  : 'border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100'
              }`}
            >
              <Type className="h-4 w-4" />
              {t.largeText}
            </button>
            {/* Simple / Illiterate-Friendly Big-Icon View Toggle */}
            <button
              type="button"
              onClick={() => setSimpleMode((v) => !v)}
              className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors ${
                simpleMode
                  ? 'border-emerald-600 bg-emerald-600 text-white'
                  : 'border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100'
              }`}
            >
              <Eye className="h-4 w-4" />
              {simpleMode ? `${t.easyMode}: ON` : t.easyMode}
            </button>

            {!simpleMode && (
              <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setViewMode('split')}
                  className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    viewMode === 'split'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <MapIcon className="h-3.5 w-3.5" />
                  Map & Cards
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('table')}
                  className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    viewMode === 'table'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <TableIcon className="h-3.5 w-3.5" />
                  Table
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Language Selector + Big Voice Microphone Bar */}
        <div className="mt-5 rounded-2xl border border-cyan-200 bg-gradient-to-r from-cyan-50/70 to-emerald-50/60 p-4">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            {/* 4 Large Language Buttons */}
            <div className="flex flex-wrap items-center gap-2">
              {VOICE_LANG_OPTIONS.map((opt) => (
                <button
                  key={opt.code}
                  type="button"
                  onClick={() => setVoiceLang(opt.code)}
                  className={`rounded-xl px-4 py-2.5 text-sm font-bold transition-all ${
                    voiceLang === opt.code
                      ? 'bg-[#0b162c] text-white shadow-sm ring-2 ring-cyan-500'
                      : 'border border-slate-200 bg-white text-slate-800 hover:border-cyan-400'
                  }`}
                >
                  {opt.nativeLabel}
                </button>
              ))}
            </div>

            {/* Huge Accessible Microphone Button + Read Aloud Button */}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleToggleVoiceMic}
                className={`inline-flex items-center justify-center gap-3 rounded-2xl px-6 py-3.5 text-base font-extrabold text-white shadow-md transition-all ${
                  listening
                    ? 'animate-pulse bg-red-600 ring-4 ring-red-200'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                {listening ? <MicOff className="h-6 w-6" /> : <Mic className="h-6 w-6" />}
                <span>{listening ? t.listening : t.tapSpeak}</span>
              </button>

              <button
                type="button"
                onClick={handleSpeakAllResults}
                className="inline-flex items-center gap-2 rounded-2xl border border-slate-300 bg-white px-4 py-3.5 text-sm font-bold text-slate-900 shadow-xs hover:bg-slate-50"
                title="Read nearby pharmacy results aloud"
              >
                <Volume2 className="h-5 w-5 text-cyan-700" />
                <span>{t.listen}</span>
              </button>
            </div>
          </div>

          {voiceError && (
            <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900">
              {voiceError}
            </div>
          )}

          {/* Mandatory "Did you mean ...?" Confirmation with Voice + Big Yes/No Buttons */}
          {spellSuggestion && (
            <div className="mt-4 rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 shadow-sm">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => speakText(spellSuggestion.didYouMeanText, voiceLang)}
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-slate-950 hover:bg-amber-400"
                    title="Hear question again"
                  >
                    <Volume2 className="h-6 w-6" />
                  </button>
                  <div>
                    <div className="text-base sm:text-lg font-extrabold text-slate-900">
                      {spellSuggestion.didYouMeanText}
                    </div>
                    <div className="text-xs text-slate-600">
                      Heard: &quot;{spellSuggestion.original}&quot; →{' '}
                      <span className="font-bold text-slate-900">
                        {spellSuggestion.corrected}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => handleConfirmSpellSuggestion(true)}
                    className="inline-flex min-w-[110px] items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-3 text-base font-extrabold text-white shadow-sm hover:bg-emerald-700"
                  >
                    <Check className="h-5 w-5" />
                    {t.yes}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleConfirmSpellSuggestion(false)}
                    className="inline-flex min-w-[110px] items-center justify-center gap-2 rounded-xl bg-red-600 px-5 py-3 text-base font-extrabold text-white shadow-sm hover:bg-red-700"
                  >
                    <X className="h-5 w-5" />
                    {t.no}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Location Controls: GPS + Any Indian Town / PIN Search (incl. Ballari, Guntakal) */}
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/80 p-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <button
              type="button"
              onClick={handleUseMyLocation}
              disabled={detectingGps}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-700 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-cyan-800 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <LocateFixed className={`h-5 w-5 ${detectingGps ? 'animate-spin' : ''}`} />
              <span>{detectingGps ? 'Finding GPS...' : t.myLocation}</span>
            </button>

            <form onSubmit={handleManualLocationSubmit} className="flex flex-1 gap-2">
              <div className="relative flex-1">
                <MapPin className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={locationQuery}
                  onChange={(e) => setLocationQuery(e.target.value)}
                  placeholder="Search Ballari, Guntakal, or any town / PIN code..."
                  className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-cyan-600 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={searchingLocation}
                className="rounded-xl bg-[#0b162c] px-4 py-2.5 text-xs sm:text-sm font-bold text-white transition-colors hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {searchingLocation ? 'Finding...' : 'Search Town'}
              </button>
            </form>
          </div>

          {/* Quick Town Shortcuts */}
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[11px] font-medium text-slate-500">Towns:</span>
            {['Ballari', 'Guntakal', 'Bengaluru', 'Hyderabad', 'Mumbai'].map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => {
                  setLocationQuery(preset);
                  searchManualLocation(preset);
                }}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 transition-colors hover:border-cyan-500 hover:bg-cyan-50"
              >
                {preset}
              </button>
            ))}

            <a
              href={googleMapsSearchNearbyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-cyan-300 bg-white px-3 py-1.5 text-xs font-bold text-cyan-900 hover:bg-cyan-50"
            >
              <Navigation className="h-3.5 w-3.5" />
              {t.seeMoreMaps}
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>

          {locationMatches.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-2.5 text-xs">
              <span className="text-[11px] text-slate-500">Other matches:</span>
              {locationMatches.map((m, idx) => (
                <button
                  key={`${m.lat}-${m.lng}-${idx}`}
                  type="button"
                  onClick={() => applySelectedLocation(m)}
                  className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700 hover:border-cyan-400 hover:bg-cyan-50"
                >
                  {m.townName}
                  {m.state ? `, ${m.state}` : ''}
                </button>
              ))}
            </div>
          )}

          {activeLocation && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cyan-200 bg-cyan-50/70 px-3.5 py-2 text-xs text-cyan-950">
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4 shrink-0 text-cyan-700" />
                <span className="font-bold">
                  {activeLocation.townName}
                  {activeLocation.state ? `, ${activeLocation.state}` : ''}
                  {activeLocation.postcode ? ` · PIN ${activeLocation.postcode}` : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={clearActiveLocation}
                className="rounded-md border border-cyan-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-cyan-900 hover:bg-cyan-100"
              >
                Clear Town
              </button>
            </div>
          )}

          {locationError && (
            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {locationError}
            </div>
          )}
        </div>

        {/* Medicine Text Input (triggers spellcheck + "Did you mean ...?" before searching) */}
        <form onSubmit={handleMedicineSearchSubmit} className="mt-4 flex flex-col gap-3 md:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={draftQuery}
              onChange={(e) => setDraftQuery(e.target.value)}
              placeholder={t.searchPlaceholder}
              className="w-full rounded-xl border border-slate-300 bg-slate-50 py-3 pl-10 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-cyan-600 focus:bg-white focus:outline-none"
            />
            {draftQuery && (
              <button
                type="button"
                onClick={() => {
                  setDraftQuery('');
                  setQuery('');
                  setSpellSuggestion(null);
                }}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <button
            type="submit"
            disabled={spellchecking}
            className="rounded-xl bg-[#0b162c] px-5 py-3 text-sm font-bold text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
          >
            {spellchecking ? 'Checking...' : 'Find Medicine'}
          </button>
          <div className="flex flex-wrap items-center gap-2">
            {['Dolo 650', 'Paracetamol', 'Insulin Glargine', 'Augmentin'].map((med) => (
              <button
                key={med}
                type="button"
                onClick={() => {
                  setDraftQuery(med);
                  setSpellSuggestion(null);
                  setQuery(med);
                }}
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-bold text-slate-800 transition-colors hover:border-cyan-400 hover:bg-cyan-50 whitespace-nowrap"
              >
                {med}
              </button>
            ))}
          </div>
        </form>

        {/* Advanced Filters (Hidden in Simple Icon Mode for illiterate users) */}
        {!simpleMode && (
          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-4">
            <div>
              <label className="block text-[11px] font-medium text-slate-500">Name Match</label>
              <select
                value={nameType}
                onChange={(e) => setNameType(e.target.value as 'all' | 'brand' | 'generic')}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              >
                <option value="all">Brand & Generic</option>
                <option value="brand">Brand Name Only</option>
                <option value="generic">Generic / Salt Only</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500">Availability</label>
              <select
                value={availability}
                onChange={(e) => setAvailability(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              >
                <option value="All">All Records (incl. Alerts)</option>
                <option value="Available Only">Safe & Available Only</option>
                <option value="In Stock">In Stock</option>
                <option value="Low Stock">Low Stock</option>
                <option value="Out of Stock">Out of Stock</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500">Expiry Status</label>
              <select
                value={expiry}
                onChange={(e) => setExpiry(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              >
                <option value="All">All Expiry Windows</option>
                <option value="Valid">Valid (&gt;90 days)</option>
                <option value="Expiring Soon">Expiring Soon (≤90 days)</option>
                <option value="Expired">Expired (Blocked)</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500">
                Demo / Network Radius
              </label>
              <select
                value={maxDistanceKm}
                onChange={(e) => setMaxDistanceKm(Number(e.target.value))}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              >
                <option value={10}>Within 10 km</option>
                <option value={25}>Within 25 km</option>
                <option value={50}>Within 50 km</option>
                <option value={5000}>All India (Include Demo Network)</option>
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Clinical Safety Protocol Banner */}
      {!simpleMode && (
        <div
          className={`flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-slate-700 ${
            largeTextMode ? 'text-sm' : 'text-xs'
          }`}
        >
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-cyan-700" />
          <div>
            <span className="font-semibold text-slate-900">Clinical Safety Protocol:</span> Shops
            that have not updated stock show <span className="font-semibold">Call to confirm</span>{' '}
            with a Call button. Sample cold-chain batch inventory records are labeled{' '}
            <span className="font-semibold">Demo</span>. MedTraceX never recommends dosages or
            substitutes medicines automatically.
          </div>
        </div>
      )}

      {reservationSuccess && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            <span>{reservationSuccess}</span>
          </div>
          <button
            onClick={() => setReservationSuccess(null)}
            className="text-xs font-medium text-emerald-800 underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      {/* SIMPLE / ILLITERATE-FRIENDLY VISUAL MODE */}
      {simpleMode ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7 space-y-4">
            {!activeLocation && liveStatuses.length === 0 ? (
              <div className="rounded-2xl border-2 border-dashed border-cyan-300 bg-white p-8 text-center">
                <LocateFixed className="mx-auto h-12 w-12 text-cyan-700" />
                <div className="mt-3 text-lg font-extrabold text-slate-900">
                  {t.myLocation}
                </div>
                <button
                  type="button"
                  onClick={handleUseMyLocation}
                  className="mt-4 inline-flex items-center gap-2 rounded-2xl bg-cyan-700 px-6 py-4 text-base font-extrabold text-white shadow-md hover:bg-cyan-800"
                >
                  <LocateFixed className="h-6 w-6" />
                  {t.myLocation}
                </button>
              </div>
            ) : loadingRealPharmacies ? (
              <div className="space-y-3">
                {[1, 2, 3].map((n) => (
                  <div
                    key={n}
                    className="h-32 animate-pulse rounded-2xl border border-slate-200 bg-white"
                  />
                ))}
              </div>
            ) : (
              <div className="space-y-4">
                {realPharmacies.map((p) => {
                  const statusColorBorder =
                    p.stockStatus === 'Available'
                      ? 'border-emerald-500 bg-emerald-50/40'
                      : p.stockStatus === 'Arriving'
                        ? 'border-amber-500 bg-amber-50/40'
                        : p.stockStatus === 'Not available'
                          ? 'border-red-500 bg-red-50/40'
                          : 'border-slate-300 bg-white';

                  const StatusIcon =
                    p.stockStatus === 'Available'
                      ? CheckCircle2
                      : p.stockStatus === 'Arriving'
                        ? CalendarClock
                        : p.stockStatus === 'Not available'
                          ? XCircle
                          : Phone;

                  const iconBg =
                    p.stockStatus === 'Available'
                      ? 'bg-emerald-600 text-white'
                      : p.stockStatus === 'Arriving'
                        ? 'bg-amber-500 text-slate-950'
                        : p.stockStatus === 'Not available'
                          ? 'bg-red-600 text-white'
                          : 'bg-amber-100 text-amber-900';

                  return (
                    <div
                      key={p.osmId}
                      onClick={() => setSelectedOsmId(p.osmId)}
                      className={`rounded-2xl border-2 p-5 shadow-xs transition-all ${statusColorBorder}`}
                    >
                      <div className="flex items-center gap-4">
                        <div
                          className={`flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl ${iconBg}`}
                        >
                          <StatusIcon className="h-9 w-9" />
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="truncate text-lg font-extrabold text-slate-900">
                            {p.name}
                          </div>
                          <div className="mt-0.5 font-mono-tabular text-sm font-bold text-slate-700">
                            {p.distanceKm} km
                          </div>
                          <div className="mt-1 text-base font-extrabold">
                            {p.stockStatus === 'Available' && (
                              <span className="text-emerald-700">{t.available}</span>
                            )}
                            {p.stockStatus === 'Arriving' && (
                              <span className="text-amber-800">
                                {t.arrivingLabel}{' '}
                                {formatArrivalDate(p.liveStatus?.arrivingDate)}
                              </span>
                            )}
                            {p.stockStatus === 'Not available' && (
                              <span className="text-red-700">{t.notAvailable}</span>
                            )}
                            {p.stockStatus === 'Call to confirm' && (
                              <span className="text-amber-900">{t.callToConfirm}</span>
                            )}
                          </div>
                          {p.liveStatus?.updatedAt && (
                            <div className="text-xs text-slate-500">
                              {formatRelativeUpdateTime(p.liveStatus.updatedAt)}
                            </div>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            speakText(buildSinglePharmacySpeech(p, query, voiceLang), voiceLang);
                          }}
                          className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-slate-300 bg-white text-cyan-800 shadow-xs hover:bg-cyan-50"
                          aria-label="Listen"
                        >
                          <Volume2 className="h-7 w-7" />
                        </button>
                      </div>

                      <div className="mt-4 grid grid-cols-2 gap-3">
                        {p.phone ? (
                          <a
                            href={`tel:${p.phone}`}
                            onClick={(e) => e.stopPropagation()}
                            className="flex items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3.5 text-base font-extrabold text-white shadow-xs hover:bg-emerald-700"
                          >
                            <Phone className="h-5 w-5" />
                            {t.call}
                          </a>
                        ) : (
                          <a
                            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                              `${p.name} ${activeLocation?.townName ?? ''}`,
                            )}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="flex items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-100 py-3.5 text-sm font-extrabold text-amber-950"
                          >
                            <Phone className="h-5 w-5" />
                            {t.call}
                          </a>
                        )}

                        <a
                          href={getGoogleMapsDirectionsUrl(
                            p.lat,
                            p.lng,
                            activeLocation?.lat ?? null,
                            activeLocation?.lng ?? null,
                          )}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="flex items-center justify-center gap-2 rounded-xl bg-[#0b162c] py-3.5 text-base font-extrabold text-white shadow-xs hover:bg-slate-800"
                        >
                          <Navigation className="h-5 w-5" />
                          {t.directions}
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="lg:col-span-5">
            <div className="sticky top-6 h-[540px]">
              <PharmacyMap
                results={results}
                realPharmacies={realPharmacies}
                selectedInventoryId={selectedItem?.inventoryId ?? null}
                selectedOsmId={selectedOsmId}
                onSelectResult={(item) => setSelectedItem(item)}
                onSelectRealPharmacy={(p) => setSelectedOsmId(p.osmId)}
                centerLat={centerCoords.lat}
                centerLng={centerCoords.lng}
                hasActiveLocation={Boolean(activeLocation)}
                activeLocationLabel={activeLocation?.townName}
                radiusKm={NEARBY_RADIUS_KM}
              />
            </div>
          </div>
        </div>
      ) : viewMode === 'split' ? (
        /* STANDARD SPLIT MAP & CARDS VIEW */
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7 space-y-6">
            {/* SECTION A: Real Nearby Pharmacies (Google Places Multi-Area + Live Shop Statuses) */}
            {(activeLocation || realPharmacies.length > 0) && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wide text-emerald-700">
                      Google Places API (Multi-Area Merged) & Live Shop Status
                    </div>
                    <h2 className="text-base font-bold text-slate-900">
                      {activeLocation
                        ? `Pharmacies near ${activeLocation.townName} (Sorted by Distance)`
                        : 'Live Updated Pharmacies'}
                    </h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800">
                      {loadingRealPharmacies
                        ? 'Searching areas...'
                        : `${realPharmacies.length} pharmacies`}
                    </span>
                    <a
                      href={googleMapsSearchNearbyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg bg-[#0b162c] px-3 py-1 text-xs font-semibold text-white hover:bg-slate-800"
                    >
                      See more in Google Maps
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>

                {loadingRealPharmacies ? (
                  <div className="grid grid-cols-1 gap-3">
                    {[1, 2, 3].map((n) => (
                      <div
                        key={n}
                        className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white"
                      />
                    ))}
                  </div>
                ) : realPharmaciesError ? (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
                    <div className="font-semibold">{realPharmaciesError}</div>
                    <a
                      href={googleMapsSearchNearbyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-[#0b162c] px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      <Navigation className="h-3.5 w-3.5" />
                      See more in Google Maps
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                ) : realPharmacies.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 bg-white p-5 text-xs text-slate-600">
                    <div className="font-semibold text-slate-900">
                      No pharmacies returned in this area yet.
                    </div>
                    <a
                      href={googleMapsSearchNearbyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[#0b162c] px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                    >
                      <Navigation className="h-3.5 w-3.5" />
                      See more in Google Maps
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {realPharmacies.map((pharmacy) => {
                      const googleMapsUrl = getGoogleMapsDirectionsUrl(
                        pharmacy.lat,
                        pharmacy.lng,
                        activeLocation?.lat ?? null,
                        activeLocation?.lng ?? null,
                      );
                      const isSelected = selectedOsmId === pharmacy.osmId;
                      return (
                        <div
                          key={pharmacy.osmId}
                          onClick={() => setSelectedOsmId(pharmacy.osmId)}
                          className={`cursor-pointer rounded-xl border bg-white p-4 transition-colors ${
                            isSelected
                              ? 'border-emerald-600 ring-1 ring-emerald-600'
                              : 'border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-800">
                                  <Store className="h-3 w-3" />
                                  {pharmacy.source === 'shop_status'
                                    ? 'Registered Pharmacy'
                                    : 'Google Places'}
                                </span>
                                {pharmacy.liveStatus?.medicineName && (
                                  <span className="rounded-md bg-cyan-50 px-2 py-0.5 font-bold text-cyan-800">
                                    {pharmacy.liveStatus.medicineName}
                                  </span>
                                )}
                              </div>
                              <h3 className="mt-1 text-base font-bold text-slate-900">
                                {pharmacy.name}
                              </h3>
                              <div className="mt-0.5 text-xs text-slate-600">
                                <span className="font-mono-tabular font-semibold text-slate-900">
                                  {pharmacy.distanceKm} km away
                                </span>
                                <span className="mx-1.5 text-slate-300">·</span>
                                <span>{pharmacy.address}</span>
                              </div>
                            </div>

                            {renderStatusBadge(pharmacy)}
                          </div>

                          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              {pharmacy.phone ? (
                                <a
                                  href={`tel:${pharmacy.phone}`}
                                  onClick={(e) => e.stopPropagation()}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700"
                                >
                                  <Phone className="h-3.5 w-3.5" />
                                  Call {pharmacy.phone}
                                </a>
                              ) : (
                                <a
                                  href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                                    `${pharmacy.name} ${activeLocation?.townName ?? ''}`,
                                  )}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 font-semibold text-amber-900 hover:bg-amber-100"
                                >
                                  <Phone className="h-3.5 w-3.5" />
                                  Call / Find Phone
                                </a>
                              )}
                              {pharmacy.openingHours && (
                                <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                                  <Clock className="h-3 w-3" />
                                  {pharmacy.openingHours}
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  speakText(
                                    buildSinglePharmacySpeech(pharmacy, query, voiceLang),
                                    voiceLang,
                                  );
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-cyan-800 hover:bg-cyan-50"
                                title="Read status aloud"
                              >
                                <Volume2 className="h-3.5 w-3.5" />
                                Listen
                              </button>
                              <a
                                href={googleMapsUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0b162c] px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
                              >
                                <Navigation className="h-3.5 w-3.5" />
                                Navigate
                                <ExternalLink className="h-3 w-3 opacity-75" />
                              </a>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* SECTION B: Demo & Registered Cold-Chain Inventory */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-md bg-violet-100 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-violet-800">
                      Demo
                    </span>
                    <span className="text-xs font-medium text-slate-500">
                      MedTraceX Verified & Sample Batch Network
                    </span>
                  </div>
                  <h2 className="mt-0.5 text-base font-bold text-slate-900">
                    Batch Traceability & Temperature Telemetry Records
                  </h2>
                </div>
                {activeLocation && maxDistanceKm < 5000 && results.length === 0 && (
                  <button
                    type="button"
                    onClick={() => setMaxDistanceKm(5000)}
                    className="rounded-lg border border-violet-200 bg-violet-50 px-3 py-1.5 text-xs font-semibold text-violet-800 hover:bg-violet-100"
                  >
                    View All India Demo Records
                  </button>
                )}
              </div>

              {loading ? (
                <div className="grid grid-cols-1 gap-4">
                  {[1, 2, 3].map((n) => (
                    <div
                      key={n}
                      className="h-44 animate-pulse rounded-xl border border-slate-200 bg-white"
                    />
                  ))}
                </div>
              ) : results.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
                  <div className="text-sm font-semibold text-slate-900">
                    No MedTraceX batch records within {maxDistanceKm} km
                    {activeLocation ? ` of ${activeLocation.townName}` : ''}
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    Demo cold-chain sample pharmacies are located in Bengaluru, Mumbai, New Delhi,
                    Hyderabad, and Chennai. Switch Demo / Network Radius to &quot;All India&quot; to
                    inspect Demo batch traceability.
                  </p>
                </div>
              ) : (
                results.map((item) => {
                  const isDemo = Boolean(
                    item.batchSample || item.inventorySample || item.pharmacySample,
                  );
                  const googleMapsUrl = getGoogleMapsDirectionsUrl(
                    item.pharmacyLat,
                    item.pharmacyLng,
                    activeLocation?.lat ?? null,
                    activeLocation?.lng ?? null,
                  );
                  return (
                    <div
                      key={item.inventoryId}
                      onClick={() => setSelectedItem(item)}
                      className={`cursor-pointer rounded-xl border bg-white p-5 transition-colors ${
                        selectedItem?.inventoryId === item.inventoryId
                          ? 'border-cyan-600 ring-1 ring-cyan-600'
                          : 'border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                            <span
                              className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                                isDemo
                                  ? 'bg-violet-100 text-violet-800'
                                  : 'bg-cyan-100 text-cyan-800'
                              }`}
                            >
                              {isDemo ? 'Demo' : 'Live Entry'}
                            </span>
                            <span>{item.genericName}</span>
                            <span>·</span>
                            <span>{item.dosageForm}</span>
                          </div>
                          <h3
                            className={`mt-1 font-bold text-slate-900 ${
                              largeTextMode ? 'text-lg' : 'text-base'
                            }`}
                          >
                            {item.brandName} ({item.strength})
                          </h3>
                          <div
                            className={`mt-0.5 text-slate-600 ${
                              largeTextMode ? 'text-sm' : 'text-xs'
                            }`}
                          >
                            {item.pharmacyName} ({item.pharmacyCity})
                            <span className="mx-1.5">·</span>
                            <span className="font-mono-tabular font-medium text-slate-800">
                              {item.distanceKm} km away
                            </span>
                          </div>
                        </div>

                        <div className="text-right">
                          <div
                            className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                              item.availabilityStatus === 'In Stock'
                                ? 'text-emerald-700'
                                : item.availabilityStatus === 'Low Stock'
                                  ? 'text-amber-700'
                                  : 'text-red-700'
                            }`}
                          >
                            {item.safetyBlocked ? (
                              <ShieldAlert className="h-4 w-4" />
                            ) : (
                              <CheckCircle2 className="h-4 w-4" />
                            )}
                            <span>{item.availabilityStatus}</span>
                            <span className="font-mono-tabular">
                              ({item.stockQuantity} units)
                            </span>
                          </div>
                          <div className="mt-0.5 font-mono-tabular text-sm font-bold text-slate-900">
                            ₹{item.unitPriceInr.toFixed(2)}
                          </div>
                        </div>
                      </div>

                      {item.warnings.length > 0 && (
                        <div
                          className={`mt-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                            item.safetyBlocked
                              ? 'border-red-200 bg-red-50 text-red-900'
                              : 'border-amber-200 bg-amber-50 text-amber-900'
                          }`}
                        >
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <div>{item.warnings.join(' ')}</div>
                        </div>
                      )}

                      <div
                        className={`mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-3 sm:grid-cols-4 ${
                          largeTextMode ? 'text-sm' : 'text-xs'
                        }`}
                      >
                        <div>
                          <div className="text-slate-500">Batch Number</div>
                          <div className="mt-0.5 font-mono-tabular font-semibold text-slate-900">
                            {item.batchNumber}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500">Mfg / Expiry</div>
                          <div className="mt-0.5 font-mono-tabular text-slate-800">
                            {item.manufacturingDate} / {item.expiryDate}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {item.expiryInfo.classification}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500">Storage Temp & Humidity</div>
                          <div
                            className={`mt-0.5 flex items-center gap-1 font-mono-tabular font-semibold ${
                              item.tempStatus === 'Normal'
                                ? 'text-emerald-700'
                                : item.tempStatus === 'Warning'
                                  ? 'text-amber-700'
                                  : item.tempStatus === 'Out of Range'
                                    ? 'text-red-700'
                                    : 'text-slate-600'
                            }`}
                          >
                            <Thermometer className="h-3.5 w-3.5" />
                            <span>
                              {item.currentTempC !== null ? `${item.currentTempC}°C` : 'Unavailable'}
                              {item.currentHumidityPct !== null &&
                              item.currentHumidityPct !== undefined
                                ? ` · ${item.currentHumidityPct}% RH`
                                : ''}
                            </span>
                          </div>
                          <div className="font-mono-tabular text-[11px] text-slate-500">
                            Req {item.storageMinC}–{item.storageMaxC}°C · {item.tempStatus}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500">Supply Source</div>
                          <div className="mt-0.5 truncate font-medium text-slate-800">
                            {item.manufacturerName}
                          </div>
                          <div className="truncate text-[11px] text-slate-500">
                            via {item.distributorName}
                          </div>
                        </div>
                      </div>

                      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                        <div className="flex items-center gap-3 text-xs text-slate-600">
                          <span className="inline-flex items-center gap-1 font-mono-tabular">
                            <Phone className="h-3.5 w-3.5 text-slate-400" />
                            {item.pharmacyPhone}
                          </span>
                          <span className="hidden sm:inline text-slate-300">·</span>
                          <span className="hidden sm:inline truncate max-w-[180px]">
                            {item.pharmacyAddress}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <a
                            href={googleMapsUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <Navigation className="h-3.5 w-3.5" />
                            Navigate
                            <ExternalLink className="h-3 w-3 text-slate-400" />
                          </a>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onInspectBatch(item.batchId);
                            }}
                            className="rounded-lg border border-cyan-200 bg-cyan-50 px-2.5 py-1.5 text-xs font-semibold text-cyan-800 hover:bg-cyan-100 whitespace-nowrap"
                          >
                            Trace
                          </button>
                          {onSaveMedicine && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSaveMedicine(item);
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                              title="Save medicine & refill reminder"
                            >
                              <BookmarkPlus className="h-3.5 w-3.5 text-cyan-700" />
                              Save
                            </button>
                          )}
                          {onReportSuspicious && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onReportSuspicious({
                                  batchId: item.batchId,
                                  batchNumber: item.batchNumber,
                                  qrCode: item.qrCode,
                                  medicineName: `${item.brandName} (${item.strength})`,
                                  pharmacyName: item.pharmacyName,
                                });
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 whitespace-nowrap"
                              title="Report suspicious packaging or storage issue"
                            >
                              <ShieldAlert className="h-3.5 w-3.5" />
                              Report
                            </button>
                          )}
                          {onAddToCart && (
                            <button
                              type="button"
                              disabled={item.safetyBlocked || item.stockQuantity <= 0}
                              onClick={(e) => {
                                e.stopPropagation();
                                onAddToCart(item);
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap"
                            >
                              <ShoppingCart className="h-3.5 w-3.5" />
                              Add to Cart
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={item.safetyBlocked || item.stockQuantity <= 0}
                            onClick={(e) => {
                              e.stopPropagation();
                              setReservingItem(item);
                            }}
                            className="rounded-lg bg-[#0b162c] px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 whitespace-nowrap"
                          >
                            {item.safetyBlocked ? 'Blocked' : 'Reserve'}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Sticky Google Map Panel */}
          <div className="lg:col-span-5">
            <div className="sticky top-6 h-[540px]">
              <PharmacyMap
                results={results}
                realPharmacies={realPharmacies}
                selectedInventoryId={selectedItem?.inventoryId ?? null}
                selectedOsmId={selectedOsmId}
                onSelectResult={(item) => setSelectedItem(item)}
                onSelectRealPharmacy={(p) => setSelectedOsmId(p.osmId)}
                centerLat={centerCoords.lat}
                centerLng={centerCoords.lng}
                hasActiveLocation={Boolean(activeLocation)}
                activeLocationLabel={
                  activeLocation
                    ? `${activeLocation.townName}${activeLocation.state ? `, ${activeLocation.state}` : ''}`
                    : undefined
                }
                radiusKm={NEARBY_RADIUS_KM}
              />
            </div>
          </div>
        </div>
      ) : (
        /* High-Density Table Mode */
        <div className="space-y-6">
          {(activeLocation || realPharmacies.length > 0) && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-emerald-50/70 px-4 py-3">
                <div className="text-xs font-bold text-emerald-900">
                  Pharmacies {activeLocation ? `near ${activeLocation.townName}` : ''} (Sorted by
                  Distance)
                </div>
                <a
                  href={googleMapsSearchNearbyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-bold text-cyan-800 underline"
                >
                  {t.seeMoreMaps}
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
              {realPharmacies.length === 0 ? (
                <div className="p-6 text-xs text-slate-600">
                  No pharmacies found nearby. Try &quot;See more in Google Maps&quot;.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Pharmacy</th>
                      <th className="px-4 py-3 font-semibold">Address & Phone</th>
                      <th className="px-4 py-3 font-semibold">Distance</th>
                      <th className="px-4 py-3 font-semibold">Medicine Status</th>
                      <th className="px-4 py-3 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {realPharmacies.map((p) => (
                      <tr key={p.osmId} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">{p.name}</div>
                          <div className="text-[11px] text-emerald-700">{p.category}</div>
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          <div>{p.address}</div>
                          {p.phone && (
                            <a
                              href={`tel:${p.phone}`}
                              className="font-mono-tabular text-[11px] font-bold text-emerald-700 hover:underline"
                            >
                              {p.phone}
                            </a>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono-tabular font-semibold text-slate-900">
                          {p.distanceKm} km
                        </td>
                        <td className="px-4 py-3">{renderStatusBadge(p)}</td>
                        <td className="px-4 py-3 text-right">
                          <a
                            href={getGoogleMapsDirectionsUrl(
                              p.lat,
                              p.lng,
                              activeLocation?.lat ?? null,
                              activeLocation?.lng ?? null,
                            )}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-md bg-[#0b162c] px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800"
                          >
                            <Navigation className="h-3 w-3" />
                            Navigate
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 bg-violet-50/70 px-4 py-3">
              <div className="text-xs font-bold text-violet-900">
                Demo & Registered Network Batch Inventory
              </div>
            </div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-semibold">Medicine</th>
                  <th className="px-4 py-3 font-semibold">Pharmacy & Distance</th>
                  <th className="px-4 py-3 font-semibold">Batch & Expiry</th>
                  <th className="px-4 py-3 font-semibold">Temp Compliance</th>
                  <th className="px-4 py-3 font-semibold text-right">Stock</th>
                  <th className="px-4 py-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {results.map((item) => {
                  const isDemo = Boolean(
                    item.batchSample || item.inventorySample || item.pharmacySample,
                  );
                  return (
                    <tr key={item.inventoryId} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              isDemo
                                ? 'bg-violet-100 text-violet-800'
                                : 'bg-cyan-100 text-cyan-800'
                            }`}
                          >
                            {isDemo ? 'Demo' : 'Live'}
                          </span>
                          <span className="font-semibold text-slate-900">
                            {item.brandName} ({item.strength})
                          </span>
                        </div>
                        <div className="text-slate-500">{item.genericName}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{item.pharmacyName}</div>
                        <div className="font-mono-tabular text-slate-500">
                          {item.pharmacyCity} · {item.distanceKm} km · {item.pharmacyPhone}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono-tabular">
                        <div className="font-medium text-slate-900">{item.batchNumber}</div>
                        <div className="text-slate-500">
                          Exp {item.expiryDate} ({item.expiryInfo.classification})
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono-tabular">
                        <div
                          className={
                            item.tempStatus === 'Normal'
                              ? 'font-semibold text-emerald-700'
                              : item.tempStatus === 'Out of Range'
                                ? 'font-semibold text-red-700'
                                : 'text-amber-700'
                          }
                        >
                          {item.currentTempC !== null ? `${item.currentTempC}°C` : 'N/A'} ·{' '}
                          {item.tempStatus}
                        </div>
                        <div className="text-slate-500">
                          Req {item.storageMinC}–{item.storageMaxC}°C
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono-tabular">
                        <div className="font-semibold text-slate-900">{item.stockQuantity}</div>
                        <div className="text-slate-500">{item.availabilityStatus}</div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-2">
                          <a
                            href={getGoogleMapsDirectionsUrl(
                              item.pharmacyLat,
                              item.pharmacyLng,
                              activeLocation?.lat ?? null,
                              activeLocation?.lng ?? null,
                            )}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                          >
                            <Navigation className="h-3 w-3" />
                            Navigate
                          </a>
                          <button
                            type="button"
                            onClick={() => onInspectBatch(item.batchId)}
                            className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                          >
                            Trace
                          </button>
                          <button
                            type="button"
                            disabled={item.safetyBlocked || item.stockQuantity <= 0}
                            onClick={() => setReservingItem(item)}
                            className="rounded-md bg-[#0b162c] px-2.5 py-1 text-xs font-medium text-white disabled:bg-slate-200 disabled:text-slate-500"
                          >
                            Reserve
                          </button>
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

      {/* Reservation Modal */}
      {reservingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between">
              <div>
                <div className="text-xs font-medium text-cyan-700">
                  {reservingItem.batchSample ? 'Demo Pickup Hold' : 'Verified Pickup Hold'}
                </div>
                <h3 className="mt-0.5 text-lg font-bold text-slate-900">
                  Reserve {reservingItem.brandName}
                </h3>
                <p className="text-xs text-slate-500">
                  {reservingItem.pharmacyName} · Batch {reservingItem.batchNumber}
                </p>
              </div>
              <button
                onClick={() => setReservingItem(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleReserveSubmit} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Patient Name</label>
                <input
                  type="text"
                  required
                  value={patientName}
                  onChange={(e) => setPatientName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Phone Number</label>
                <input
                  type="tel"
                  required
                  value={patientPhone}
                  onChange={(e) => setPatientPhone(e.target.value)}
                  placeholder="+91 98..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Quantity (Available: {reservingItem.stockQuantity})
                </label>
                <input
                  type="number"
                  min={1}
                  max={Math.min(20, reservingItem.stockQuantity)}
                  required
                  value={reserveQty}
                  onChange={(e) => setReserveQty(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-tabular text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Pickup Note (Optional)
                </label>
                <input
                  type="text"
                  value={reserveNotes}
                  onChange={(e) => setReserveNotes(e.target.value)}
                  placeholder="Will bring valid prescription at counter"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setReservingItem(null)}
                  className="flex-1 rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingRes}
                  className="flex-1 rounded-lg bg-[#0b162c] px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  {!user ? 'Sign In to Reserve' : submittingRes ? 'Confirming...' : 'Confirm Hold'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
