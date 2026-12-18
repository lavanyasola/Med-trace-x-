import {
  boolean,
  doublePrecision,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  fullName: text('full_name').notNull(),
  role: text('role').notNull().default('patient'), // 'patient' | 'manufacturer' | 'distributor' | 'pharmacy' | 'admin'
  phone: text('phone').default(''),
  city: text('city').default('Bengaluru'),
  manufacturerId: integer('manufacturer_id'),
  pharmacyId: integer('pharmacy_id'),
  distributorId: integer('distributor_id'),
  isVerified: boolean('is_verified').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const manufacturers = pgTable('manufacturers', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  licenseNumber: text('license_number').notNull().unique(),
  country: text('country').notNull().default('India'),
  city: text('city').notNull(),
  state: text('state').notNull().default(''),
  phone: text('phone').notNull().default(''),
  gmpCertified: boolean('gmp_certified').notNull().default(true),
  contactEmail: text('contact_email').notNull(),
  verificationStatus: text('verification_status').notNull().default('verified'), // 'verified' | 'pending' | 'rejected'
  isSampleData: boolean('is_sample_data').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const distributors = pgTable('distributors', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  licenseNumber: text('license_number').notNull().unique(),
  city: text('city').notNull(),
  state: text('state').notNull(),
  coldChainCapable: boolean('cold_chain_capable').notNull().default(true),
  contactPhone: text('contact_phone').notNull(),
  contactEmail: text('contact_email').notNull(),
  verificationStatus: text('verification_status').notNull().default('verified'), // 'verified' | 'pending' | 'suspended'
  isSampleData: boolean('is_sample_data').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const pharmacies = pgTable('pharmacies', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  licenseNumber: text('license_number').notNull().unique(),
  ownerName: text('owner_name').notNull(),
  phone: text('phone').notNull(),
  email: text('email').notNull(),
  address: text('address').notNull(),
  city: text('city').notNull(),
  state: text('state').notNull(),
  pincode: text('pincode').notNull(),
  latitude: doublePrecision('latitude').notNull(),
  longitude: doublePrecision('longitude').notNull(),
  verificationStatus: text('verification_status').notNull().default('pending'), // 'verified' | 'pending' | 'rejected'
  is24Hours: boolean('is_24_hours').notNull().default(false),
  coldStorageCertified: boolean('cold_storage_certified').notNull().default(true),
  isSampleData: boolean('is_sample_data').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const medicines = pgTable('medicines', {
  id: serial('id').primaryKey(),
  brandName: text('brand_name').notNull(),
  genericName: text('generic_name').notNull(),
  composition: text('composition').notNull(),
  dosageForm: text('dosage_form').notNull(),
  strength: text('strength').notNull(),
  manufacturerId: integer('manufacturer_id')
    .references(() => manufacturers.id)
    .notNull(),
  storageCategory: text('storage_category').notNull(),
  tempMinC: doublePrecision('temp_min_c').notNull(),
  tempMaxC: doublePrecision('temp_max_c').notNull(),
  requiresPrescription: boolean('requires_prescription').notNull().default(false),
  barcodePrefix: text('barcode_prefix').notNull(),
  isSampleData: boolean('is_sample_data').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const medicineBatches = pgTable('medicine_batches', {
  id: serial('id').primaryKey(),
  medicineId: integer('medicine_id')
    .references(() => medicines.id)
    .notNull(),
  manufacturerId: integer('manufacturer_id')
    .references(() => manufacturers.id)
    .notNull(),
  distributorId: integer('distributor_id')
    .references(() => distributors.id)
    .notNull(),
  batchNumber: text('batch_number').notNull().unique(),
  qrCode: text('qr_code').notNull().unique(),
  batchQuantity: integer('batch_quantity').notNull().default(500),
  manufacturingDate: text('manufacturing_date').notNull(), // YYYY-MM-DD
  expiryDate: text('expiry_date').notNull(), // YYYY-MM-DD
  purchaseDate: text('purchase_date').notNull(), // YYYY-MM-DD
  supplierName: text('supplier_name').notNull(),
  storageMinC: doublePrecision('storage_min_c').notNull(),
  storageMaxC: doublePrecision('storage_max_c').notNull(),
  currentTempC: doublePrecision('current_temp_c'),
  minRecordedTempC: doublePrecision('min_recorded_temp_c'),
  maxRecordedTempC: doublePrecision('max_recorded_temp_c'),
  tempStatus: text('temp_status').notNull().default('Data Unavailable'), // 'Normal' | 'Warning' | 'Out of Range' | 'Data Unavailable'
  humidityMinPct: doublePrecision('humidity_min_pct').notNull().default(30),
  humidityMaxPct: doublePrecision('humidity_max_pct').notNull().default(65),
  currentHumidityPct: doublePrecision('current_humidity_pct'),
  lastTempUpdatedAt: timestamp('last_temp_updated_at'),
  qualityCleared: boolean('quality_cleared').notNull().default(true),
  isRecalled: boolean('is_recalled').notNull().default(false),
  verificationStatus: text('verification_status').notNull().default('Verified'), // 'Verified' | 'Pending Review' | 'Flagged' | 'Recalled' | 'Blocked'
  isSampleData: boolean('is_sample_data').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const inventory = pgTable('inventory', {
  id: serial('id').primaryKey(),
  pharmacyId: integer('pharmacy_id')
    .references(() => pharmacies.id)
    .notNull(),
  batchId: integer('batch_id')
    .references(() => medicineBatches.id)
    .notNull(),
  stockQuantity: integer('stock_quantity').notNull().default(0),
  lowStockThreshold: integer('low_stock_threshold').notNull().default(15),
  unitPriceInr: doublePrecision('unit_price_inr').notNull(),
  isBlockedForSale: boolean('is_blocked_for_sale').notNull().default(false),
  blockReason: text('block_reason'),
  isDeleted: boolean('is_deleted').notNull().default(false),
  isSampleData: boolean('is_sample_data').notNull().default(false),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const supplyChainTransfers = pgTable('supply_chain_transfers', {
  id: serial('id').primaryKey(),
  batchId: integer('batch_id')
    .references(() => medicineBatches.id)
    .notNull(),
  stage: text('stage').notNull(), // 'Manufacturer' | 'Distributor' | 'Pharmacy' | 'Patient'
  fromEntity: text('from_entity').notNull(),
  toEntity: text('to_entity').notNull(),
  location: text('location').notNull(),
  quantity: integer('quantity').notNull().default(100),
  responsibleUser: text('responsible_user').notNull(),
  responsibleRole: text('responsible_role').notNull(),
  shipmentDate: text('shipment_date').notNull(),
  receivedDate: text('received_date'),
  storageCondition: text('storage_condition').notNull(),
  tempAtTransferC: doublePrecision('temp_at_transfer_c'),
  verificationStatus: text('verification_status').notNull().default('Verified'),
  notes: text('notes').default(''),
  isSampleData: boolean('is_sample_data').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const shipments = pgTable('shipments', {
  id: serial('id').primaryKey(),
  shipmentCode: text('shipment_code').notNull().unique(),
  batchId: integer('batch_id')
    .references(() => medicineBatches.id)
    .notNull(),
  fromRole: text('from_role').notNull(), // 'manufacturer' | 'distributor'
  fromEntity: text('from_entity').notNull(),
  fromOrgId: integer('from_org_id').notNull(),
  toRole: text('to_role').notNull(), // 'distributor' | 'pharmacy'
  toEntity: text('to_entity').notNull(),
  toOrgId: integer('to_org_id').notNull(),
  quantity: integer('quantity').notNull().default(50),
  status: text('status').notNull().default('Created'), // 'Created' | 'In Transit' | 'Dispatched' | 'Delivered'
  currentLocation: text('current_location').notNull(),
  recordedTempC: doublePrecision('recorded_temp_c'),
  recordedHumidityPct: doublePrecision('recorded_humidity_pct'),
  qrCode: text('qr_code').notNull(),
  dispatchDate: text('dispatch_date').notNull(),
  expectedArrivalDate: text('expected_arrival_date'),
  deliveredAt: timestamp('delivered_at'),
  createdByUid: text('created_by_uid').notNull(),
  notes: text('notes').default(''),
  isSampleData: boolean('is_sample_data').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const qrScans = pgTable('qr_scans', {
  id: serial('id').primaryKey(),
  scannedCode: text('scanned_code').notNull(),
  batchId: integer('batch_id').references(() => medicineBatches.id),
  verdict: text('verdict').notNull(), // 'VERIFIED' | 'UNVERIFIED' | 'SUSPICIOUS'
  reason: text('reason').notNull(),
  scannerUid: text('scanner_uid').default('guest'),
  scannerName: text('scanner_name').default('Patient / Visitor'),
  scannerRole: text('scanner_role').default('patient'),
  scanLocation: text('scan_location').default('India'),
  city: text('city').default('Bengaluru'),
  deviceInfo: text('device_info').default('Web Scanner'),
  isAnomaly: boolean('is_anomaly').notNull().default(false),
  isResolved: boolean('is_resolved').notNull().default(false),
  resolvedNotes: text('resolved_notes'),
  scannedAt: timestamp('scanned_at').defaultNow().notNull(),
});

export const temperatureLogs = pgTable('temperature_logs', {
  id: serial('id').primaryKey(),
  batchId: integer('batch_id')
    .references(() => medicineBatches.id)
    .notNull(),
  pharmacyId: integer('pharmacy_id').references(() => pharmacies.id),
  recordedTempC: doublePrecision('recorded_temp_c').notNull(),
  humidityPct: doublePrecision('humidity_pct'),
  sensorId: text('sensor_id').notNull(),
  sourceType: text('source_type').notNull().default('Simulated Telemetry'), // 'IoT Sensor' | 'Simulated Telemetry' | 'Manual Audit'
  status: text('status').notNull(), // 'Normal' | 'Warning' | 'Out of Range'
  recordedBy: text('recorded_by').notNull(),
  isSampleData: boolean('is_sample_data').notNull().default(false),
  recordedAt: timestamp('recorded_at').defaultNow().notNull(),
});

export const searchHistory = pgTable('search_history', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id),
  query: text('query').notNull(),
  locationFilter: text('location_filter').default('All'),
  availabilityFilter: text('availability_filter').default('All'),
  resultCount: integer('result_count').notNull().default(0),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const medicineReservations = pgTable('medicine_reservations', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id),
  pharmacyId: integer('pharmacy_id')
    .references(() => pharmacies.id)
    .notNull(),
  inventoryId: integer('inventory_id')
    .references(() => inventory.id)
    .notNull(),
  batchId: integer('batch_id')
    .references(() => medicineBatches.id)
    .notNull(),
  patientName: text('patient_name').notNull(),
  patientPhone: text('patient_phone').notNull(),
  quantity: integer('quantity').notNull().default(1),
  status: text('status').notNull().default('Pending'), // 'Pending' | 'Confirmed' | 'Ready for Pickup' | 'Completed' | 'Cancelled'
  reservationCode: text('reservation_code').notNull().unique(),
  notes: text('notes').default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const medicineOrders = pgTable('medicine_orders', {
  id: serial('id').primaryKey(),
  orderCode: text('order_code').notNull().unique(),
  userId: integer('user_id')
    .references(() => users.id)
    .notNull(),
  pharmacyId: integer('pharmacy_id')
    .references(() => pharmacies.id)
    .notNull(),
  patientName: text('patient_name').notNull(),
  patientPhone: text('patient_phone').notNull(),
  deliveryAddress: text('delivery_address').notNull(),
  totalAmountInr: doublePrecision('total_amount_inr').notNull().default(0),
  status: text('status').notNull().default('Placed'), // 'Placed' | 'Confirmed' | 'Ready for Pickup' | 'Out for Delivery' | 'Completed' | 'Cancelled'
  notes: text('notes').default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const medicineOrderItems = pgTable('medicine_order_items', {
  id: serial('id').primaryKey(),
  orderId: integer('order_id')
    .references(() => medicineOrders.id)
    .notNull(),
  inventoryId: integer('inventory_id')
    .references(() => inventory.id)
    .notNull(),
  batchId: integer('batch_id')
    .references(() => medicineBatches.id)
    .notNull(),
  medicineName: text('medicine_name').notNull(),
  batchNumber: text('batch_number').notNull(),
  quantity: integer('quantity').notNull().default(1),
  unitPriceInr: doublePrecision('unit_price_inr').notNull().default(0),
});

export const savedMedicines = pgTable('saved_medicines', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id)
    .notNull(),
  medicineId: integer('medicine_id').references(() => medicines.id),
  medicineName: text('medicine_name').notNull(),
  genericName: text('generic_name').default(''),
  reminderLabel: text('reminder_label').default('Refill / Pickup Reminder'),
  reminderTime: text('reminder_time').default('09:00'),
  reminderFrequency: text('reminder_frequency').default('Refill Reminder'), // 'Daily' | 'Weekly' | 'Refill Reminder' | 'None'
  nextRefillDate: text('next_refill_date'),
  notes: text('notes').default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const suspiciousReports = pgTable('suspicious_reports', {
  id: serial('id').primaryKey(),
  reportCode: text('report_code').notNull().unique(),
  userId: integer('user_id').references(() => users.id),
  reporterName: text('reporter_name').notNull(),
  reporterPhone: text('reporter_phone').default(''),
  batchId: integer('batch_id').references(() => medicineBatches.id),
  batchNumber: text('batch_number').default(''),
  qrCode: text('qr_code').default(''),
  medicineName: text('medicine_name').notNull(),
  pharmacyName: text('pharmacy_name').default(''),
  location: text('location').default(''),
  reason: text('reason').notNull(),
  details: text('details').notNull(),
  status: text('status').notNull().default('Open'), // 'Open' | 'Investigating' | 'Confirmed Counterfeit' | 'Cleared'
  adminNotes: text('admin_notes').default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const alerts = pgTable('alerts', {
  id: serial('id').primaryKey(),
  targetRole: text('target_role').notNull().default('all'), // 'patient' | 'manufacturer' | 'distributor' | 'pharmacy' | 'admin' | 'all'
  pharmacyId: integer('pharmacy_id').references(() => pharmacies.id),
  batchId: integer('batch_id').references(() => medicineBatches.id),
  alertType: text('alert_type').notNull(), // 'recall' | 'expiry_soon' | 'expiry_90' | 'expiry_60' | 'expiry_30' | 'expiry_7' | 'expired' | 'suspicious_qr' | 'duplicate_qr' | 'temperature_violation' | 'humidity_violation' | 'low_stock' | 'back_in_stock' | 'shipment_arriving' | 'reservation_update' | 'availability'
  severity: text('severity').notNull().default('warning'), // 'info' | 'warning' | 'critical'
  title: text('title').notNull(),
  message: text('message').notNull(),
  isRead: boolean('is_read').notNull().default(false),
  isResolved: boolean('is_resolved').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const auditLogs = pgTable('audit_logs', {
  id: serial('id').primaryKey(),
  actorUid: text('actor_uid').notNull(),
  actorName: text('actor_name').notNull(),
  actorRole: text('actor_role').notNull(),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id').notNull(),
  details: text('details').notNull(),
  previousHash: text('previous_hash').notNull().default('GENESIS'),
  recordHash: text('record_hash').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const recallRecords = pgTable('recall_records', {
  id: serial('id').primaryKey(),
  batchId: integer('batch_id')
    .references(() => medicineBatches.id)
    .notNull(),
  medicineId: integer('medicine_id')
    .references(() => medicines.id)
    .notNull(),
  recallReason: text('recall_reason').notNull(),
  issuedBy: text('issued_by').notNull(),
  severity: text('severity').notNull().default('Class I'),
  status: text('status').notNull().default('Active'),
  isSampleData: boolean('is_sample_data').notNull().default(false),
  issuedAt: timestamp('issued_at').defaultNow().notNull(),
});

export const pharmacyMedicineStatuses = pgTable('pharmacy_medicine_statuses', {
  id: serial('id').primaryKey(),
  shopOwnerUid: text('shop_owner_uid').notNull(),
  shopName: text('shop_name').notNull(),
  placeId: text('place_id'),
  pharmacyId: integer('pharmacy_id').references(() => pharmacies.id),
  shopPhone: text('shop_phone').notNull().default(''),
  shopAddress: text('shop_address').notNull().default(''),
  townName: text('town_name').notNull().default(''),
  latitude: doublePrecision('latitude').notNull(),
  longitude: doublePrecision('longitude').notNull(),
  medicineName: text('medicine_name').notNull(),
  genericName: text('generic_name').notNull().default(''),
  availabilityState: text('availability_state').notNull(), // 'available' | 'not_available' | 'arriving'
  arrivingDate: text('arriving_date'), // YYYY-MM-DD when availabilityState === 'arriving'
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});
