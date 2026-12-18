import { useEffect, useState } from 'react';
import {
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  Pin,
  useApiLoadingStatus,
  useMap,
} from '@vis.gl/react-google-maps';
import { APILoadingStatus } from '@vis.gl/react-google-maps';
import {
  formatArrivalDate,
  formatRelativeUpdateTime,
  getGoogleMapsDirectionsUrl,
} from '../lib/domain.ts';
import type { DiscoveryResult, RealNearbyPharmacy } from '../types/matrix.ts';

interface PharmacyMapProps {
  results: DiscoveryResult[];
  realPharmacies: RealNearbyPharmacy[];
  selectedInventoryId: number | null;
  selectedOsmId: string | null;
  onSelectResult: (item: DiscoveryResult) => void;
  onSelectRealPharmacy: (pharmacy: RealNearbyPharmacy) => void;
  centerLat: number;
  centerLng: number;
  hasActiveLocation: boolean;
  activeLocationLabel?: string;
  radiusKm?: number;
}

type ActiveInfoWindow =
  | { kind: 'real'; pharmacy: RealNearbyPharmacy }
  | { kind: 'demo'; item: DiscoveryResult; availableUnits: number; isDemo: boolean }
  | null;

function MapBoundsController({
  centerLat,
  centerLng,
  hasActiveLocation,
  realPharmacies,
  results,
}: {
  centerLat: number;
  centerLng: number;
  hasActiveLocation: boolean;
  realPharmacies: RealNearbyPharmacy[];
  results: DiscoveryResult[];
}) {
  const map = useMap();

  useEffect(() => {
    if (!map || typeof google === 'undefined' || !google.maps?.LatLngBounds) return;

    const bounds = new google.maps.LatLngBounds();
    let count = 0;

    if (hasActiveLocation) {
      bounds.extend({ lat: centerLat, lng: centerLng });
      count++;
    }

    for (const p of realPharmacies) {
      if (Number.isFinite(p.lat) && Number.isFinite(p.lng)) {
        bounds.extend({ lat: p.lat, lng: p.lng });
        count++;
      }
    }

    if (realPharmacies.length === 0) {
      for (const r of results) {
        if (Number.isFinite(r.pharmacyLat) && Number.isFinite(r.pharmacyLng)) {
          bounds.extend({ lat: r.pharmacyLat, lng: r.pharmacyLng });
          count++;
        }
      }
    }

    if (count > 1) {
      map.fitBounds(bounds, { top: 44, right: 44, bottom: 56, left: 44 });
    } else {
      map.panTo({ lat: centerLat, lng: centerLng });
      map.setZoom(hasActiveLocation ? 13 : 5);
    }
  }, [map, centerLat, centerLng, hasActiveLocation, realPharmacies, results]);

  return null;
}

function getRealPinColors(pharmacy: RealNearbyPharmacy, isSelected: boolean) {
  if (pharmacy.stockStatus === 'Available') {
    return {
      background: isSelected ? '#14532d' : '#16a34a',
      borderColor: '#ffffff',
      glyphColor: '#ffffff',
    };
  }
  if (pharmacy.stockStatus === 'Arriving') {
    return {
      background: isSelected ? '#78350f' : '#d97706',
      borderColor: '#ffffff',
      glyphColor: '#ffffff',
    };
  }
  if (pharmacy.stockStatus === 'Not available') {
    return {
      background: isSelected ? '#7f1d1d' : '#dc2626',
      borderColor: '#ffffff',
      glyphColor: '#ffffff',
    };
  }
  return {
    background: isSelected ? '#0f172a' : '#0f766e',
    borderColor: '#ffffff',
    glyphColor: '#ffffff',
  };
}

export function PharmacyMap({
  results,
  realPharmacies,
  selectedInventoryId,
  selectedOsmId,
  onSelectResult,
  onSelectRealPharmacy,
  centerLat,
  centerLng,
  hasActiveLocation,
  activeLocationLabel,
}: PharmacyMapProps) {
  const apiStatus = useApiLoadingStatus();
  const [activeInfo, setActiveInfo] = useState<ActiveInfoWindow>(null);

  // Sync info window when external selection changes
  useEffect(() => {
    if (selectedOsmId) {
      const match = realPharmacies.find((p) => p.osmId === selectedOsmId);
      if (match) {
        setActiveInfo({ kind: 'real', pharmacy: match });
        return;
      }
    }
    if (selectedInventoryId) {
      const match = results.find((r) => r.inventoryId === selectedInventoryId);
      if (match) {
        setActiveInfo({
          kind: 'demo',
          item: match,
          availableUnits: match.safetyBlocked ? 0 : match.stockQuantity,
          isDemo: Boolean(match.pharmacySample || match.batchSample || match.inventorySample),
        });
      }
    }
  }, [selectedOsmId, selectedInventoryId, realPharmacies, results]);

  // Group Med Trace X inventory records by pharmacyId using plain Record (avoiding `new Map()` shadowing)
  const byPharmacyRecord: Record<string, DiscoveryResult[]> = {};
  for (const item of results) {
    const key = String(item.pharmacyId);
    if (!byPharmacyRecord[key]) {
      byPharmacyRecord[key] = [];
    }
    byPharmacyRecord[key].push(item);
  }
  const groupedDemoPharmacies = Object.values(byPharmacyRecord);

  if (apiStatus === APILoadingStatus.FAILED || apiStatus === APILoadingStatus.AUTH_FAILURE) {
    return (
      <div className="flex h-full min-h-[360px] w-full flex-col items-center justify-center rounded-xl border border-amber-200 bg-amber-50 p-6 text-center text-xs text-amber-950">
        <div className="text-sm font-bold">Google Map could not be loaded</div>
        <p className="mt-1 max-w-sm text-amber-800">
          Your Google Maps API key may be unavailable or have reached its quota. You can still call
          pharmacies directly or open directions in Google Maps.
        </p>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full min-h-[360px] overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
      {apiStatus === APILoadingStatus.LOADING || apiStatus === APILoadingStatus.NOT_LOADED ? (
        <div className="flex h-full min-h-[360px] items-center justify-center bg-slate-100 text-xs font-medium text-slate-600">
          Loading Google Map...
        </div>
      ) : (
        <GoogleMap
          mapId="DEMO_MAP_ID"
          internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
          defaultCenter={{ lat: centerLat, lng: centerLng }}
          defaultZoom={hasActiveLocation ? 13 : 5}
          gestureHandling="greedy"
          streetViewControl={false}
          mapTypeControl={false}
          className="h-full w-full min-h-[360px]"
        >
          <MapBoundsController
            centerLat={centerLat}
            centerLng={centerLng}
            hasActiveLocation={hasActiveLocation}
            realPharmacies={realPharmacies}
            results={results}
          />

          {/* User GPS / Searched Town Marker */}
          {hasActiveLocation && (
            <AdvancedMarker
              position={{ lat: centerLat, lng: centerLng }}
              title={activeLocationLabel || 'Your Location'}
              zIndex={50}
            >
              <Pin
                background="#2563eb"
                borderColor="#ffffff"
                glyphColor="#ffffff"
                scale={1.15}
              />
            </AdvancedMarker>
          )}

          {/* Real Pharmacies (Google Places + Live Shop Statuses) */}
          {realPharmacies.map((pharmacy) => {
            const isSelected = pharmacy.osmId === selectedOsmId;
            const colors = getRealPinColors(pharmacy, isSelected);
            return (
              <AdvancedMarker
                key={pharmacy.osmId}
                position={{ lat: pharmacy.lat, lng: pharmacy.lng }}
                title={`${pharmacy.name} — ${pharmacy.stockStatus}`}
                zIndex={isSelected ? 40 : 20}
                onClick={() => {
                  onSelectRealPharmacy(pharmacy);
                  setActiveInfo({ kind: 'real', pharmacy });
                }}
              >
                <Pin
                  background={colors.background}
                  borderColor={colors.borderColor}
                  glyphColor={colors.glyphColor}
                  scale={isSelected ? 1.2 : 1}
                />
              </AdvancedMarker>
            );
          })}

          {/* Med Trace X Demo / Cold-Chain Pharmacies */}
          {groupedDemoPharmacies.map((items) => {
            const primary = items[0];
            const hasAvailable = items.some((i) => !i.safetyBlocked && i.stockQuantity > 0);
            const isSelected = items.some((i) => i.inventoryId === selectedInventoryId);
            const isDemo = Boolean(
              primary.pharmacySample || primary.batchSample || primary.inventorySample,
            );
            const availableUnits = items.reduce(
              (acc, i) => acc + (i.safetyBlocked ? 0 : i.stockQuantity),
              0,
            );

            return (
              <AdvancedMarker
                key={`demo-${primary.pharmacyId}`}
                position={{ lat: primary.pharmacyLat, lng: primary.pharmacyLng }}
                title={`${primary.pharmacyName} (${isDemo ? 'Demo' : 'Live'})`}
                zIndex={isSelected ? 35 : 10}
                onClick={() => {
                  onSelectResult(primary);
                  setActiveInfo({ kind: 'demo', item: primary, availableUnits, isDemo });
                }}
              >
                <Pin
                  background={hasAvailable ? (isSelected ? '#0f172a' : '#7c3aed') : '#dc2626'}
                  borderColor="#ffffff"
                  glyphColor="#ffffff"
                  scale={isSelected ? 1.15 : 0.9}
                />
              </AdvancedMarker>
            );
          })}

          {/* InfoWindow */}
          {activeInfo?.kind === 'real' && (
            <InfoWindow
              position={{ lat: activeInfo.pharmacy.lat, lng: activeInfo.pharmacy.lng }}
              onCloseClick={() => setActiveInfo(null)}
            >
              <div className="min-w-[200px] max-w-[260px] p-1 text-slate-900">
                <div className="text-[10px] font-bold uppercase tracking-wide text-teal-700">
                  {activeInfo.pharmacy.source === 'shop_status'
                    ? 'Registered Shop'
                    : 'Google Places Pharmacy'}{' '}
                  · {activeInfo.pharmacy.distanceKm} km
                </div>
                <div className="mt-0.5 text-sm font-bold">{activeInfo.pharmacy.name}</div>
                <div className="mt-0.5 text-xs text-slate-600">{activeInfo.pharmacy.address}</div>
                <div className="mt-2 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-semibold">
                  {activeInfo.pharmacy.stockStatus === 'Available' && (
                    <span className="text-emerald-700">Available now</span>
                  )}
                  {activeInfo.pharmacy.stockStatus === 'Not available' && (
                    <span className="text-red-700">Not available</span>
                  )}
                  {activeInfo.pharmacy.stockStatus === 'Arriving' &&
                    activeInfo.pharmacy.liveStatus?.arrivingDate && (
                      <span className="text-amber-700">
                        Arriving on{' '}
                        {formatArrivalDate(activeInfo.pharmacy.liveStatus.arrivingDate)}
                      </span>
                    )}
                  {activeInfo.pharmacy.stockStatus === 'Call to confirm' && (
                    <span className="text-amber-800">Call to confirm</span>
                  )}
                  {activeInfo.pharmacy.liveStatus?.updatedAt && (
                    <div className="text-[10px] font-normal text-slate-500">
                      Updated {formatRelativeUpdateTime(activeInfo.pharmacy.liveStatus.updatedAt)}
                    </div>
                  )}
                </div>
                <div className="mt-2 flex items-center gap-2">
                  {activeInfo.pharmacy.phone && (
                    <a
                      href={`tel:${activeInfo.pharmacy.phone}`}
                      className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white"
                    >
                      Call
                    </a>
                  )}
                  <a
                    href={getGoogleMapsDirectionsUrl(
                      activeInfo.pharmacy.lat,
                      activeInfo.pharmacy.lng,
                      hasActiveLocation ? centerLat : null,
                      hasActiveLocation ? centerLng : null,
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-md bg-[#0b162c] px-2.5 py-1 text-xs font-semibold text-white"
                  >
                    Directions
                  </a>
                </div>
              </div>
            </InfoWindow>
          )}

          {activeInfo?.kind === 'demo' && (
            <InfoWindow
              position={{
                lat: activeInfo.item.pharmacyLat,
                lng: activeInfo.item.pharmacyLng,
              }}
              onCloseClick={() => setActiveInfo(null)}
            >
              <div className="min-w-[200px] max-w-[260px] p-1 text-slate-900">
                <div className="text-[10px] font-bold uppercase text-violet-700">
                  {activeInfo.isDemo ? 'Demo Network' : 'Live Cold-Chain'}
                </div>
                <div className="mt-0.5 text-sm font-bold">{activeInfo.item.pharmacyName}</div>
                <div className="mt-0.5 text-xs text-slate-600">
                  {activeInfo.item.pharmacyAddress}, {activeInfo.item.pharmacyCity}
                </div>
                <div className="mt-1.5 text-xs font-semibold text-cyan-800">
                  {activeInfo.availableUnits} units · {activeInfo.item.distanceKm} km
                </div>
                <a
                  href={getGoogleMapsDirectionsUrl(
                    activeInfo.item.pharmacyLat,
                    activeInfo.item.pharmacyLng,
                    hasActiveLocation ? centerLat : null,
                    hasActiveLocation ? centerLng : null,
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-block rounded-md bg-[#0b162c] px-2.5 py-1 text-xs font-semibold text-white"
                >
                  Directions
                </a>
              </div>
            </InfoWindow>
          )}
        </GoogleMap>
      )}

      {/* Map Color Legend */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-10 flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg border border-slate-200 bg-white/95 px-3 py-1.5 text-[11px] text-slate-700 shadow-sm backdrop-blur">
        {hasActiveLocation && (
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-blue-600" />
            You
          </span>
        )}
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-600" />
          Available
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2.5 w-2.5 rounded-full bg-amber-600" />
          Arriving
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2.5 w-2.5 rounded-full bg-red-600" />
          Not available
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2.5 w-2.5 rounded-full bg-teal-700" />
          Call to confirm
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2.5 w-2.5 rounded-full bg-violet-600" />
          Demo
        </span>
      </div>
    </div>
  );
}
