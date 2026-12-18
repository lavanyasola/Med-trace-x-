export type UserRole = 'patient' | 'manufacturer' | 'distributor' | 'pharmacy' | 'admin';

export type TempStatus = 'Normal' | 'Warning' | 'Out of Range' | 'Data Unavailable';

export type HumidityStatus = 'Normal' | 'Warning' | 'Out of Range' | 'Data Unavailable';

export type ExpiryClassification =
  | 'Valid'
  | 'Expiring in 90 Days'
  | 'Expiring in 60 Days'
  | 'Expiring in 30 Days'
  | 'Expiring in 7 Days'
  | 'Expiring Today'
  | 'Expired';

export interface ExpiryStatusInfo {
  daysRemaining: number;
  classification: ExpiryClassification;
  isExpired: boolean;
  isExpiringSoon: boolean;
  alertTier: 'none' | 'expiry_90' | 'expiry_60' | 'expiry_30' | 'expiry_7' | 'expired';
}

export function computeExpiryInfo(expiryDateStr: string): ExpiryStatusInfo {
  const today = new Date();
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const parsed = new Date(`${expiryDateStr}T00:00:00Z`);
  const expiryUtc = Number.isNaN(parsed.getTime()) ? todayUtc : parsed.getTime();
  const daysRemaining = Math.round((expiryUtc - todayUtc) / (1000 * 60 * 60 * 24));

  if (daysRemaining < 0) {
    return {
      daysRemaining,
      classification: 'Expired',
      isExpired: true,
      isExpiringSoon: false,
      alertTier: 'expired',
    };
  }
  if (daysRemaining === 0) {
    return {
      daysRemaining: 0,
      classification: 'Expiring Today',
      isExpired: true,
      isExpiringSoon: true,
      alertTier: 'expired',
    };
  }
  if (daysRemaining <= 7) {
    return {
      daysRemaining,
      classification: 'Expiring in 7 Days',
      isExpired: false,
      isExpiringSoon: true,
      alertTier: 'expiry_7',
    };
  }
  if (daysRemaining <= 30) {
    return {
      daysRemaining,
      classification: 'Expiring in 30 Days',
      isExpired: false,
      isExpiringSoon: true,
      alertTier: 'expiry_30',
    };
  }
  if (daysRemaining <= 60) {
    return {
      daysRemaining,
      classification: 'Expiring in 60 Days',
      isExpired: false,
      isExpiringSoon: true,
      alertTier: 'expiry_60',
    };
  }
  if (daysRemaining <= 90) {
    return {
      daysRemaining,
      classification: 'Expiring in 90 Days',
      isExpired: false,
      isExpiringSoon: true,
      alertTier: 'expiry_90',
    };
  }
  return {
    daysRemaining,
    classification: 'Valid',
    isExpired: false,
    isExpiringSoon: false,
    alertTier: 'none',
  };
}

export function evaluateTempStatus(
  tempC: number | null | undefined,
  minC: number,
  maxC: number,
): TempStatus {
  if (tempC === null || tempC === undefined || Number.isNaN(tempC)) {
    return 'Data Unavailable';
  }
  if (tempC < minC || tempC > maxC) {
    return 'Out of Range';
  }
  const margin = Math.min(1.0, (maxC - minC) * 0.15);
  if (tempC <= minC + margin || tempC >= maxC - margin) {
    return 'Warning';
  }
  return 'Normal';
}

export function evaluateHumidityStatus(
  humidityPct: number | null | undefined,
  minPct: number = 30,
  maxPct: number = 65,
): HumidityStatus {
  if (humidityPct === null || humidityPct === undefined || Number.isNaN(humidityPct)) {
    return 'Data Unavailable';
  }
  if (humidityPct < minPct || humidityPct > maxPct) {
    return 'Out of Range';
  }
  const margin = Math.min(4.0, (maxPct - minPct) * 0.12);
  if (humidityPct <= minPct + margin || humidityPct >= maxPct - margin) {
    return 'Warning';
  }
  return 'Normal';
}

export function haversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
}

export function getGoogleMapsDirectionsUrl(
  destLat: number,
  destLng: number,
  originLat?: number | null,
  originLng?: number | null,
): string {
  const params = new URLSearchParams({
    api: '1',
    destination: `${destLat},${destLng}`,
    travelmode: 'driving',
  });
  if (
    originLat !== undefined &&
    originLat !== null &&
    originLng !== undefined &&
    originLng !== null &&
    Number.isFinite(originLat) &&
    Number.isFinite(originLng)
  ) {
    params.set('origin', `${originLat},${originLng}`);
  }
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

export function getGoogleMapsSearchTownUrl(
  townName?: string | null,
  lat?: number | null,
  lng?: number | null,
): string {
  const cleanTown = (townName ?? '').trim();
  if (cleanTown) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
      `pharmacies near ${cleanTown}`,
    )}`;
  }
  if (lat !== undefined && lat !== null && lng !== undefined && lng !== null) {
    return `https://www.google.com/maps/search/pharmacy/@${lat},${lng},14z`;
  }
  return 'https://www.google.com/maps/search/?api=1&query=pharmacies+near+me';
}

export function formatRelativeUpdateTime(isoString: string | null | undefined): string {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.max(0, Math.floor(diffMs / 60000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin} min${diffMin === 1 ? '' : 's'} ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hr${diffHr === 1 ? '' : 's'} ago`;
  return date.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatArrivalDate(dateStr: string | null | undefined): string {
  if (!dateStr) return '';
  const parsed = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export const INDIAN_CITY_CENTERS: Record<string, { lat: number; lng: number; label: string }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, label: 'Bengaluru, Karnataka' },
  Mumbai: { lat: 19.076, lng: 72.8777, label: 'Mumbai, Maharashtra' },
  'New Delhi': { lat: 28.6139, lng: 77.209, label: 'New Delhi, Delhi' },
  Hyderabad: { lat: 17.385, lng: 78.4867, label: 'Hyderabad, Telangana' },
  Chennai: { lat: 13.0827, lng: 80.2707, label: 'Chennai, Tamil Nadu' },
  Ballari: { lat: 15.143, lng: 76.9173, label: 'Ballari, Karnataka' },
  Guntakal: { lat: 15.163, lng: 77.3769, label: 'Guntakal, Andhra Pradesh' },
};
