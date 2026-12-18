import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { WebSocketServer, WebSocket } from 'ws';
import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { createServer as createViteServer } from 'vite';
import { db } from './src/db/index.ts';
import { GoogleGenAI, Type } from '@google/genai';
import {
  alerts,
  auditLogs,
  distributors,
  inventory,
  manufacturers,
  medicineBatches,
  medicineOrderItems,
  medicineOrders,
  medicineReservations,
  medicines,
  pharmacies,
  pharmacyMedicineStatuses,
  qrScans,
  recallRecords,
  searchHistory,
  shipments,
  supplyChainTransfers,
  suspiciousReports,
  temperatureLogs,
  users,
} from './src/db/schema.ts';
import { ensureSeedData } from './src/db/seed.ts';
import { optionalAuth, requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import {
  computeExpiryInfo,
  evaluateHumidityStatus,
  evaluateTempStatus,
  haversineDistanceKm,
  INDIAN_CITY_CENTERS,
  type UserRole,
} from './src/lib/domain.ts';
import { recordHashedAuditLog, verifyAuditChain } from './src/lib/audit.ts';
import { registerSupplyChainRoutes } from './src/routes/supplyChainRoutes.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env['PORT'] || 3000);
const ADMIN_EMAIL = 'lavanyasola16@gmail.com';

const app = express();
app.use(express.json({ limit: '1mb' }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const wsClients = new Set<WebSocket>();
wss.on('connection', (ws) => {
  wsClients.add(ws);
  ws.send(JSON.stringify({ type: 'connection:established', timestamp: new Date().toISOString() }));
  ws.on('close', () => {
    wsClients.delete(ws);
  });
});

function broadcastEvent(type: string, payload: Record<string, unknown>) {
  const message = JSON.stringify({
    type,
    payload,
    timestamp: new Date().toISOString(),
  });
  for (const client of wsClients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}

let seedPromise: Promise<void> | null = null;
async function ensureDatabaseReady(): Promise<void> {
  if (!seedPromise) {
    seedPromise = ensureSeedData().catch((err) => {
      seedPromise = null;
      throw err;
    });
  }
  await seedPromise;
}

async function getOrCreateUserRecord(
  uid: string,
  email: string,
  displayName?: string,
) {
  const existing = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
  if (existing.length > 0) {
    const updated = await db
      .update(users)
      .set({ email })
      .where(eq(users.uid, uid))
      .returning();
    return updated[0];
  }

  const defaultRole: UserRole =
    email.toLowerCase() === ADMIN_EMAIL.toLowerCase() ? 'admin' : 'patient';
  const defaultPharmacy = await db.select().from(pharmacies).limit(1);
  const defaultDistributor = await db.select().from(distributors).limit(1);
  const defaultManufacturer = await db.select().from(manufacturers).limit(1);

  const inserted = await db
    .insert(users)
    .values({
      uid,
      email,
      fullName: displayName || email.split('@')[0] || 'MedTraceX User',
      role: defaultRole,
      city: 'Bengaluru',
      manufacturerId: defaultManufacturer[0]?.id ?? null,
      pharmacyId: defaultPharmacy[0]?.id ?? null,
      distributorId: defaultDistributor[0]?.id ?? null,
      isVerified: true,
    })
    .onConflictDoUpdate({
      target: users.uid,
      set: { email },
    })
    .returning();

  return inserted[0];
}

async function resolveActor(req: AuthRequest) {
  if (!req.user) return null;
  const uid = req.user.uid;
  const email = req.user.email ?? 'user@medtracex.in';
  const name = typeof req.user.name === 'string' ? req.user.name : undefined;
  return getOrCreateUserRecord(uid, email, name);
}

// ---------- AUTH & ROLE ROUTES ----------
app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const userRecord = await resolveActor(req);
    res.json({ user: userRecord });
  } catch (error) {
    console.error('Auth me error:', error);
    res.status(500).json({ error: 'Unable to fetch user profile.' });
  }
});

app.post('/api/auth/role', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const userRecord = await resolveActor(req);
    if (!userRecord) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const { role, manufacturerId, pharmacyId, distributorId, fullName, city, phone } = req.body as {
      role?: UserRole;
      manufacturerId?: number | null;
      pharmacyId?: number | null;
      distributorId?: number | null;
      fullName?: string;
      city?: string;
      phone?: string;
    };

    const allowedRoles: UserRole[] = [
      'patient',
      'manufacturer',
      'distributor',
      'pharmacy',
      'admin',
    ];
    const nextRole = role && allowedRoles.includes(role) ? role : userRecord.role;

    const updated = await db
      .update(users)
      .set({
        role: nextRole,
        manufacturerId:
          manufacturerId !== undefined ? manufacturerId : userRecord.manufacturerId,
        pharmacyId: pharmacyId !== undefined ? pharmacyId : userRecord.pharmacyId,
        distributorId: distributorId !== undefined ? distributorId : userRecord.distributorId,
        fullName: fullName?.trim() ? fullName.trim() : userRecord.fullName,
        city: city?.trim() ? city.trim() : userRecord.city,
        phone: phone !== undefined ? phone : userRecord.phone,
      })
      .where(eq(users.id, userRecord.id))
      .returning();

    await recordHashedAuditLog(db, {
      actorUid: userRecord.uid,
      actorName: updated[0].fullName,
      actorRole: updated[0].role,
      action: 'WORKSPACE_ROLE_UPDATED',
      entityType: 'user',
      entityId: String(updated[0].id),
      details: `Active workspace switched to ${updated[0].role}.`,
    });

    res.json({ user: updated[0] });
  } catch (error) {
    console.error('Role update error:', error);
    res.status(500).json({ error: 'Failed to update role.' });
  }
});

// ---------- REFERENCE CATALOG ----------
app.get('/api/catalog', async (_req, res) => {
  try {
    await ensureDatabaseReady();
    const [allPharmacies, allMedicines, allManufacturers, allDistributors] = await Promise.all([
      db.select().from(pharmacies).orderBy(pharmacies.name),
      db.select().from(medicines).orderBy(medicines.brandName),
      db.select().from(manufacturers).orderBy(manufacturers.name),
      db.select().from(distributors).orderBy(distributors.name),
    ]);
    res.json({
      pharmacies: allPharmacies,
      medicines: allMedicines,
      manufacturers: allManufacturers,
      distributors: allDistributors,
    });
  } catch (error) {
    console.error('Catalog error:', error);
    res.status(500).json({ error: 'Unable to load catalog.' });
  }
});

// ---------- GOOGLE MAPS CONFIG & GEOCODING / NOMINATIM LOCATION SERVICES ----------
function getGoogleMapsApiKey(): string {
  return (
    process.env['VITE_GOOGLE_MAPS_API_KEY'] ||
    process.env['GOOGLE_MAPS_API_KEY'] ||
    ''
  ).trim();
}

app.get('/api/maps/config', (_req, res) => {
  res.json({ apiKey: getGoogleMapsApiKey() });
});

const OSM_USER_AGENT = 'MedTraceX/1.0 (https://medtracex.app; healthcare-discovery)';

interface CachedEntry<T> {
  expiresAt: number;
  data: T;
}

const nominatimCache = new Map<string, CachedEntry<unknown>>();
const overpassCache = new Map<string, CachedEntry<unknown>>();

interface GoogleAddressComponent {
  long_name: string;
  short_name: string;
  types: string[];
}

interface GoogleGeocodeResult {
  formatted_address: string;
  address_components?: GoogleAddressComponent[];
  geometry?: { location?: { lat: number; lng: number } };
}

function parseGoogleComponents(components: GoogleAddressComponent[] | undefined) {
  const find = (types: string[]) =>
    components?.find((c) => types.some((t) => c.types.includes(t)))?.long_name ?? '';
  const townName =
    find(['locality']) ||
    find(['sublocality_level_1', 'sublocality']) ||
    find(['administrative_area_level_3']) ||
    find(['administrative_area_level_2']) ||
    '';
  const state = find(['administrative_area_level_1']);
  const postcode = find(['postal_code']) || null;
  return { townName, state, postcode };
}

function extractTownFromNominatim(addr: Record<string, string> | undefined, fallbackName?: string): string {
  if (!addr) return fallbackName || 'Unknown Location';
  return (
    addr['city'] ||
    addr['town'] ||
    addr['village'] ||
    addr['municipality'] ||
    addr['suburb'] ||
    addr['city_district'] ||
    addr['state_district'] ||
    addr['county'] ||
    fallbackName ||
    'Unknown Location'
  );
}

function scoreNominatimPlace(item: Record<string, unknown>): number {
  const addresstype = String(item['addresstype'] ?? item['type'] ?? '').toLowerCase();
  const category = String(item['category'] ?? '').toLowerCase();
  let score = Number(item['importance'] ?? 0) * 10;

  if (addresstype === 'city' || addresstype === 'town') score += 100;
  else if (addresstype === 'postcode') score += 95;
  else if (addresstype === 'village' || addresstype === 'suburb' || addresstype === 'municipality') score += 85;
  else if (category === 'place') score += 70;
  else if (addresstype === 'state_district' || addresstype === 'county') score += 20;
  else if (addresstype === 'state' || addresstype === 'country') score += 5;

  return score;
}

app.get('/api/location/reverse', async (req, res) => {
  try {
    const lat = Number(req.query['lat']);
    const lng = Number(req.query['lng']);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      res.status(400).json({ error: 'Valid latitude and longitude are required.' });
      return;
    }

    const cacheKey = `rev:${lat.toFixed(3)},${lng.toFixed(3)}`;
    const cached = nominatimCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ location: cached.data });
      return;
    }

    const gmpKey = getGoogleMapsApiKey();
    if (gmpKey) {
      try {
        const gUrl = new URL('https://maps.googleapis.com/maps/api/geocode/json');
        gUrl.searchParams.set('latlng', `${lat},${lng}`);
        gUrl.searchParams.set('language', 'en');
        gUrl.searchParams.set('key', gmpKey);
        const gRes = await fetch(gUrl.toString(), { signal: AbortSignal.timeout(7000) });
        const gData = (await gRes.json()) as {
          status?: string;
          results?: GoogleGeocodeResult[];
        };
        if (gData.status === 'OVER_QUERY_LIMIT') {
          res.status(429).json({
            error: 'Google Maps Demo Key daily quota reached.',
            code: 'OVER_QUERY_LIMIT',
          });
          return;
        }
        if (gData.status === 'OK' && gData.results && gData.results.length > 0) {
          const top = gData.results[0];
          const parsed = parseGoogleComponents(top.address_components);
          const location = {
            townName: parsed.townName || top.formatted_address.split(',')[0] || 'Current Location',
            state: parsed.state,
            postcode: parsed.postcode,
            displayName: top.formatted_address,
            lat,
            lng,
            source: 'gps' as const,
          };
          nominatimCache.set(cacheKey, {
            expiresAt: Date.now() + 10 * 60 * 1000,
            data: location,
          });
          res.json({ location });
          return;
        }
      } catch (err) {
        console.warn('Google reverse geocode fallback to Nominatim:', err);
      }
    }

    const url = new URL('https://nominatim.openstreetmap.org/reverse');
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('lat', String(lat));
    url.searchParams.set('lon', String(lng));
    url.searchParams.set('zoom', '14');
    url.searchParams.set('addressdetails', '1');
    url.searchParams.set('accept-language', 'en');

    const response = await fetch(url.toString(), {
      headers: { 'User-Agent': OSM_USER_AGENT },
      signal: AbortSignal.timeout(9000),
    });
    if (!response.ok) {
      throw new Error(`Reverse geocoding failed with status ${response.status}`);
    }

    const data = (await response.json()) as {
      name?: string;
      display_name?: string;
      address?: Record<string, string>;
    };

    const addr = data.address;
    const townName = extractTownFromNominatim(addr, data.name);
    const location = {
      townName,
      state: addr?.['state'] || '',
      postcode: addr?.['postcode'] || null,
      displayName: data.display_name || townName,
      lat,
      lng,
      source: 'gps' as const,
    };

    nominatimCache.set(cacheKey, {
      expiresAt: Date.now() + 10 * 60 * 1000,
      data: location,
    });

    res.json({ location });
  } catch (error) {
    console.error('Reverse geocode error:', error);
    res.status(502).json({ error: 'Could not resolve town name right now.' });
  }
});

app.get('/api/location/search', async (req, res) => {
  try {
    const q = String(req.query['q'] ?? '').trim();
    if (q.length < 2) {
      res.status(400).json({ error: 'Enter a town name or 6-digit Indian PIN code.' });
      return;
    }

    const cacheKey = `search:${q.toLowerCase()}`;
    const cached = nominatimCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ matches: cached.data });
      return;
    }

    const isPinCode = /^\d{6}$/.test(q);
    const gmpKey = getGoogleMapsApiKey();
    if (gmpKey) {
      try {
        const gUrl = new URL('https://maps.googleapis.com/maps/api/geocode/json');
        gUrl.searchParams.set('address', isPinCode ? `${q}, India` : `${q}, India`);
        gUrl.searchParams.set('components', 'country:IN');
        gUrl.searchParams.set('region', 'in');
        gUrl.searchParams.set('language', 'en');
        gUrl.searchParams.set('key', gmpKey);
        const gRes = await fetch(gUrl.toString(), { signal: AbortSignal.timeout(7000) });
        const gData = (await gRes.json()) as {
          status?: string;
          results?: GoogleGeocodeResult[];
        };
        if (gData.status === 'OVER_QUERY_LIMIT') {
          res.status(429).json({
            error: 'Google Maps Demo Key daily quota reached.',
            code: 'OVER_QUERY_LIMIT',
          });
          return;
        }
        if (gData.status === 'OK' && gData.results && gData.results.length > 0) {
          const matches = gData.results
            .map((item) => {
              const loc = item.geometry?.location;
              if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lng)) return null;
              const parsed = parseGoogleComponents(item.address_components);
              return {
                townName: parsed.townName || item.formatted_address.split(',')[0] || q,
                state: parsed.state,
                postcode: parsed.postcode || (isPinCode ? q : null),
                displayName: item.formatted_address,
                lat: loc.lat,
                lng: loc.lng,
                source: 'google' as const,
              };
            })
            .filter((m): m is NonNullable<typeof m> => m !== null)
            .slice(0, 5);
          if (matches.length > 0) {
            nominatimCache.set(cacheKey, {
              expiresAt: Date.now() + 15 * 60 * 1000,
              data: matches,
            });
            res.json({ matches });
            return;
          }
        }
      } catch (err) {
        console.warn('Google forward geocode fallback to Nominatim:', err);
      }
    }

    const searchUrl = new URL('https://nominatim.openstreetmap.org/search');
    searchUrl.searchParams.set('format', 'jsonv2');
    searchUrl.searchParams.set('countrycodes', 'in');
    searchUrl.searchParams.set('limit', '8');
    searchUrl.searchParams.set('addressdetails', '1');
    searchUrl.searchParams.set('accept-language', 'en');
    if (isPinCode) {
      searchUrl.searchParams.set('postalcode', q);
    } else {
      searchUrl.searchParams.set('q', q);
    }

    const response = await fetch(searchUrl.toString(), {
      headers: { 'User-Agent': OSM_USER_AGENT },
      signal: AbortSignal.timeout(9000),
    });
    if (!response.ok) {
      throw new Error(`Location search failed with status ${response.status}`);
    }

    let raw = (await response.json()) as Array<Record<string, unknown>>;

    if (isPinCode && raw.length === 0) {
      const fallbackUrl = new URL('https://nominatim.openstreetmap.org/search');
      fallbackUrl.searchParams.set('format', 'jsonv2');
      fallbackUrl.searchParams.set('countrycodes', 'in');
      fallbackUrl.searchParams.set('limit', '6');
      fallbackUrl.searchParams.set('addressdetails', '1');
      fallbackUrl.searchParams.set('accept-language', 'en');
      fallbackUrl.searchParams.set('q', `${q}, India`);
      const fbRes = await fetch(fallbackUrl.toString(), {
        headers: { 'User-Agent': OSM_USER_AGENT },
        signal: AbortSignal.timeout(9000),
      });
      if (fbRes.ok) {
        raw = (await fbRes.json()) as Array<Record<string, unknown>>;
      }
    }

    const sorted = [...raw].sort((a, b) => scoreNominatimPlace(b) - scoreNominatimPlace(a));
    const matches = sorted
      .map((item) => {
        const lat = Number(item['lat']);
        const lng = Number(item['lon']);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        const addr = item['address'] as Record<string, string> | undefined;
        const rawName = String(item['name'] ?? '').trim();
        const townName =
          extractTownFromNominatim(addr, rawName) ||
          rawName ||
          String(item['display_name'] ?? q).split(',')[0];

        return {
          townName,
          state: addr?.['state'] || '',
          postcode: addr?.['postcode'] || (isPinCode ? q : null),
          displayName: String(item['display_name'] ?? townName),
          lat,
          lng,
          source: 'nominatim' as const,
        };
      })
      .filter((m): m is NonNullable<typeof m> => m !== null)
      .slice(0, 5);

    nominatimCache.set(cacheKey, {
      expiresAt: Date.now() + 15 * 60 * 1000,
      data: matches,
    });

    res.json({ matches });
  } catch (error) {
    console.error('Location search error:', error);
    res.status(502).json({ error: 'Unable to find that town or PIN code right now.' });
  }
});

interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

function buildOsmAddress(tags: Record<string, string> | undefined): string {
  if (!tags) return 'Address not listed on OpenStreetMap';
  if (tags['addr:full']) return tags['addr:full'];
  const parts = [
    tags['addr:housenumber'],
    tags['addr:street'] || tags['addr:road'],
    tags['addr:suburb'] || tags['addr:neighbourhood'] || tags['addr:locality'],
    tags['addr:city'] || tags['addr:town'] || tags['addr:village'] || tags['addr:district'],
    tags['addr:state'],
    tags['addr:postcode'],
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : 'Address not listed on OpenStreetMap';
}

app.get('/api/pharmacies/nearby', async (req, res) => {
  try {
    const lat = Number(req.query['lat']);
    const lng = Number(req.query['lng']);
    const radiusKm = Math.min(25, Math.max(1, Number(req.query['radiusKm'] ?? 10)));

    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      res.status(400).json({ error: 'Valid latitude and longitude are required.' });
      return;
    }

    const cacheKey = `osm:${lat.toFixed(3)},${lng.toFixed(3)},${radiusKm}`;
    const cached = overpassCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ pharmacies: cached.data, radiusKm, cached: true });
      return;
    }

    const radiusMeters = Math.round(radiusKm * 1000);
    const overpassQuery = `[out:json][timeout:15];(node["amenity"="pharmacy"](around:${radiusMeters},${lat},${lng});way["amenity"="pharmacy"](around:${radiusMeters},${lat},${lng});relation["amenity"="pharmacy"](around:${radiusMeters},${lat},${lng});node["healthcare"="pharmacy"](around:${radiusMeters},${lat},${lng});way["healthcare"="pharmacy"](around:${radiusMeters},${lat},${lng});node["shop"="chemist"](around:${radiusMeters},${lat},${lng});way["shop"="chemist"](around:${radiusMeters},${lat},${lng}););out center tags;`;

    const endpoints = [
      'https://overpass.openstreetmap.fr/api/interpreter',
      'https://overpass.kumi.systems/api/interpreter',
      'https://overpass.private.coffee/api/interpreter',
    ];

    let elements: OverpassElement[] | null = null;
    let lastErr = '';

    for (const endpoint of endpoints) {
      try {
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'User-Agent': OSM_USER_AGENT,
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          },
          body: new URLSearchParams({ data: overpassQuery }).toString(),
          signal: AbortSignal.timeout(14000),
        });
        const contentType = resp.headers.get('content-type') || '';
        if (!resp.ok || !contentType.includes('json')) {
          lastErr = `${endpoint} returned ${resp.status} (${contentType})`;
          continue;
        }
        const json = (await resp.json()) as { elements?: OverpassElement[]; remark?: string };
        if (Array.isArray(json.elements)) {
          elements = json.elements;
          break;
        }
      } catch (err) {
        lastErr = err instanceof Error ? err.message : 'Overpass fetch error';
      }
    }

    if (elements === null) {
      res.status(502).json({
        error: 'OpenStreetMap Overpass mirrors are currently busy. Trying browser fallback or retry shortly.',
        details: lastErr,
      });
      return;
    }

    const seenKeys = new Set<string>();
    const pharmaciesList = elements
      .map((el) => {
        const pLat = el.lat ?? el.center?.lat;
        const pLng = el.lon ?? el.center?.lon;
        if (!Number.isFinite(pLat) || !Number.isFinite(pLng)) return null;

        const tags = el.tags ?? {};
        const name = tags['name'] || tags['name:en'] || tags['brand'] || 'Medical Store / Pharmacy';
        const distanceKm = haversineDistanceKm(lat, lng, pLat!, pLng!);
        if (distanceKm > radiusKm) return null;

        const dedupKey = `${name.toLowerCase().trim()}:${pLat!.toFixed(4)}:${pLng!.toFixed(4)}`;
        if (seenKeys.has(dedupKey)) return null;
        seenKeys.add(dedupKey);

        const phone =
          tags['phone'] || tags['contact:phone'] || tags['contact:mobile'] || tags['mobile'] || null;

        const category =
          tags['shop'] === 'chemist'
            ? 'Chemist / Medical Store'
            : tags['dispensing'] === 'yes'
              ? 'Dispensing Pharmacy'
              : 'Pharmacy';

        return {
          osmId: `${el.type}/${el.id}`,
          name,
          address: buildOsmAddress(tags),
          phone,
          openingHours: tags['opening_hours'] || null,
          lat: pLat!,
          lng: pLng!,
          distanceKm,
          category,
          stockStatus: 'Call to confirm' as const,
          source: 'osm' as const,
        };
      })
      .filter((p): p is NonNullable<typeof p> => p !== null)
      .sort((a, b) => a.distanceKm - b.distanceKm);

    overpassCache.set(cacheKey, {
      expiresAt: Date.now() + 5 * 60 * 1000,
      data: pharmaciesList,
    });

    res.json({ pharmacies: pharmaciesList, radiusKm, total: pharmaciesList.length });
  } catch (error) {
    console.error('Nearby pharmacies Overpass error:', error);
    res.status(500).json({ error: 'Failed to load nearby pharmacies from OpenStreetMap Overpass.' });
  }
});

// ---------- PATIENT DISCOVERY & SEARCH ----------
app.get('/api/discovery/search', optionalAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const q = String(req.query['q'] ?? '').trim();
    const city = String(req.query['city'] ?? 'All').trim();
    const availability = String(req.query['availability'] ?? 'All').trim();
    const expiryFilter = String(req.query['expiry'] ?? 'All').trim();
    const maxDistanceKm = Number(req.query['maxDistanceKm'] ?? 5000);
    const nameType = String(req.query['nameType'] ?? 'all').trim(); // all | brand | generic

    const cityCenter =
      city !== 'All' && INDIAN_CITY_CENTERS[city]
        ? INDIAN_CITY_CENTERS[city]
        : INDIAN_CITY_CENTERS['Bengaluru'];
    const parsedLat = req.query['userLat'] !== undefined ? Number(req.query['userLat']) : NaN;
    const parsedLng = req.query['userLng'] !== undefined ? Number(req.query['userLng']) : NaN;
    const userLat = Number.isFinite(parsedLat) ? parsedLat : cityCenter.lat;
    const userLng = Number.isFinite(parsedLng) ? parsedLng : cityCenter.lng;

    const rows = await db
      .select({
        inventoryId: inventory.id,
        stockQuantity: inventory.stockQuantity,
        lowStockThreshold: inventory.lowStockThreshold,
        unitPriceInr: inventory.unitPriceInr,
        isBlockedForSale: inventory.isBlockedForSale,
        blockReason: inventory.blockReason,
        inventorySample: inventory.isSampleData,
        updatedAt: inventory.updatedAt,
        batchId: medicineBatches.id,
        batchNumber: medicineBatches.batchNumber,
        qrCode: medicineBatches.qrCode,
        batchQuantity: medicineBatches.batchQuantity,
        manufacturingDate: medicineBatches.manufacturingDate,
        expiryDate: medicineBatches.expiryDate,
        purchaseDate: medicineBatches.purchaseDate,
        supplierName: medicineBatches.supplierName,
        storageMinC: medicineBatches.storageMinC,
        storageMaxC: medicineBatches.storageMaxC,
        currentTempC: medicineBatches.currentTempC,
        minRecordedTempC: medicineBatches.minRecordedTempC,
        maxRecordedTempC: medicineBatches.maxRecordedTempC,
        tempStatus: medicineBatches.tempStatus,
        humidityMinPct: medicineBatches.humidityMinPct,
        humidityMaxPct: medicineBatches.humidityMaxPct,
        currentHumidityPct: medicineBatches.currentHumidityPct,
        lastTempUpdatedAt: medicineBatches.lastTempUpdatedAt,
        qualityCleared: medicineBatches.qualityCleared,
        isRecalled: medicineBatches.isRecalled,
        verificationStatus: medicineBatches.verificationStatus,
        batchSample: medicineBatches.isSampleData,
        medicineId: medicines.id,
        brandName: medicines.brandName,
        genericName: medicines.genericName,
        composition: medicines.composition,
        dosageForm: medicines.dosageForm,
        strength: medicines.strength,
        storageCategory: medicines.storageCategory,
        requiresPrescription: medicines.requiresPrescription,
        manufacturerId: manufacturers.id,
        manufacturerName: manufacturers.name,
        manufacturerLicense: manufacturers.licenseNumber,
        manufacturerCity: manufacturers.city,
        distributorId: distributors.id,
        distributorName: distributors.name,
        pharmacyId: pharmacies.id,
        pharmacyName: pharmacies.name,
        pharmacyLicense: pharmacies.licenseNumber,
        pharmacyPhone: pharmacies.phone,
        pharmacyEmail: pharmacies.email,
        pharmacyAddress: pharmacies.address,
        pharmacyCity: pharmacies.city,
        pharmacyState: pharmacies.state,
        pharmacyPincode: pharmacies.pincode,
        pharmacyLat: pharmacies.latitude,
        pharmacyLng: pharmacies.longitude,
        pharmacyVerificationStatus: pharmacies.verificationStatus,
        pharmacyIs24Hours: pharmacies.is24Hours,
        pharmacyColdStorageCertified: pharmacies.coldStorageCertified,
        pharmacySample: pharmacies.isSampleData,
      })
      .from(inventory)
      .innerJoin(medicineBatches, eq(inventory.batchId, medicineBatches.id))
      .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
      .innerJoin(pharmacies, eq(inventory.pharmacyId, pharmacies.id))
      .innerJoin(manufacturers, eq(medicineBatches.manufacturerId, manufacturers.id))
      .innerJoin(distributors, eq(medicineBatches.distributorId, distributors.id))
      .where(
        and(
          eq(inventory.isDeleted, false),
          q
            ? nameType === 'brand'
              ? ilike(medicines.brandName, `%${q}%`)
              : nameType === 'generic'
                ? or(
                    ilike(medicines.genericName, `%${q}%`),
                    ilike(medicines.composition, `%${q}%`),
                  )
                : or(
                    ilike(medicines.brandName, `%${q}%`),
                    ilike(medicines.genericName, `%${q}%`),
                    ilike(medicines.composition, `%${q}%`),
                    ilike(medicineBatches.batchNumber, `%${q}%`),
                  )
            : sql`true`,
        ),
      )
      .orderBy(desc(inventory.updatedAt));

    const enriched = rows
      .map((r) => {
        const expiryInfo = computeExpiryInfo(r.expiryDate);
        const distanceKm = haversineDistanceKm(userLat, userLng, r.pharmacyLat, r.pharmacyLng);
        const tempCompromised = r.tempStatus === 'Out of Range' && !r.qualityCleared;
        const safetyBlocked =
          r.isBlockedForSale || expiryInfo.isExpired || r.isRecalled || tempCompromised;

        let availabilityStatus: 'In Stock' | 'Low Stock' | 'Out of Stock' | 'Blocked' = 'In Stock';
        if (safetyBlocked) {
          availabilityStatus = 'Blocked';
        } else if (r.stockQuantity <= 0) {
          availabilityStatus = 'Out of Stock';
        } else if (r.stockQuantity <= r.lowStockThreshold) {
          availabilityStatus = 'Low Stock';
        }

        const warnings: string[] = [];
        if (expiryInfo.isExpired) {
          warnings.push('Expired batch — automatically blocked from sale.');
        } else if (expiryInfo.isExpiringSoon) {
          warnings.push(`Expiring soon (${expiryInfo.daysRemaining} days remaining).`);
        }
        if (r.isRecalled) {
          warnings.push('Active safety recall — unavailable for dispensing.');
        }
        if (tempCompromised) {
          warnings.push('Storage temperature violation recorded — pending authorized quality review.');
        } else if (r.tempStatus === 'Warning') {
          warnings.push('Storage temperature near permitted limit.');
        } else if (r.tempStatus === 'Data Unavailable') {
          warnings.push('Storage telemetry unavailable — compliance cannot be independently verified.');
        }
        if (r.pharmacyVerificationStatus !== 'verified') {
          warnings.push('Pharmacy license verification pending.');
        }

        return {
          ...r,
          humidityStatus: evaluateHumidityStatus(
            r.currentHumidityPct,
            r.humidityMinPct,
            r.humidityMaxPct,
          ),
          distanceKm,
          expiryInfo,
          availabilityStatus,
          safetyBlocked,
          warnings,
        };
      })
      .filter((item) => {
        if (city !== 'All' && item.pharmacyCity !== city) return false;
        if (maxDistanceKm < 5000 && item.distanceKm > maxDistanceKm) return false;

        if (availability === 'In Stock' && item.availabilityStatus !== 'In Stock') return false;
        if (availability === 'Low Stock' && item.availabilityStatus !== 'Low Stock') return false;
        if (availability === 'Out of Stock' && item.availabilityStatus !== 'Out of Stock') return false;
        if (availability === 'Available Only' && (item.safetyBlocked || item.stockQuantity <= 0)) {
          return false;
        }

        if (expiryFilter === 'Valid' && (item.expiryInfo.isExpired || item.expiryInfo.isExpiringSoon)) {
          return false;
        }
        if (expiryFilter === 'Expiring Soon' && !item.expiryInfo.isExpiringSoon) return false;
        if (expiryFilter === 'Expired' && !item.expiryInfo.isExpired) return false;

        return true;
      })
      .sort((a, b) => {
        if (a.safetyBlocked !== b.safetyBlocked) return a.safetyBlocked ? 1 : -1;
        return a.distanceKm - b.distanceKm;
      });

    if (q.length >= 2) {
      let actorId: number | null = null;
      if (req.user) {
        const u = await resolveActor(req);
        actorId = u?.id ?? null;
      }
      await db.insert(searchHistory).values({
        userId: actorId,
        query: q,
        locationFilter: city,
        availabilityFilter: availability,
        resultCount: enriched.length,
      });
    }

    res.json({ results: enriched, total: enriched.length });
  } catch (error) {
    console.error('Discovery search error:', error);
    res.status(500).json({ error: 'Search query failed. Please try again.' });
  }
});

// ---------- BATCH TRACEABILITY & QR LOOKUP ----------
app.get('/api/batches/:batchId/traceability', async (req, res) => {
  try {
    await ensureDatabaseReady();
    const batchId = Number(req.params['batchId']);
    if (!Number.isFinite(batchId)) {
      res.status(400).json({ error: 'Invalid batch ID' });
      return;
    }

    const batchRows = await db
      .select({
        batch: medicineBatches,
        medicine: medicines,
        manufacturer: manufacturers,
        distributor: distributors,
      })
      .from(medicineBatches)
      .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
      .innerJoin(manufacturers, eq(medicineBatches.manufacturerId, manufacturers.id))
      .innerJoin(distributors, eq(medicineBatches.distributorId, distributors.id))
      .where(eq(medicineBatches.id, batchId))
      .limit(1);

    if (batchRows.length === 0) {
      res.status(404).json({ error: 'Batch not found' });
      return;
    }

    const [transfers, temps, recalls, batchInventory] = await Promise.all([
      db
        .select()
        .from(supplyChainTransfers)
        .where(eq(supplyChainTransfers.batchId, batchId))
        .orderBy(supplyChainTransfers.id),
      db
        .select()
        .from(temperatureLogs)
        .where(eq(temperatureLogs.batchId, batchId))
        .orderBy(temperatureLogs.recordedAt),
      db
        .select()
        .from(recallRecords)
        .where(eq(recallRecords.batchId, batchId))
        .orderBy(desc(recallRecords.issuedAt)),
      db
        .select({
          inventoryId: inventory.id,
          stockQuantity: inventory.stockQuantity,
          isBlockedForSale: inventory.isBlockedForSale,
          blockReason: inventory.blockReason,
          pharmacyName: pharmacies.name,
          pharmacyCity: pharmacies.city,
          pharmacyPhone: pharmacies.phone,
        })
        .from(inventory)
        .innerJoin(pharmacies, eq(inventory.pharmacyId, pharmacies.id))
        .where(and(eq(inventory.batchId, batchId), eq(inventory.isDeleted, false))),
    ]);

    const expiryInfo = computeExpiryInfo(batchRows[0].batch.expiryDate);

    res.json({
      ...batchRows[0],
      expiryInfo,
      transfers,
      temperatureLogs: temps,
      recalls,
      locations: batchInventory,
    });
  } catch (error) {
    console.error('Traceability error:', error);
    res.status(500).json({ error: 'Failed to load batch traceability.' });
  }
});

app.get('/api/batches/scan/:code', async (req, res) => {
  try {
    await ensureDatabaseReady();
    const code = String(req.params['code'] ?? '').trim();
    const found = await db
      .select({
        batch: medicineBatches,
        medicine: medicines,
        manufacturer: manufacturers,
        distributor: distributors,
      })
      .from(medicineBatches)
      .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
      .innerJoin(manufacturers, eq(medicineBatches.manufacturerId, manufacturers.id))
      .innerJoin(distributors, eq(medicineBatches.distributorId, distributors.id))
      .where(or(eq(medicineBatches.batchNumber, code), eq(medicineBatches.qrCode, code)))
      .limit(1);

    if (found.length === 0) {
      res.status(404).json({ error: `No batch found for barcode/QR "${code}".` });
      return;
    }

    res.json({ match: found[0], expiryInfo: computeExpiryInfo(found[0].batch.expiryDate) });
  } catch (error) {
    console.error('Batch scan error:', error);
    res.status(500).json({ error: 'Failed to scan batch code.' });
  }
});

// ---------- PATIENT RESERVATIONS ----------
app.post('/api/reservations', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const actor = await resolveActor(req);
    if (!actor) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const { inventoryId, quantity, patientName, patientPhone, notes } = req.body as {
      inventoryId: number;
      quantity: number;
      patientName: string;
      patientPhone: string;
      notes?: string;
    };

    const qty = Math.max(1, Math.min(20, Number(quantity || 1)));
    if (!inventoryId || !patientName?.trim() || !patientPhone?.trim()) {
      res.status(400).json({ error: 'Patient name, phone, and inventory item are required.' });
      return;
    }

    const rows = await db
      .select({
        inv: inventory,
        batch: medicineBatches,
        medicine: medicines,
        pharmacy: pharmacies,
      })
      .from(inventory)
      .innerJoin(medicineBatches, eq(inventory.batchId, medicineBatches.id))
      .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
      .innerJoin(pharmacies, eq(inventory.pharmacyId, pharmacies.id))
      .where(and(eq(inventory.id, inventoryId), eq(inventory.isDeleted, false)))
      .limit(1);

    if (rows.length === 0) {
      res.status(404).json({ error: 'Inventory listing not found.' });
      return;
    }

    const target = rows[0];
    const expiryInfo = computeExpiryInfo(target.batch.expiryDate);
    if (
      target.inv.isBlockedForSale ||
      expiryInfo.isExpired ||
      target.batch.isRecalled ||
      (target.batch.tempStatus === 'Out of Range' && !target.batch.qualityCleared)
    ) {
      res.status(400).json({
        error: 'Safety block active: expired, recalled, or temperature-compromised batches cannot be reserved.',
      });
      return;
    }

    if (target.inv.stockQuantity < qty) {
      res.status(400).json({ error: `Insufficient stock. Only ${target.inv.stockQuantity} units remaining.` });
      return;
    }

    const code = `MX-RES-${Math.random().toString(36).substring(2, 7).toUpperCase()}`;

    const reservation = await db.transaction(async (tx) => {
      await tx
        .update(inventory)
        .set({
          stockQuantity: target.inv.stockQuantity - qty,
          updatedAt: new Date(),
        })
        .where(eq(inventory.id, target.inv.id));

      const created = await tx
        .insert(medicineReservations)
        .values({
          userId: actor.id,
          pharmacyId: target.pharmacy.id,
          inventoryId: target.inv.id,
          batchId: target.batch.id,
          patientName: patientName.trim(),
          patientPhone: patientPhone.trim(),
          quantity: qty,
          status: 'Pending',
          reservationCode: code,
          notes: notes?.trim() ?? '',
        })
        .returning();

      await tx.insert(alerts).values({
        targetRole: 'pharmacy',
        pharmacyId: target.pharmacy.id,
        batchId: target.batch.id,
        alertType: 'availability',
        severity: 'info',
        title: `New Reservation ${code}: ${target.medicine.brandName}`,
        message: `${patientName.trim()} reserved ${qty} unit(s) of batch ${target.batch.batchNumber}.`,
      });

      await recordHashedAuditLog(tx, {
        actorUid: actor.uid,
        actorName: actor.fullName,
        actorRole: actor.role,
        action: 'RESERVATION_CREATED',
        entityType: 'medicine_reservation',
        entityId: code,
        details: `Reserved ${qty} unit(s) of ${target.medicine.brandName} (${target.batch.batchNumber}) at ${target.pharmacy.name}.`,
      });

      return created[0];
    });

    broadcastEvent('inventory:updated', {
      inventoryId: target.inv.id,
      pharmacyId: target.pharmacy.id,
      stockQuantity: target.inv.stockQuantity - qty,
    });
    broadcastEvent('reservation:created', { reservation });
    broadcastEvent('alert:created', { pharmacyId: target.pharmacy.id });

    res.status(201).json({ reservation });
  } catch (error) {
    console.error('Reservation error:', error);
    res.status(500).json({ error: 'Unable to create reservation.' });
  }
});

app.get('/api/reservations/mine', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const actor = await resolveActor(req);
    if (!actor) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const list = await db
      .select({
        reservation: medicineReservations,
        pharmacyName: pharmacies.name,
        pharmacyAddress: pharmacies.address,
        pharmacyPhone: pharmacies.phone,
        brandName: medicines.brandName,
        genericName: medicines.genericName,
        batchNumber: medicineBatches.batchNumber,
      })
      .from(medicineReservations)
      .innerJoin(pharmacies, eq(medicineReservations.pharmacyId, pharmacies.id))
      .innerJoin(medicineBatches, eq(medicineReservations.batchId, medicineBatches.id))
      .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
      .where(eq(medicineReservations.userId, actor.id))
      .orderBy(desc(medicineReservations.createdAt));

    res.json({ reservations: list });
  } catch (error) {
    console.error('Fetch reservations error:', error);
    res.status(500).json({ error: 'Failed to load reservations.' });
  }
});

// ---------- PHARMACY DASHBOARD & INVENTORY CRUD ----------
app.get('/api/pharmacy/dashboard', async (req, res) => {
  try {
    await ensureDatabaseReady();
    const pharmacyIdParam = req.query['pharmacyId'] ? Number(req.query['pharmacyId']) : null;

    const allPharmacies = await db.select().from(pharmacies).orderBy(pharmacies.id);
    const activePharmacy =
      (pharmacyIdParam ? allPharmacies.find((p) => p.id === pharmacyIdParam) : allPharmacies[0]) ??
      allPharmacies[0];

    if (!activePharmacy) {
      res.json({ pharmacy: null, items: [], metrics: {}, searches: [], reservations: [] });
      return;
    }

    const rows = await db
      .select({
        inventory: inventory,
        batch: medicineBatches,
        medicine: medicines,
        manufacturer: manufacturers,
        distributor: distributors,
      })
      .from(inventory)
      .innerJoin(medicineBatches, eq(inventory.batchId, medicineBatches.id))
      .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
      .innerJoin(manufacturers, eq(medicineBatches.manufacturerId, manufacturers.id))
      .innerJoin(distributors, eq(medicineBatches.distributorId, distributors.id))
      .where(and(eq(inventory.pharmacyId, activePharmacy.id), eq(inventory.isDeleted, false)))
      .orderBy(desc(inventory.updatedAt));

    const items = rows.map((r) => {
      const expiryInfo = computeExpiryInfo(r.batch.expiryDate);
      return {
        ...r,
        expiryInfo,
      };
    });

    const uniqueMedicines = new Set(items.map((i) => i.medicine.id)).size;
    const totalBatches = items.length;
    const availableStock = items.reduce(
      (sum, i) =>
        sum +
        (i.inventory.isBlockedForSale || i.expiryInfo.isExpired || i.batch.isRecalled
          ? 0
          : i.inventory.stockQuantity),
      0,
    );
    const expiringCount = items.filter((i) => i.expiryInfo.isExpiringSoon && !i.expiryInfo.isExpired).length;
    const expiredCount = items.filter((i) => i.expiryInfo.isExpired).length;
    const monitoredBatches = items.filter((i) => i.batch.tempStatus !== 'Data Unavailable');
    const compliantBatches = monitoredBatches.filter((i) => i.batch.tempStatus === 'Normal');
    const tempCompliancePct =
      monitoredBatches.length > 0
        ? Math.round((compliantBatches.length / monitoredBatches.length) * 100)
        : 0;

    const [recentSearches, reservations, pharmacyAlerts, recentAudits, incomingShipments, rawOrders] =
      await Promise.all([
        db.select().from(searchHistory).orderBy(desc(searchHistory.createdAt)).limit(12),
        db
          .select({
            reservation: medicineReservations,
            brandName: medicines.brandName,
            batchNumber: medicineBatches.batchNumber,
          })
          .from(medicineReservations)
          .innerJoin(medicineBatches, eq(medicineReservations.batchId, medicineBatches.id))
          .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
          .where(eq(medicineReservations.pharmacyId, activePharmacy.id))
          .orderBy(desc(medicineReservations.createdAt))
          .limit(20),
        db
          .select()
          .from(alerts)
          .where(or(eq(alerts.pharmacyId, activePharmacy.id), eq(alerts.targetRole, 'all')))
          .orderBy(desc(alerts.createdAt))
          .limit(25),
        db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(15),
        db
          .select({
            shipment: shipments,
            batchNumber: medicineBatches.batchNumber,
            brandName: medicines.brandName,
            genericName: medicines.genericName,
            expiryDate: medicineBatches.expiryDate,
          })
          .from(shipments)
          .innerJoin(medicineBatches, eq(shipments.batchId, medicineBatches.id))
          .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
          .where(
            and(
              eq(shipments.toRole, 'pharmacy'),
              eq(shipments.toOrgId, activePharmacy.id),
            ),
          )
          .orderBy(desc(shipments.createdAt))
          .limit(20),
        db
          .select()
          .from(medicineOrders)
          .where(eq(medicineOrders.pharmacyId, activePharmacy.id))
          .orderBy(desc(medicineOrders.createdAt))
          .limit(20),
      ]);

    const orderIds = rawOrders.map((o) => o.id);
    const orderItems =
      orderIds.length > 0
        ? await db
            .select()
            .from(medicineOrderItems)
            .where(inArray(medicineOrderItems.orderId, orderIds))
        : [];

    const orders = rawOrders.map((o) => ({
      ...o,
      items: orderItems.filter((i) => i.orderId === o.id),
    }));

    res.json({
      pharmacy: activePharmacy,
      allPharmacies,
      metrics: {
        totalMedicines: uniqueMedicines,
        totalBatches,
        availableStock,
        expiringCount,
        expiredCount,
        tempCompliancePct,
        monitoredCount: monitoredBatches.length,
      },
      items,
      recentSearches,
      reservations,
      incomingShipments,
      orders,
      alerts: pharmacyAlerts,
      auditLogs: recentAudits,
    });
  } catch (error) {
    console.error('Pharmacy dashboard error:', error);
    res.status(500).json({ error: 'Failed to load pharmacy dashboard.' });
  }
});

app.post('/api/pharmacy/inventory', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const actor = await resolveActor(req);
    if (!actor || !['pharmacy', 'admin'].includes(actor.role)) {
      res.status(403).json({ error: 'Pharmacist or Admin role required to add inventory.' });
      return;
    }

    const {
      pharmacyId,
      medicineId,
      newMedicine,
      distributorId,
      batchNumber,
      manufacturingDate,
      expiryDate,
      purchaseDate,
      supplierName,
      stockQuantity,
      lowStockThreshold,
      unitPriceInr,
      initialTempC,
      sensorId,
    } = req.body as {
      pharmacyId: number;
      medicineId?: number;
      newMedicine?: {
        brandName: string;
        genericName: string;
        composition: string;
        dosageForm: string;
        strength: string;
        manufacturerId: number;
        storageCategory: string;
        tempMinC: number;
        tempMaxC: number;
        requiresPrescription: boolean;
      };
      distributorId: number;
      batchNumber: string;
      manufacturingDate: string;
      expiryDate: string;
      purchaseDate: string;
      supplierName: string;
      stockQuantity: number;
      lowStockThreshold?: number;
      unitPriceInr: number;
      initialTempC?: number | null;
      sensorId?: string;
    };

    const normalizedBatch = batchNumber?.trim().toUpperCase();
    if (!pharmacyId || !normalizedBatch || !manufacturingDate || !expiryDate || !purchaseDate) {
      res.status(400).json({ error: 'Missing required batch or date fields.' });
      return;
    }

    // Duplicate batch detection
    const dup = await db
      .select()
      .from(medicineBatches)
      .where(eq(medicineBatches.batchNumber, normalizedBatch))
      .limit(1);
    if (dup.length > 0) {
      res.status(409).json({
        error: `Duplicate batch detected: Batch number ${normalizedBatch} already exists in MedTraceX traceability ledger.`,
      });
      return;
    }

    let targetMedId = medicineId;
    let targetMed: typeof medicines.$inferSelect | undefined;

    if (targetMedId) {
      const m = await db.select().from(medicines).where(eq(medicines.id, targetMedId)).limit(1);
      targetMed = m[0];
    } else if (newMedicine?.brandName && newMedicine?.genericName) {
      const insertedMed = await db
        .insert(medicines)
        .values({
          brandName: newMedicine.brandName.trim(),
          genericName: newMedicine.genericName.trim(),
          composition: newMedicine.composition?.trim() || newMedicine.genericName.trim(),
          dosageForm: newMedicine.dosageForm || 'Tablet',
          strength: newMedicine.strength || 'Standard',
          manufacturerId: newMedicine.manufacturerId,
          storageCategory: newMedicine.storageCategory || 'Controlled Room 15–25°C',
          tempMinC: Number(newMedicine.tempMinC ?? 15),
          tempMaxC: Number(newMedicine.tempMaxC ?? 25),
          requiresPrescription: Boolean(newMedicine.requiresPrescription),
          barcodePrefix: `890${Math.floor(1000 + Math.random() * 9000)}`,
          isSampleData: false,
        })
        .returning();
      targetMed = insertedMed[0];
      targetMedId = targetMed.id;
    }

    if (!targetMed || !targetMedId) {
      res.status(400).json({ error: 'Valid medicine selection or new medicine details required.' });
      return;
    }

    const pharmacyRow = await db.select().from(pharmacies).where(eq(pharmacies.id, pharmacyId)).limit(1);
    const distRow = await db.select().from(distributors).where(eq(distributors.id, distributorId)).limit(1);
    const mfgRow = await db
      .select()
      .from(manufacturers)
      .where(eq(manufacturers.id, targetMed.manufacturerId))
      .limit(1);

    if (!pharmacyRow[0] || !distRow[0] || !mfgRow[0]) {
      res.status(400).json({ error: 'Invalid pharmacy, distributor, or manufacturer reference.' });
      return;
    }

    const expiryInfo = computeExpiryInfo(expiryDate);
    const parsedTemp =
      initialTempC !== null && initialTempC !== undefined && String(initialTempC) !== ''
        ? Number(initialTempC)
        : null;
    const tempStatus = evaluateTempStatus(parsedTemp, targetMed.tempMinC, targetMed.tempMaxC);
    const tempViolation = tempStatus === 'Out of Range';
    const shouldBlock = expiryInfo.isExpired || tempViolation;
    const blockReason = expiryInfo.isExpired
      ? 'Batch is expired on intake. Automatically blocked from sale.'
      : tempViolation
        ? `Initial intake temperature (${parsedTemp}°C) outside permitted range (${targetMed.tempMinC}–${targetMed.tempMaxC}°C).`
        : null;

    const createdResult = await db.transaction(async (tx) => {
      const batchInserted = await tx
        .insert(medicineBatches)
        .values({
          medicineId: targetMedId!,
          manufacturerId: mfgRow[0].id,
          distributorId: distRow[0].id,
          batchNumber: normalizedBatch,
          qrCode: `MTX-QR-${normalizedBatch}`,
          batchQuantity: Math.max(1, Number(stockQuantity || 50)),
          manufacturingDate,
          expiryDate,
          purchaseDate,
          supplierName: supplierName?.trim() || distRow[0].name,
          storageMinC: targetMed!.tempMinC,
          storageMaxC: targetMed!.tempMaxC,
          currentTempC: parsedTemp,
          minRecordedTempC: parsedTemp,
          maxRecordedTempC: parsedTemp,
          tempStatus,
          lastTempUpdatedAt: parsedTemp !== null ? new Date() : null,
          qualityCleared: !tempViolation,
          isRecalled: false,
          verificationStatus: tempViolation ? 'Flagged' : 'Verified',
          isSampleData: false,
        })
        .returning();

      const batch = batchInserted[0];

      const invInserted = await tx
        .insert(inventory)
        .values({
          pharmacyId: pharmacyRow[0].id,
          batchId: batch.id,
          stockQuantity: Math.max(0, Number(stockQuantity || 0)),
          lowStockThreshold: Math.max(1, Number(lowStockThreshold || 15)),
          unitPriceInr: Math.max(0, Number(unitPriceInr || 0)),
          isBlockedForSale: shouldBlock,
          blockReason,
          isDeleted: false,
          isSampleData: false,
        })
        .returning();

      if (parsedTemp !== null) {
        await tx.insert(temperatureLogs).values({
          batchId: batch.id,
          pharmacyId: pharmacyRow[0].id,
          recordedTempC: parsedTemp,
          sensorId: sensorId?.trim() || `IOT-${pharmacyRow[0].city.slice(0, 3).toUpperCase()}-IN01`,
          sourceType: 'Simulated Telemetry',
          status: tempStatus === 'Data Unavailable' ? 'Normal' : tempStatus,
          recordedBy: actor.fullName,
          isSampleData: false,
        });
      }

      await tx.insert(supplyChainTransfers).values([
        {
          batchId: batch.id,
          stage: 'Manufacturer',
          fromEntity: mfgRow[0].name,
          toEntity: distRow[0].name,
          location: `${mfgRow[0].city} → ${distRow[0].city}`,
          responsibleUser: 'QA Batch Release Officer',
          responsibleRole: 'Manufacturer QA',
          shipmentDate: manufacturingDate,
          receivedDate: purchaseDate,
          storageCondition: targetMed!.storageCategory,
          tempAtTransferC: parsedTemp,
          verificationStatus: 'Verified',
          notes: 'Batch registered on intake.',
          isSampleData: false,
        },
        {
          batchId: batch.id,
          stage: 'Pharmacy',
          fromEntity: distRow[0].name,
          toEntity: pharmacyRow[0].name,
          location: `${pharmacyRow[0].city}, ${pharmacyRow[0].state}`,
          responsibleUser: actor.fullName,
          responsibleRole: 'Pharmacist',
          shipmentDate: purchaseDate,
          receivedDate: purchaseDate,
          storageCondition: targetMed!.storageCategory,
          tempAtTransferC: parsedTemp,
          verificationStatus: tempViolation ? 'Flagged' : 'Verified',
          notes: tempViolation ? 'Quarantined due to intake temp excursion.' : 'Verified into pharmacy stock.',
          isSampleData: false,
        },
      ]);

      if (expiryInfo.alertTier !== 'none') {
        await tx.insert(alerts).values({
          targetRole: 'pharmacy',
          pharmacyId: pharmacyRow[0].id,
          batchId: batch.id,
          alertType: expiryInfo.alertTier,
          severity: expiryInfo.isExpired || expiryInfo.alertTier === 'expiry_7' ? 'critical' : 'warning',
          title: `Expiry Notice (${expiryInfo.classification}): ${targetMed!.brandName}`,
          message: `Batch ${normalizedBatch} at ${pharmacyRow[0].name} has expiry ${expiryDate}.`,
        });
      }

      if (tempViolation) {
        await tx.insert(alerts).values({
          targetRole: 'all',
          pharmacyId: pharmacyRow[0].id,
          batchId: batch.id,
          alertType: 'temperature_violation',
          severity: 'critical',
          title: `Temperature Violation: ${targetMed!.brandName} (${normalizedBatch})`,
          message: blockReason ?? 'Temperature out of range.',
        });
      }

      await recordHashedAuditLog(tx, {
        actorUid: actor.uid,
        actorName: actor.fullName,
        actorRole: actor.role,
        action: 'INVENTORY_CREATED',
        entityType: 'inventory',
        entityId: String(invInserted[0].id),
        details: `Added ${stockQuantity} units of ${targetMed!.brandName} (Batch ${normalizedBatch}) at ${pharmacyRow[0].name}.`,
      });

      return { batch, inventory: invInserted[0] };
    });

    broadcastEvent('inventory:created', {
      pharmacyId: pharmacyRow[0].id,
      batchNumber: normalizedBatch,
    });
    if (tempViolation || expiryInfo.alertTier !== 'none') {
      broadcastEvent('alert:created', { pharmacyId: pharmacyRow[0].id });
    }

    res.status(201).json(createdResult);
  } catch (error) {
    console.error('Create inventory error:', error);
    res.status(500).json({ error: 'Failed to save inventory batch.' });
  }
});

app.patch('/api/pharmacy/inventory/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const actor = await resolveActor(req);
    if (!actor || !['pharmacy', 'admin'].includes(actor.role)) {
      res.status(403).json({ error: 'Pharmacist or Admin role required.' });
      return;
    }

    const id = Number(req.params['id']);
    const { stockQuantity, lowStockThreshold, unitPriceInr } = req.body as {
      stockQuantity?: number;
      lowStockThreshold?: number;
      unitPriceInr?: number;
    };

    const existing = await db
      .select({
        inv: inventory,
        batch: medicineBatches,
        medicine: medicines,
      })
      .from(inventory)
      .innerJoin(medicineBatches, eq(inventory.batchId, medicineBatches.id))
      .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
      .where(and(eq(inventory.id, id), eq(inventory.isDeleted, false)))
      .limit(1);

    if (existing.length === 0) {
      res.status(404).json({ error: 'Inventory record not found.' });
      return;
    }

    const nextQty =
      stockQuantity !== undefined ? Math.max(0, Number(stockQuantity)) : existing[0].inv.stockQuantity;
    const nextThreshold =
      lowStockThreshold !== undefined
        ? Math.max(1, Number(lowStockThreshold))
        : existing[0].inv.lowStockThreshold;
    const nextPrice =
      unitPriceInr !== undefined ? Math.max(0, Number(unitPriceInr)) : existing[0].inv.unitPriceInr;

    const updated = await db
      .update(inventory)
      .set({
        stockQuantity: nextQty,
        lowStockThreshold: nextThreshold,
        unitPriceInr: nextPrice,
        updatedAt: new Date(),
      })
      .where(eq(inventory.id, id))
      .returning();

    if (existing[0].inv.stockQuantity === 0 && nextQty > 0) {
      await db.insert(alerts).values({
        targetRole: 'patient',
        pharmacyId: existing[0].inv.pharmacyId,
        batchId: existing[0].batch.id,
        alertType: 'back_in_stock',
        severity: 'info',
        title: `Back in Stock: ${existing[0].medicine.brandName}`,
        message: `${nextQty} units of batch ${existing[0].batch.batchNumber} are now available.`,
      });
      broadcastEvent('alert:created', { pharmacyId: existing[0].inv.pharmacyId });
    } else if (nextQty > 0 && nextQty <= nextThreshold) {
      await db.insert(alerts).values({
        targetRole: 'pharmacy',
        pharmacyId: existing[0].inv.pharmacyId,
        batchId: existing[0].batch.id,
        alertType: 'low_stock',
        severity: 'warning',
        title: `Low Stock: ${existing[0].medicine.brandName}`,
        message: `Stock updated to ${nextQty} units (threshold: ${nextThreshold}) for batch ${existing[0].batch.batchNumber}.`,
      });
      broadcastEvent('alert:created', { pharmacyId: existing[0].inv.pharmacyId });
    }

    await recordHashedAuditLog(db, {
      actorUid: actor.uid,
      actorName: actor.fullName,
      actorRole: actor.role,
      action: 'INVENTORY_UPDATED',
      entityType: 'inventory',
      entityId: String(id),
      details: `Updated ${existing[0].medicine.brandName} (${existing[0].batch.batchNumber}): stock=${nextQty}, price=₹${nextPrice}.`,
    });

    broadcastEvent('inventory:updated', {
      inventoryId: id,
      pharmacyId: existing[0].inv.pharmacyId,
      stockQuantity: nextQty,
    });

    res.json({ inventory: updated[0] });
  } catch (error) {
    console.error('Update inventory error:', error);
    res.status(500).json({ error: 'Failed to update inventory.' });
  }
});

app.delete('/api/pharmacy/inventory/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const actor = await resolveActor(req);
    if (!actor || !['pharmacy', 'admin'].includes(actor.role)) {
      res.status(403).json({ error: 'Pharmacist or Admin role required.' });
      return;
    }

    const id = Number(req.params['id']);
    const existing = await db
      .select({
        inv: inventory,
        batch: medicineBatches,
        medicine: medicines,
      })
      .from(inventory)
      .innerJoin(medicineBatches, eq(inventory.batchId, medicineBatches.id))
      .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
      .where(and(eq(inventory.id, id), eq(inventory.isDeleted, false)))
      .limit(1);

    if (existing.length === 0) {
      res.status(404).json({ error: 'Inventory record not found.' });
      return;
    }

    await db
      .update(inventory)
      .set({ isDeleted: true, updatedAt: new Date() })
      .where(eq(inventory.id, id));

    await recordHashedAuditLog(db, {
      actorUid: actor.uid,
      actorName: actor.fullName,
      actorRole: actor.role,
      action: 'INVENTORY_DELETED',
      entityType: 'inventory',
      entityId: String(id),
      details: `Soft-deleted inventory record for ${existing[0].medicine.brandName} (Batch ${existing[0].batch.batchNumber}) with audit history preserved.`,
    });

    broadcastEvent('inventory:deleted', { inventoryId: id, pharmacyId: existing[0].inv.pharmacyId });
    res.json({ deleted: true });
  } catch (error) {
    console.error('Delete inventory error:', error);
    res.status(500).json({ error: 'Failed to delete inventory record.' });
  }
});

app.patch('/api/pharmacy/reservations/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const actor = await resolveActor(req);
    if (!actor || !['pharmacy', 'admin'].includes(actor.role)) {
      res.status(403).json({ error: 'Pharmacist or Admin role required.' });
      return;
    }

    const id = Number(req.params['id']);
    const { status } = req.body as { status: string };
    const allowed = ['Pending', 'Confirmed', 'Ready for Pickup', 'Completed', 'Cancelled'];
    if (!allowed.includes(status)) {
      res.status(400).json({ error: 'Invalid reservation status.' });
      return;
    }

    const rows = await db
      .select({
        resv: medicineReservations,
        pharmacy: pharmacies,
        batch: medicineBatches,
      })
      .from(medicineReservations)
      .innerJoin(pharmacies, eq(medicineReservations.pharmacyId, pharmacies.id))
      .innerJoin(medicineBatches, eq(medicineReservations.batchId, medicineBatches.id))
      .where(eq(medicineReservations.id, id))
      .limit(1);

    if (rows.length === 0) {
      res.status(404).json({ error: 'Reservation not found.' });
      return;
    }

    const updated = await db
      .update(medicineReservations)
      .set({ status })
      .where(eq(medicineReservations.id, id))
      .returning();

    if (status === 'Completed') {
      await db.insert(supplyChainTransfers).values({
        batchId: rows[0].batch.id,
        stage: 'Patient',
        fromEntity: rows[0].pharmacy.name,
        toEntity: `Patient (${rows[0].resv.patientName})`,
        location: `${rows[0].pharmacy.city}, ${rows[0].pharmacy.state}`,
        quantity: rows[0].resv.quantity,
        responsibleUser: actor.fullName,
        responsibleRole: 'Dispensing Pharmacist',
        shipmentDate: new Date().toISOString().slice(0, 10),
        receivedDate: new Date().toISOString().slice(0, 10),
        storageCondition: `Verified Dispense (${rows[0].batch.tempStatus})`,
        tempAtTransferC: rows[0].batch.currentTempC,
        verificationStatus: 'Verified',
        notes: `Reservation ${rows[0].resv.reservationCode} dispensed (${rows[0].resv.quantity} units).`,
        isSampleData: false,
      });
    }

    await db.insert(alerts).values({
      targetRole: 'patient',
      pharmacyId: rows[0].pharmacy.id,
      batchId: rows[0].batch.id,
      alertType: 'reservation_update',
      severity: status === 'Cancelled' ? 'warning' : 'info',
      title: `Reservation ${rows[0].resv.reservationCode}: ${status}`,
      message: `${rows[0].pharmacy.name} updated your reservation status to ${status}.`,
    });

    await recordHashedAuditLog(db, {
      actorUid: actor.uid,
      actorName: actor.fullName,
      actorRole: actor.role,
      action: 'RESERVATION_STATUS_UPDATED',
      entityType: 'medicine_reservation',
      entityId: rows[0].resv.reservationCode,
      details: `Reservation marked as ${status}.`,
    });

    broadcastEvent('reservation:updated', { reservation: updated[0] });
    broadcastEvent('alert:created', { targetRole: 'patient' });
    res.json({ reservation: updated[0] });
  } catch (error) {
    console.error('Update reservation error:', error);
    res.status(500).json({ error: 'Failed to update reservation.' });
  }
});

// ---------- TEMPERATURE MONITORING ENGINE ----------
app.post('/api/temperature/log', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const actor = await resolveActor(req);
    if (!actor || !['pharmacy', 'distributor', 'admin'].includes(actor.role)) {
      res.status(403).json({ error: 'Authorized supply-chain role required.' });
      return;
    }

    const { batchId, pharmacyId, recordedTempC, humidityPct, sensorId, sourceType } = req.body as {
      batchId: number;
      pharmacyId?: number | null;
      recordedTempC: number;
      humidityPct?: number | null;
      sensorId?: string;
      sourceType?: 'IoT Sensor' | 'Simulated Telemetry' | 'Manual Audit';
    };

    const tempVal = Number(recordedTempC);
    const parsedHumidity =
      humidityPct !== undefined && humidityPct !== null && String(humidityPct) !== ''
        ? Number(humidityPct)
        : null;
    if (!batchId || Number.isNaN(tempVal)) {
      res.status(400).json({ error: 'Batch ID and valid numeric temperature are required.' });
      return;
    }

    const batchRows = await db
      .select({ batch: medicineBatches, medicine: medicines })
      .from(medicineBatches)
      .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
      .where(eq(medicineBatches.id, batchId))
      .limit(1);

    if (batchRows.length === 0) {
      res.status(404).json({ error: 'Batch not found.' });
      return;
    }

    const { batch, medicine } = batchRows[0];
    const nextStatus = evaluateTempStatus(tempVal, batch.storageMinC, batch.storageMaxC);
    const nextHumidityStatus = evaluateHumidityStatus(
      parsedHumidity,
      batch.humidityMinPct,
      batch.humidityMaxPct,
    );
    const nextMin =
      batch.minRecordedTempC === null ? tempVal : Math.min(batch.minRecordedTempC, tempVal);
    const nextMax =
      batch.maxRecordedTempC === null ? tempVal : Math.max(batch.maxRecordedTempC, tempVal);
    const isViolation = nextStatus === 'Out of Range';
    const isHumidityViolation = nextHumidityStatus === 'Out of Range';

    const logEntry = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(temperatureLogs)
        .values({
          batchId: batch.id,
          pharmacyId: pharmacyId ?? null,
          recordedTempC: tempVal,
          humidityPct: parsedHumidity,
          sensorId: sensorId?.trim() || 'IOT-SIM-NODE-01',
          sourceType: sourceType || 'Simulated Telemetry',
          status: nextStatus === 'Data Unavailable' ? 'Normal' : nextStatus,
          recordedBy: actor.fullName,
          isSampleData: false,
        })
        .returning();

      await tx
        .update(medicineBatches)
        .set({
          currentTempC: tempVal,
          minRecordedTempC: nextMin,
          maxRecordedTempC: nextMax,
          tempStatus: nextStatus,
          currentHumidityPct:
            parsedHumidity !== null ? parsedHumidity : batch.currentHumidityPct,
          lastTempUpdatedAt: new Date(),
          qualityCleared: isViolation ? false : batch.qualityCleared,
          verificationStatus: isViolation ? 'Flagged' : batch.verificationStatus,
        })
        .where(eq(medicineBatches.id, batch.id));

      if (isViolation) {
        const blockMsg = `Temperature excursion (${tempVal}°C outside ${batch.storageMinC}–${batch.storageMaxC}°C). Blocked pending quality review.`;
        await tx
          .update(inventory)
          .set({
            isBlockedForSale: true,
            blockReason: blockMsg,
            updatedAt: new Date(),
          })
          .where(eq(inventory.batchId, batch.id));

        await tx.insert(alerts).values({
          targetRole: 'all',
          pharmacyId: pharmacyId ?? null,
          batchId: batch.id,
          alertType: 'temperature_violation',
          severity: 'critical',
          title: `Temperature Violation: ${medicine.brandName} (${batch.batchNumber})`,
          message: blockMsg,
        });

        await recordHashedAuditLog(tx, {
          actorUid: actor.uid,
          actorName: actor.fullName,
          actorRole: actor.role,
          action: 'TEMP_VIOLATION_FLAGGED',
          entityType: 'medicine_batch',
          entityId: batch.batchNumber,
          details: blockMsg,
        });
      }

      if (isHumidityViolation && parsedHumidity !== null) {
        const humMsg = `Humidity violation (${parsedHumidity}% RH outside ${batch.humidityMinPct}–${batch.humidityMaxPct}% RH).`;
        await tx.insert(alerts).values({
          targetRole: 'all',
          pharmacyId: pharmacyId ?? null,
          batchId: batch.id,
          alertType: 'humidity_violation',
          severity: 'warning',
          title: `Humidity Violation: ${medicine.brandName} (${batch.batchNumber})`,
          message: humMsg,
        });
      }

      return inserted[0];
    });

    broadcastEvent('temperature:logged', {
      batchId: batch.id,
      batchNumber: batch.batchNumber,
      recordedTempC: tempVal,
      humidityPct: parsedHumidity,
      tempStatus: nextStatus,
    });
    if (isViolation || isHumidityViolation) {
      broadcastEvent('alert:created', { batchId: batch.id });
    }

    res.status(201).json({
      log: logEntry,
      tempStatus: nextStatus,
      humidityStatus: nextHumidityStatus,
      flagged: isViolation,
    });
  } catch (error) {
    console.error('Temperature log error:', error);
    res.status(500).json({ error: 'Failed to record temperature reading.' });
  }
});

app.post('/api/temperature/review', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const actor = await resolveActor(req);
    if (!actor || !['pharmacy', 'admin'].includes(actor.role)) {
      res.status(403).json({ error: 'Authorized Pharmacist or Admin required for quality review.' });
      return;
    }

    const { batchId, reviewNotes, approveClearance } = req.body as {
      batchId: number;
      reviewNotes: string;
      approveClearance: boolean;
    };

    const batchRows = await db
      .select()
      .from(medicineBatches)
      .where(eq(medicineBatches.id, batchId))
      .limit(1);
    if (batchRows.length === 0) {
      res.status(404).json({ error: 'Batch not found.' });
      return;
    }
    const batch = batchRows[0];
    const expiryInfo = computeExpiryInfo(batch.expiryDate);

    if (approveClearance && (expiryInfo.isExpired || batch.isRecalled)) {
      res.status(400).json({ error: 'Cannot clear expired or recalled batches for sale.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(medicineBatches)
        .set({
          qualityCleared: approveClearance,
          verificationStatus: approveClearance ? 'Verified' : 'Flagged',
        })
        .where(eq(medicineBatches.id, batch.id));

      if (approveClearance) {
        await tx
          .update(inventory)
          .set({ isBlockedForSale: false, blockReason: null, updatedAt: new Date() })
          .where(eq(inventory.batchId, batch.id));
      }

      await recordHashedAuditLog(tx, {
        actorUid: actor.uid,
        actorName: actor.fullName,
        actorRole: actor.role,
        action: approveClearance ? 'QUALITY_REVIEW_CLEARED' : 'QUALITY_REVIEW_REJECTED',
        entityType: 'medicine_batch',
        entityId: batch.batchNumber,
        details: reviewNotes?.trim() || 'Authorized quality inspection completed.',
      });
    });

    broadcastEvent('inventory:updated', { batchId: batch.id });
    res.json({ cleared: approveClearance });
  } catch (error) {
    console.error('Quality review error:', error);
    res.status(500).json({ error: 'Failed to submit quality review.' });
  }
});

// ---------- DISTRIBUTOR DASHBOARD ----------
app.get('/api/distributor/dashboard', async (req, res) => {
  try {
    await ensureDatabaseReady();
    const distributorIdParam = req.query['distributorId'] ? Number(req.query['distributorId']) : null;
    const allDistributors = await db.select().from(distributors).orderBy(distributors.id);
    const activeDistributor =
      (distributorIdParam
        ? allDistributors.find((d) => d.id === distributorIdParam)
        : allDistributors[0]) ?? allDistributors[0];

    if (!activeDistributor) {
      res.json({ distributor: null, allDistributors: [], batches: [], transfers: [] });
      return;
    }

    const batches = await db
      .select({
        batch: medicineBatches,
        medicine: medicines,
        manufacturer: manufacturers,
      })
      .from(medicineBatches)
      .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
      .innerJoin(manufacturers, eq(medicineBatches.manufacturerId, manufacturers.id))
      .where(eq(medicineBatches.distributorId, activeDistributor.id))
      .orderBy(desc(medicineBatches.createdAt));

    const transfers = await db
      .select({
        transfer: supplyChainTransfers,
        batchNumber: medicineBatches.batchNumber,
        brandName: medicines.brandName,
      })
      .from(supplyChainTransfers)
      .innerJoin(medicineBatches, eq(supplyChainTransfers.batchId, medicineBatches.id))
      .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
      .where(eq(medicineBatches.distributorId, activeDistributor.id))
      .orderBy(desc(supplyChainTransfers.createdAt))
      .limit(30);

    res.json({
      distributor: activeDistributor,
      allDistributors,
      batches: batches.map((b) => ({ ...b, expiryInfo: computeExpiryInfo(b.batch.expiryDate) })),
      transfers,
    });
  } catch (error) {
    console.error('Distributor dashboard error:', error);
    res.status(500).json({ error: 'Failed to load distributor dashboard.' });
  }
});

app.post('/api/distributor/transfers', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const actor = await resolveActor(req);
    if (!actor || !['distributor', 'admin'].includes(actor.role)) {
      res.status(403).json({ error: 'Distributor or Admin role required.' });
      return;
    }

    const {
      batchId,
      stage,
      fromEntity,
      toEntity,
      location,
      shipmentDate,
      receivedDate,
      storageCondition,
      tempAtTransferC,
      notes,
    } = req.body as {
      batchId: number;
      stage: string;
      fromEntity: string;
      toEntity: string;
      location: string;
      shipmentDate: string;
      receivedDate?: string;
      storageCondition: string;
      tempAtTransferC?: number | null;
      notes?: string;
    };

    if (!batchId || !fromEntity?.trim() || !toEntity?.trim() || !location?.trim()) {
      res.status(400).json({ error: 'Batch, entities, and location are required.' });
      return;
    }

    const created = await db
      .insert(supplyChainTransfers)
      .values({
        batchId: Number(batchId),
        stage: stage || 'Distributor',
        fromEntity: fromEntity.trim(),
        toEntity: toEntity.trim(),
        location: location.trim(),
        responsibleUser: actor.fullName,
        responsibleRole: 'Distributor Logistics',
        shipmentDate: shipmentDate || new Date().toISOString().slice(0, 10),
        receivedDate: receivedDate || null,
        storageCondition: storageCondition || 'Cold Chain 2–8°C',
        tempAtTransferC: tempAtTransferC !== undefined && tempAtTransferC !== null ? Number(tempAtTransferC) : null,
        verificationStatus: 'Verified',
        notes: notes?.trim() ?? '',
        isSampleData: false,
      })
      .returning();

    await recordHashedAuditLog(db, {
      actorUid: actor.uid,
      actorName: actor.fullName,
      actorRole: actor.role,
      action: 'SUPPLY_CHAIN_TRANSFER_RECORDED',
      entityType: 'supply_chain_transfer',
      entityId: String(created[0].id),
      details: `${stage}: ${fromEntity} → ${toEntity} at ${location}.`,
    });

    broadcastEvent('transfer:created', { batchId });
    res.status(201).json({ transfer: created[0] });
  } catch (error) {
    console.error('Create transfer error:', error);
    res.status(500).json({ error: 'Failed to record transfer.' });
  }
});

// ---------- SUPER ADMIN DASHBOARD ----------
app.get('/api/admin/dashboard', async (_req, res) => {
  try {
    await ensureDatabaseReady();
    const [
      allManufacturers,
      allDistributors,
      allPharmacies,
      allMedicines,
      allBatches,
      allInventory,
      allUsers,
      allAlerts,
      allAudits,
      allRecalls,
      allQrScans,
      allReports,
      auditChainStatus,
    ] = await Promise.all([
      db.select().from(manufacturers).orderBy(manufacturers.id),
      db.select().from(distributors).orderBy(distributors.id),
      db.select().from(pharmacies).orderBy(pharmacies.id),
      db.select().from(medicines).orderBy(medicines.brandName),
      db
        .select({
          batch: medicineBatches,
          medicine: medicines,
          manufacturer: manufacturers,
          distributor: distributors,
        })
        .from(medicineBatches)
        .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
        .innerJoin(manufacturers, eq(medicineBatches.manufacturerId, manufacturers.id))
        .innerJoin(distributors, eq(medicineBatches.distributorId, distributors.id))
        .orderBy(desc(medicineBatches.createdAt)),
      db.select().from(inventory).where(eq(inventory.isDeleted, false)),
      db.select().from(users).orderBy(desc(users.createdAt)),
      db.select().from(alerts).orderBy(desc(alerts.createdAt)).limit(50),
      db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(50),
      db
        .select({
          recall: recallRecords,
          batchNumber: medicineBatches.batchNumber,
          brandName: medicines.brandName,
        })
        .from(recallRecords)
        .innerJoin(medicineBatches, eq(recallRecords.batchId, medicineBatches.id))
        .innerJoin(medicines, eq(recallRecords.medicineId, medicines.id))
        .orderBy(desc(recallRecords.issuedAt)),
      db.select().from(qrScans).orderBy(desc(qrScans.scannedAt)).limit(50),
      db.select().from(suspiciousReports).orderBy(desc(suspiciousReports.createdAt)).limit(40),
      verifyAuditChain(),
    ]);

    const enrichedBatches = allBatches.map((b) => ({
      ...b,
      expiryInfo: computeExpiryInfo(b.batch.expiryDate),
    }));

    const availableStock = allInventory.reduce(
      (sum, inv) => sum + (inv.isBlockedForSale ? 0 : inv.stockQuantity),
      0,
    );
    const expiredBatchCount = enrichedBatches.filter((b) => b.expiryInfo.isExpired).length;
    const tempViolationCount = enrichedBatches.filter(
      (b) => b.batch.tempStatus === 'Out of Range',
    ).length;
    const recalledBatchCount = enrichedBatches.filter((b) => b.batch.isRecalled).length;
    const totalPatients = allUsers.filter((u) => u.role === 'patient').length;
    const suspiciousScansCount = allQrScans.filter((s) => s.verdict !== 'VERIFIED').length;
    const activeAlertsCount = allAlerts.filter((a) => !a.isResolved).length;

    const suspiciousRecords = enrichedBatches.filter(
      (b) =>
        b.batch.tempStatus === 'Out of Range' ||
        (b.medicine.storageCategory.includes('Cold Chain') &&
          b.batch.tempStatus === 'Data Unavailable') ||
        b.batch.isRecalled ||
        b.expiryInfo.isExpired,
    );

    res.json({
      metrics: {
        totalPatients,
        totalManufacturers: allManufacturers.length,
        totalDistributors: allDistributors.length,
        totalPharmacies: allPharmacies.length,
        verifiedPharmacies: allPharmacies.filter((p) => p.verificationStatus === 'verified').length,
        totalMedicines: allMedicines.length,
        totalBatches: enrichedBatches.length,
        availableStock,
        qrScansCount: allQrScans.length,
        suspiciousScansCount,
        expiredBatchCount,
        tempViolationCount,
        recalledBatchCount,
        activeAlertsCount,
        activeUsers: allUsers.length,
      },
      manufacturers: allManufacturers,
      distributors: allDistributors,
      pharmacies: allPharmacies,
      batches: enrichedBatches,
      suspiciousRecords,
      qrScans: allQrScans,
      suspiciousReports: allReports,
      users: allUsers,
      alerts: allAlerts,
      auditLogs: allAudits,
      auditChainStatus,
      recalls: allRecalls,
    });
  } catch (error) {
    console.error('Admin dashboard error:', error);
    res.status(500).json({ error: 'Failed to load admin dashboard.' });
  }
});

app.patch('/api/admin/pharmacies/:id/verify', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const actor = await resolveActor(req);
    if (!actor || actor.role !== 'admin') {
      res.status(403).json({ error: 'Super Admin role required to verify pharmacies.' });
      return;
    }

    const id = Number(req.params['id']);
    const { verificationStatus } = req.body as { verificationStatus: 'verified' | 'pending' | 'rejected' };
    if (!['verified', 'pending', 'rejected'].includes(verificationStatus)) {
      res.status(400).json({ error: 'Invalid verification status.' });
      return;
    }

    const updated = await db
      .update(pharmacies)
      .set({ verificationStatus })
      .where(eq(pharmacies.id, id))
      .returning();

    if (updated.length === 0) {
      res.status(404).json({ error: 'Pharmacy not found.' });
      return;
    }

    await recordHashedAuditLog(db, {
      actorUid: actor.uid,
      actorName: actor.fullName,
      actorRole: actor.role,
      action: 'PHARMACY_VERIFICATION_UPDATED',
      entityType: 'pharmacy',
      entityId: String(id),
      details: `${updated[0].name} license (${updated[0].licenseNumber}) marked as ${verificationStatus}.`,
    });

    broadcastEvent('pharmacy:updated', { pharmacy: updated[0] });
    res.json({ pharmacy: updated[0] });
  } catch (error) {
    console.error('Verify pharmacy error:', error);
    res.status(500).json({ error: 'Failed to update pharmacy verification.' });
  }
});

app.post('/api/admin/recalls', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const actor = await resolveActor(req);
    if (!actor || actor.role !== 'admin') {
      res.status(403).json({ error: 'Super Admin role required to issue batch recalls.' });
      return;
    }

    const { batchId, recallReason, severity } = req.body as {
      batchId: number;
      recallReason: string;
      severity: 'Class I' | 'Class II' | 'Class III';
    };

    const batchRows = await db
      .select({ batch: medicineBatches, medicine: medicines })
      .from(medicineBatches)
      .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
      .where(eq(medicineBatches.id, Number(batchId)))
      .limit(1);

    if (batchRows.length === 0) {
      res.status(404).json({ error: 'Batch not found.' });
      return;
    }

    const { batch, medicine } = batchRows[0];
    if (!recallReason?.trim()) {
      res.status(400).json({ error: 'Recall reason is required.' });
      return;
    }

    const recall = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(recallRecords)
        .values({
          batchId: batch.id,
          medicineId: medicine.id,
          recallReason: recallReason.trim(),
          issuedBy: `${actor.fullName} (Super Admin)`,
          severity: severity || 'Class I',
          status: 'Active',
          isSampleData: false,
        })
        .returning();

      await tx
        .update(medicineBatches)
        .set({
          isRecalled: true,
          qualityCleared: false,
          verificationStatus: 'Recalled',
        })
        .where(eq(medicineBatches.id, batch.id));

      await tx
        .update(inventory)
        .set({
          isBlockedForSale: true,
          blockReason: `${severity || 'Class I'} Recall: ${recallReason.trim()}`,
          updatedAt: new Date(),
        })
        .where(eq(inventory.batchId, batch.id));

      await tx.insert(alerts).values({
        targetRole: 'all',
        batchId: batch.id,
        alertType: 'recall',
        severity: 'critical',
        title: `${severity || 'Class I'} Recall Issued: ${medicine.brandName} (${batch.batchNumber})`,
        message: recallReason.trim(),
      });

      await recordHashedAuditLog(tx, {
        actorUid: actor.uid,
        actorName: actor.fullName,
        actorRole: actor.role,
        action: 'BATCH_RECALLED',
        entityType: 'medicine_batch',
        entityId: batch.batchNumber,
        details: `${severity || 'Class I'} recall issued: ${recallReason.trim()}`,
      });

      return inserted[0];
    });

    broadcastEvent('recall:issued', { batchId: batch.id, batchNumber: batch.batchNumber });
    broadcastEvent('alert:created', { batchId: batch.id });
    res.status(201).json({ recall });
  } catch (error) {
    console.error('Issue recall error:', error);
    res.status(500).json({ error: 'Failed to issue recall.' });
  }
});

// ---------- ALERTS & NOTIFICATIONS ----------
app.get('/api/alerts', async (_req, res) => {
  try {
    await ensureDatabaseReady();
    const list = await db.select().from(alerts).orderBy(desc(alerts.createdAt)).limit(40);
    res.json({ alerts: list });
  } catch (error) {
    console.error('Alerts fetch error:', error);
    res.status(500).json({ error: 'Failed to load alerts.' });
  }
});

app.patch('/api/alerts/:id/read', async (req, res) => {
  try {
    await ensureDatabaseReady();
    const id = Number(req.params['id']);
    await db.update(alerts).set({ isRead: true }).where(eq(alerts.id, id));
    res.json({ ok: true });
  } catch (error) {
    console.error('Mark alert read error:', error);
    res.status(500).json({ error: 'Failed to mark alert read.' });
  }
});

// ---------- MULTILINGUAL MEDICINE SPELLCHECK & CONFIRMATION ----------
const COMMON_INDIAN_MEDICINES = [
  'Dolo 650',
  'Paracetamol',
  'Crocin',
  'Calpol',
  'Insulin Glargine',
  'Basalog',
  'Lantus',
  'Augmentin',
  'Amoxicillin',
  'Azithromycin',
  'Cefixime',
  'Cetirizine',
  'Montair LC',
  'Montelukast',
  'Pantoprazole',
  'Pan D',
  'Rabeprazole',
  'Rabishield',
  'Metformin',
  'Glycomet',
  'Telmisartan',
  'Amlodipine',
  'Atorvastatin',
  'Ecosprin',
  'Thyronorm',
  'Combiflam',
  'Ofloxacin',
  'Digene',
  'ORS',
  'Becosules',
  'Shelcal 500',
  'Allegra',
  'Sinarest',
  'Meftal Spas',
  'Zerodol SP',
];

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function buildLocalizedDidYouMean(medicine: string, lang: string): string {
  if (lang === 'te-IN') return `మీరు ${medicine} గురించి అడుగుతున్నారా?`;
  if (lang === 'kn-IN') return `ನೀವು ${medicine} ಕೇಳುತ್ತಿದ್ದೀರಾ?`;
  if (lang === 'hi-IN') return `क्या आपका मतलब ${medicine} है?`;
  return `Did you mean ${medicine}?`;
}

app.post('/api/medicine/spellcheck', async (req, res) => {
  try {
    await ensureDatabaseReady();
    const { query, lang = 'en-IN' } = req.body as { query?: string; lang?: string };
    const trimmed = (query ?? '').trim();
    if (trimmed.length < 2) {
      res.status(400).json({ error: 'Medicine name is too short.' });
      return;
    }

    const dbMeds = await db
      .select({ brandName: medicines.brandName, genericName: medicines.genericName })
      .from(medicines);
    const dictionary = Array.from(
      new Set([
        ...COMMON_INDIAN_MEDICINES,
        ...dbMeds.flatMap((m) => [m.brandName, m.genericName]),
      ]),
    );

    const exactMatch = dictionary.find(
      (item) => item.toLowerCase() === trimmed.toLowerCase(),
    );
    if (exactMatch) {
      res.json({
        original: trimmed,
        corrected: exactMatch,
        needsConfirmation: false,
        didYouMeanText: '',
      });
      return;
    }

    let corrected = trimmed;
    let needsConfirmation = false;

    const geminiKey = process.env['GEMINI_API_KEY']?.trim();
    if (geminiKey) {
      try {
        const ai = new GoogleGenAI({
          apiKey: geminiKey,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
        });
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `The user searched or spoke a medicine name in India (language code: ${lang}): "${trimmed}".
Common catalog medicines include: ${dictionary.slice(0, 45).join(', ')}.
1. Correct any spelling mistake or translate/transliterate Telugu, Kannada, or Hindi spoken medicine names (e.g., "పారాసిటమాల్", "డోలో 650", "ಪ್ಯಾರಸಿಟಮಾಲ್", "पैरासिटामोल", "paracitamol", "augmintin", "insuline") into the single standard English medicine brand or generic name (e.g., "Paracetamol", "Dolo 650", "Augmentin", "Insulin Glargine").
2. Never recommend dosages or substitute a different drug; only correct spelling or transliterate the requested medicine name.
3. Also provide a short natural "Did you mean <medicine>?" question in language ${lang}.`,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                correctedMedicine: { type: Type.STRING },
                isTypoOrNonEnglish: { type: Type.BOOLEAN },
                didYouMeanPrompt: { type: Type.STRING },
              },
              required: ['correctedMedicine', 'isTypoOrNonEnglish', 'didYouMeanPrompt'],
            },
          },
        });
        const parsed = JSON.parse(response.text || '{}') as {
          correctedMedicine?: string;
          isTypoOrNonEnglish?: boolean;
          didYouMeanPrompt?: string;
        };
        if (parsed.correctedMedicine && parsed.correctedMedicine.trim()) {
          corrected = parsed.correctedMedicine.trim();
          const changed = corrected.toLowerCase() !== trimmed.toLowerCase();
          needsConfirmation = Boolean(changed || parsed.isTypoOrNonEnglish);
          res.json({
            original: trimmed,
            corrected,
            needsConfirmation,
            didYouMeanText:
              needsConfirmation
                ? parsed.didYouMeanPrompt?.trim() || buildLocalizedDidYouMean(corrected, lang)
                : '',
          });
          return;
        }
      } catch (err) {
        console.warn('Gemini spellcheck fallback to fuzzy matcher:', err);
      }
    }

    // Deterministic fuzzy fallback (when Gemini unavailable or non-JSON)
    const lowerQ = trimmed.toLowerCase();
    let bestWord = trimmed;
    let bestDist = Infinity;
    for (const candidate of dictionary) {
      const lowerC = candidate.toLowerCase();
      if (lowerC.includes(lowerQ) || lowerQ.includes(lowerC)) {
        bestWord = candidate;
        bestDist = 1;
        break;
      }
      const dist = levenshtein(lowerQ, lowerC);
      if (dist < bestDist) {
        bestDist = dist;
        bestWord = candidate;
      }
    }

    const maxAllowed = Math.max(2, Math.floor(bestWord.length * 0.45));
    if (bestDist <= maxAllowed && bestWord.toLowerCase() !== lowerQ) {
      corrected = bestWord;
      needsConfirmation = true;
    }

    res.json({
      original: trimmed,
      corrected,
      needsConfirmation,
      didYouMeanText: needsConfirmation ? buildLocalizedDidYouMean(corrected, lang) : '',
    });
  } catch (error) {
    console.error('Spellcheck error:', error);
    res.status(500).json({ error: 'Unable to check medicine spelling.' });
  }
});

// ---------- LIVE PHARMACY SHOP MEDICINE AVAILABILITY STATUSES ----------
app.get('/api/pharmacy/live-statuses', async (req, res) => {
  try {
    await ensureDatabaseReady();
    const medicineQ = String(req.query['medicine'] ?? '').trim().toLowerCase();
    const lat = req.query['lat'] !== undefined ? Number(req.query['lat']) : NaN;
    const lng = req.query['lng'] !== undefined ? Number(req.query['lng']) : NaN;
    const radiusKm = Number(req.query['radiusKm'] ?? 25);

    const rows = await db
      .select()
      .from(pharmacyMedicineStatuses)
      .orderBy(desc(pharmacyMedicineStatuses.updatedAt));

    const seen = new Set<string>();
    const filtered = rows
      .filter((row) => {
        const key = `${row.placeId || row.shopName.toLowerCase().trim()}::${row.medicineName
          .toLowerCase()
          .trim()}`;
        if (seen.has(key)) return false;
        seen.add(key);

        if (medicineQ) {
          const med = row.medicineName.toLowerCase();
          const gen = row.genericName.toLowerCase();
          if (
            !med.includes(medicineQ) &&
            !medicineQ.includes(med) &&
            !(gen && (gen.includes(medicineQ) || medicineQ.includes(gen)))
          ) {
            return false;
          }
        }

        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          const dist = haversineDistanceKm(lat, lng, row.latitude, row.longitude);
          if (dist > radiusKm) return false;
        }
        return true;
      })
      .map((row) => ({
        ...row,
        distanceKm:
          Number.isFinite(lat) && Number.isFinite(lng)
            ? haversineDistanceKm(lat, lng, row.latitude, row.longitude)
            : null,
      }));

    res.json({ statuses: filtered });
  } catch (error) {
    console.error('Fetch live statuses error:', error);
    res.status(500).json({ error: 'Failed to load live pharmacy statuses.' });
  }
});

app.get('/api/pharmacy/my-statuses', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const actor = await resolveActor(req);
    if (!actor) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const list =
      actor.role === 'admin'
        ? await db
            .select()
            .from(pharmacyMedicineStatuses)
            .orderBy(desc(pharmacyMedicineStatuses.updatedAt))
            .limit(80)
        : await db
            .select()
            .from(pharmacyMedicineStatuses)
            .where(eq(pharmacyMedicineStatuses.shopOwnerUid, actor.uid))
            .orderBy(desc(pharmacyMedicineStatuses.updatedAt));

    res.json({ statuses: list });
  } catch (error) {
    console.error('Fetch my shop statuses error:', error);
    res.status(500).json({ error: 'Failed to fetch shop availability records.' });
  }
});

app.post('/api/pharmacy/live-statuses', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const actor = await resolveActor(req);
    if (!actor || !['pharmacy', 'admin'].includes(actor.role)) {
      res.status(403).json({
        error: 'Pharmacy Owner or Admin role required to update medicine availability.',
      });
      return;
    }

    const {
      shopName,
      placeId,
      pharmacyId,
      shopPhone,
      shopAddress,
      townName,
      latitude,
      longitude,
      medicineName,
      genericName,
      availabilityState,
      arrivingDate,
    } = req.body as {
      shopName: string;
      placeId?: string | null;
      pharmacyId?: number | null;
      shopPhone?: string;
      shopAddress?: string;
      townName?: string;
      latitude: number;
      longitude: number;
      medicineName: string;
      genericName?: string;
      availabilityState: 'available' | 'not_available' | 'arriving';
      arrivingDate?: string | null;
    };

    if (!shopName?.trim() || !medicineName?.trim()) {
      res.status(400).json({ error: 'Shop name and medicine name are required.' });
      return;
    }
    if (!['available', 'not_available', 'arriving'].includes(availabilityState)) {
      res.status(400).json({ error: 'Invalid availability status.' });
      return;
    }
    if (availabilityState === 'arriving' && !arrivingDate?.trim()) {
      res.status(400).json({ error: 'Please choose an arrival date when marking Arriving.' });
      return;
    }

    const cleanLat = Number.isFinite(Number(latitude)) ? Number(latitude) : 15.143;
    const cleanLng = Number.isFinite(Number(longitude)) ? Number(longitude) : 76.9173;
    const cleanShop = shopName.trim();
    const cleanMed = medicineName.trim();
    const cleanArrivingDate =
      availabilityState === 'arriving' ? arrivingDate?.trim() || null : null;

    // Update existing status if this owner already logged this shop + medicine
    const existingRows = await db
      .select()
      .from(pharmacyMedicineStatuses)
      .where(eq(pharmacyMedicineStatuses.shopOwnerUid, actor.uid));

    const match = existingRows.find(
      (r) =>
        r.shopName.toLowerCase().trim() === cleanShop.toLowerCase() &&
        r.medicineName.toLowerCase().trim() === cleanMed.toLowerCase(),
    );

    let saved;
    if (match) {
      const updated = await db
        .update(pharmacyMedicineStatuses)
        .set({
          placeId: placeId !== undefined ? placeId : match.placeId,
          pharmacyId: pharmacyId !== undefined ? pharmacyId : match.pharmacyId,
          shopPhone: shopPhone?.trim() ?? match.shopPhone,
          shopAddress: shopAddress?.trim() ?? match.shopAddress,
          townName: townName?.trim() ?? match.townName,
          latitude: cleanLat,
          longitude: cleanLng,
          genericName: genericName?.trim() ?? match.genericName,
          availabilityState,
          arrivingDate: cleanArrivingDate,
          updatedAt: new Date(),
        })
        .where(eq(pharmacyMedicineStatuses.id, match.id))
        .returning();
      saved = updated[0];
    } else {
      const inserted = await db
        .insert(pharmacyMedicineStatuses)
        .values({
          shopOwnerUid: actor.uid,
          shopName: cleanShop,
          placeId: placeId || null,
          pharmacyId: pharmacyId || null,
          shopPhone: shopPhone?.trim() || '',
          shopAddress: shopAddress?.trim() || '',
          townName: townName?.trim() || '',
          latitude: cleanLat,
          longitude: cleanLng,
          medicineName: cleanMed,
          genericName: genericName?.trim() || '',
          availabilityState,
          arrivingDate: cleanArrivingDate,
        })
        .returning();
      saved = inserted[0];
    }

    await recordHashedAuditLog(db, {
      actorUid: actor.uid,
      actorName: actor.fullName,
      actorRole: actor.role,
      action: 'SHOP_AVAILABILITY_UPDATED',
      entityType: 'pharmacy_medicine_status',
      entityId: String(saved.id),
      details: `${cleanShop}: ${cleanMed} marked as ${availabilityState}${
        cleanArrivingDate ? ` (arriving ${cleanArrivingDate})` : ''
      }.`,
    });

    broadcastEvent('status:updated', { status: saved });
    res.status(201).json({ status: saved });
  } catch (error) {
    console.error('Save live shop status error:', error);
    res.status(500).json({ error: 'Failed to update medicine availability.' });
  }
});

app.delete('/api/pharmacy/live-statuses/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseReady();
    const actor = await resolveActor(req);
    if (!actor || !['pharmacy', 'admin'].includes(actor.role)) {
      res.status(403).json({ error: 'Authorized pharmacy role required.' });
      return;
    }

    const id = Number(req.params['id']);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid status ID.' });
      return;
    }

    if (actor.role === 'admin') {
      await db.delete(pharmacyMedicineStatuses).where(eq(pharmacyMedicineStatuses.id, id));
    } else {
      await db
        .delete(pharmacyMedicineStatuses)
        .where(
          and(
            eq(pharmacyMedicineStatuses.id, id),
            eq(pharmacyMedicineStatuses.shopOwnerUid, actor.uid),
          ),
        );
    }

    broadcastEvent('status:updated', { deletedId: id });
    res.json({ ok: true });
  } catch (error) {
    console.error('Delete live shop status error:', error);
    res.status(500).json({ error: 'Failed to delete status entry.' });
  }
});

app.patch('/api/alerts/read-all', async (_req, res) => {
  try {
    await ensureDatabaseReady();
    await db.update(alerts).set({ isRead: true });
    res.json({ ok: true });
  } catch (error) {
    console.error('Mark all alerts read error:', error);
    res.status(500).json({ error: 'Failed to mark alerts read.' });
  }
});

registerSupplyChainRoutes(app, {
  ensureDatabaseReady,
  resolveActor,
  broadcastEvent,
});

async function startServer() {
  const isProd = process.env['NODE_ENV'] === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*splat', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`MedTraceX server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start MedTraceX server:', err);
  process.exit(1);
});
