import type { ExpiryStatusInfo, HumidityStatus, TempStatus, UserRole } from '../lib/domain.ts';

export interface AppUser {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  role: UserRole;
  phone: string | null;
  city: string | null;
  manufacturerId: number | null;
  pharmacyId: number | null;
  distributorId: number | null;
  isVerified: boolean;
}

export interface Pharmacy {
  id: number;
  name: string;
  licenseNumber: string;
  ownerName: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  latitude: number;
  longitude: number;
  verificationStatus: 'verified' | 'pending' | 'rejected';
  is24Hours: boolean;
  coldStorageCertified: boolean;
  isSampleData: boolean;
}

export interface Medicine {
  id: number;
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
  barcodePrefix: string;
  isSampleData: boolean;
}

export interface Manufacturer {
  id: number;
  name: string;
  licenseNumber: string;
  country: string;
  city: string;
  state?: string;
  phone?: string;
  gmpCertified: boolean;
  contactEmail: string;
  verificationStatus?: 'verified' | 'pending' | 'rejected';
  isSampleData?: boolean;
}

export interface Distributor {
  id: number;
  name: string;
  licenseNumber: string;
  city: string;
  state: string;
  coldChainCapable: boolean;
  contactPhone: string;
  contactEmail: string;
  verificationStatus: string;
  isSampleData?: boolean;
}

export interface DiscoveryResult {
  inventoryId: number;
  stockQuantity: number;
  lowStockThreshold: number;
  unitPriceInr: number;
  isBlockedForSale: boolean;
  blockReason: string | null;
  inventorySample: boolean;
  updatedAt: string;
  batchId: number;
  batchNumber: string;
  qrCode: string;
  batchQuantity?: number;
  manufacturingDate: string;
  expiryDate: string;
  purchaseDate: string;
  supplierName: string;
  storageMinC: number;
  storageMaxC: number;
  currentTempC: number | null;
  minRecordedTempC: number | null;
  maxRecordedTempC: number | null;
  tempStatus: TempStatus;
  humidityMinPct?: number;
  humidityMaxPct?: number;
  currentHumidityPct?: number | null;
  humidityStatus?: HumidityStatus;
  lastTempUpdatedAt: string | null;
  qualityCleared: boolean;
  isRecalled: boolean;
  verificationStatus: string;
  batchSample: boolean;
  medicineId: number;
  brandName: string;
  genericName: string;
  composition: string;
  dosageForm: string;
  strength: string;
  storageCategory: string;
  requiresPrescription: boolean;
  manufacturerId: number;
  manufacturerName: string;
  manufacturerLicense: string;
  manufacturerCity: string;
  distributorId: number;
  distributorName: string;
  pharmacyId: number;
  pharmacyName: string;
  pharmacyLicense: string;
  pharmacyPhone: string;
  pharmacyEmail: string;
  pharmacyAddress: string;
  pharmacyCity: string;
  pharmacyState: string;
  pharmacyPincode: string;
  pharmacyLat: number;
  pharmacyLng: number;
  pharmacyVerificationStatus: string;
  pharmacyIs24Hours: boolean;
  pharmacyColdStorageCertified: boolean;
  pharmacySample?: boolean;
  distanceKm: number;
  expiryInfo: ExpiryStatusInfo;
  availabilityStatus: 'In Stock' | 'Low Stock' | 'Out of Stock' | 'Blocked';
  safetyBlocked: boolean;
  warnings: string[];
}

export type VoiceLang = 'en-IN' | 'te-IN' | 'kn-IN' | 'hi-IN';

export interface LocationMatch {
  townName: string;
  state: string;
  postcode: string | null;
  displayName: string;
  lat: number;
  lng: number;
  source: 'gps' | 'google' | 'nominatim';
}

export interface LiveShopStatus {
  id: number;
  shopOwnerUid: string;
  shopName: string;
  placeId: string | null;
  pharmacyId: number | null;
  shopPhone: string;
  shopAddress: string;
  townName: string;
  latitude: number;
  longitude: number;
  medicineName: string;
  genericName: string;
  availabilityState: 'available' | 'not_available' | 'arriving';
  arrivingDate: string | null;
  updatedAt: string;
}

export interface RealNearbyPharmacy {
  osmId: string;
  placeId?: string;
  name: string;
  address: string;
  phone: string | null;
  openingHours: string | null;
  lat: number;
  lng: number;
  distanceKm: number;
  category: string;
  googleMapsUri?: string | null;
  businessStatus?: string | null;
  stockStatus: 'Call to confirm' | 'Available' | 'Not available' | 'Arriving';
  liveStatus?: LiveShopStatus | null;
  source: 'google_places' | 'shop_status' | 'osm';
}

export interface AlertItem {
  id: number;
  targetRole: string;
  pharmacyId: number | null;
  batchId: number | null;
  alertType: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  isRead: boolean;
  isResolved: boolean;
  createdAt: string;
}

export interface AuditLogItem {
  id: number;
  actorUid: string;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  details: string;
  previousHash: string;
  recordHash: string;
  createdAt: string;
}

export interface ShipmentRecord {
  id: number;
  shipmentCode: string;
  batchId: number;
  fromRole: string;
  fromEntity: string;
  fromOrgId: number;
  toRole: string;
  toEntity: string;
  toOrgId: number;
  quantity: number;
  status: 'Created' | 'In Transit' | 'Dispatched' | 'Delivered';
  currentLocation: string;
  recordedTempC: number | null;
  recordedHumidityPct: number | null;
  qrCode: string;
  dispatchDate: string;
  expectedArrivalDate: string | null;
  deliveredAt: string | null;
  notes: string | null;
  isSampleData: boolean;
  createdAt: string;
  updatedAt: string;
  batchNumber?: string;
  brandName?: string;
  genericName?: string;
  expiryDate?: string;
}

export interface QrVerificationResponse {
  verdict: 'VERIFIED' | 'UNVERIFIED' | 'SUSPICIOUS';
  reason: string;
  warnings: string[];
  scanCount24h: number;
  distinctCities24h: number;
  match?: {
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
      tempStatus: TempStatus;
      humidityMinPct: number;
      humidityMaxPct: number;
      currentHumidityPct: number | null;
      qualityCleared: boolean;
      isRecalled: boolean;
      verificationStatus: string;
    };
    medicine: Medicine;
    manufacturer: Manufacturer;
    distributor: Distributor;
  } | null;
  expiryInfo?: ExpiryStatusInfo | null;
  transfers: Array<{
    id: number;
    stage: string;
    fromEntity: string;
    toEntity: string;
    location: string;
    quantity: number;
    responsibleUser: string;
    shipmentDate: string;
    receivedDate: string | null;
    tempAtTransferC: number | null;
    verificationStatus: string;
  }>;
  scanRecord?: {
    id: number;
    scannedAt: string;
    verdict: string;
    isAnomaly: boolean;
  };
}

export interface CartItem {
  inventoryId: number;
  batchId: number;
  pharmacyId: number;
  pharmacyName: string;
  brandName: string;
  genericName: string;
  batchNumber: string;
  expiryDate: string;
  unitPriceInr: number;
  maxStock: number;
  quantity: number;
}

export interface OrderRecord {
  id: number;
  orderCode: string;
  pharmacyId: number;
  pharmacyName: string;
  pharmacyAddress: string;
  pharmacyPhone: string;
  patientName: string;
  patientPhone: string;
  deliveryAddress: string;
  totalAmountInr: number;
  status: string;
  notes: string | null;
  createdAt: string;
  items: Array<{
    id: number;
    medicineName: string;
    batchNumber: string;
    quantity: number;
    unitPriceInr: number;
  }>;
}

export interface SavedMedicineItem {
  id: number;
  medicineId: number | null;
  medicineName: string;
  genericName: string | null;
  reminderLabel: string | null;
  reminderTime: string | null;
  reminderFrequency: string | null;
  nextRefillDate: string | null;
  notes: string | null;
  createdAt: string;
}

export interface SuspiciousReportItem {
  id: number;
  reportCode: string;
  reporterName: string;
  reporterPhone: string | null;
  batchId: number | null;
  batchNumber: string | null;
  qrCode: string | null;
  medicineName: string;
  pharmacyName: string | null;
  location: string | null;
  reason: string;
  details: string;
  status: string;
  adminNotes: string | null;
  createdAt: string;
}
