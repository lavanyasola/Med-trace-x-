import type { Express, RequestHandler } from 'express';
import { and, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  alerts,
  distributors,
  inventory,
  manufacturers,
  medicineBatches,
  medicineOrderItems,
  medicineOrders,
  medicines,
  pharmacies,
  qrScans,
  recallRecords,
  savedMedicines,
  shipments,
  supplyChainTransfers,
  suspiciousReports,
  temperatureLogs,
  users,
} from '../db/schema.ts';
import { optionalAuth, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import {
  computeExpiryInfo,
  evaluateHumidityStatus,
  evaluateTempStatus,
} from '../lib/domain.ts';
import { recordHashedAuditLog, verifyAuditChain } from '../lib/audit.ts';

type UserRow = typeof users.$inferSelect;

interface RouteDeps {
  ensureDatabaseReady: () => Promise<void>;
  resolveActor: (req: AuthRequest) => Promise<UserRow | null>;
  broadcastEvent: (type: string, payload: Record<string, unknown>) => void;
}

export function registerSupplyChainRoutes(app: Express, deps: RouteDeps) {
  const { ensureDatabaseReady, resolveActor, broadcastEvent } = deps;

  // ---------- MANUFACTURER DASHBOARD & ACTIONS ----------
  app.get('/api/manufacturer/dashboard', async (req, res) => {
    try {
      await ensureDatabaseReady();
      const manufacturerIdParam = req.query['manufacturerId']
        ? Number(req.query['manufacturerId'])
        : null;

      const allManufacturers = await db
        .select()
        .from(manufacturers)
        .orderBy(manufacturers.id);
      const activeManufacturer =
        (manufacturerIdParam
          ? allManufacturers.find((m) => m.id === manufacturerIdParam)
          : allManufacturers[0]) ?? allManufacturers[0];

      if (!activeManufacturer) {
        res.json({
          manufacturer: null,
          allManufacturers: [],
          medicines: [],
          batches: [],
          shipments: [],
          distributors: [],
        });
        return;
      }

      const [mfgMedicines, mfgBatches, mfgShipments, allDistributors] = await Promise.all([
        db
          .select()
          .from(medicines)
          .where(eq(medicines.manufacturerId, activeManufacturer.id))
          .orderBy(desc(medicines.createdAt)),
        db
          .select({
            batch: medicineBatches,
            medicine: medicines,
            distributor: distributors,
          })
          .from(medicineBatches)
          .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
          .innerJoin(distributors, eq(medicineBatches.distributorId, distributors.id))
          .where(eq(medicineBatches.manufacturerId, activeManufacturer.id))
          .orderBy(desc(medicineBatches.createdAt)),
        db
          .select({
            shipment: shipments,
            batchNumber: medicineBatches.batchNumber,
            brandName: medicines.brandName,
          })
          .from(shipments)
          .innerJoin(medicineBatches, eq(shipments.batchId, medicineBatches.id))
          .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
          .where(
            and(
              eq(shipments.fromRole, 'manufacturer'),
              eq(shipments.fromOrgId, activeManufacturer.id),
            ),
          )
          .orderBy(desc(shipments.createdAt)),
        db.select().from(distributors).orderBy(distributors.name),
      ]);

      res.json({
        manufacturer: activeManufacturer,
        allManufacturers,
        medicines: mfgMedicines,
        batches: mfgBatches.map((b) => ({
          ...b,
          expiryInfo: computeExpiryInfo(b.batch.expiryDate),
        })),
        shipments: mfgShipments,
        distributors: allDistributors,
      });
    } catch (error) {
      console.error('Manufacturer dashboard error:', error);
      res.status(500).json({ error: 'Failed to load manufacturer dashboard.' });
    }
  });

  app.post('/api/manufacturer/register', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const { name, licenseNumber, city, state, phone, contactEmail, gmpCertified } = req.body as {
        name: string;
        licenseNumber: string;
        city: string;
        state?: string;
        phone?: string;
        contactEmail: string;
        gmpCertified?: boolean;
      };

      if (!name?.trim() || !licenseNumber?.trim() || !city?.trim() || !contactEmail?.trim()) {
        res.status(400).json({
          error: 'Company name, license number, city, and contact email are required.',
        });
        return;
      }

      const dup = await db
        .select()
        .from(manufacturers)
        .where(eq(manufacturers.licenseNumber, licenseNumber.trim().toUpperCase()))
        .limit(1);
      if (dup.length > 0) {
        res.status(409).json({ error: 'A manufacturer with this license number already exists.' });
        return;
      }

      const created = await db.transaction(async (tx) => {
        const inserted = await tx
          .insert(manufacturers)
          .values({
            name: name.trim(),
            licenseNumber: licenseNumber.trim().toUpperCase(),
            country: 'India',
            city: city.trim(),
            state: state?.trim() ?? '',
            phone: phone?.trim() ?? '',
            gmpCertified: gmpCertified !== false,
            contactEmail: contactEmail.trim(),
            verificationStatus: 'pending',
            isSampleData: false,
          })
          .returning();

        await tx
          .update(users)
          .set({ role: 'manufacturer', manufacturerId: inserted[0].id })
          .where(eq(users.id, actor.id));

        await tx.insert(alerts).values({
          targetRole: 'admin',
          alertType: 'availability',
          severity: 'info',
          title: `New Manufacturer Registration: ${inserted[0].name}`,
          message: `License ${inserted[0].licenseNumber} in ${inserted[0].city} awaiting Super Admin verification.`,
        });

        await recordHashedAuditLog(tx, {
          actorUid: actor.uid,
          actorName: actor.fullName,
          actorRole: 'manufacturer',
          action: 'MANUFACTURER_REGISTERED',
          entityType: 'manufacturer',
          entityId: String(inserted[0].id),
          details: `Registered manufacturer ${inserted[0].name} (${inserted[0].licenseNumber}) pending verification.`,
        });

        return inserted[0];
      });

      broadcastEvent('organization:registered', { type: 'manufacturer', org: created });
      res.status(201).json({ manufacturer: created });
    } catch (error) {
      console.error('Manufacturer register error:', error);
      res.status(500).json({ error: 'Failed to register manufacturer.' });
    }
  });

  app.post('/api/manufacturer/batches', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor || !['manufacturer', 'admin'].includes(actor.role)) {
        res.status(403).json({ error: 'Manufacturer or Admin role required.' });
        return;
      }

      const {
        manufacturerId,
        distributorId,
        medicineId,
        newMedicine,
        batchNumber,
        batchQuantity,
        manufacturingDate,
        expiryDate,
        storageMinC,
        storageMaxC,
        humidityMinPct,
        humidityMaxPct,
        initialTempC,
        initialHumidityPct,
      } = req.body as {
        manufacturerId: number;
        distributorId: number;
        medicineId?: number;
        newMedicine?: {
          brandName: string;
          genericName: string;
          composition: string;
          dosageForm: string;
          strength: string;
          storageCategory: string;
          tempMinC: number;
          tempMaxC: number;
          requiresPrescription?: boolean;
        };
        batchNumber?: string;
        batchQuantity: number;
        manufacturingDate: string;
        expiryDate: string;
        storageMinC?: number;
        storageMaxC?: number;
        humidityMinPct?: number;
        humidityMaxPct?: number;
        initialTempC?: number | null;
        initialHumidityPct?: number | null;
      };

      if (!manufacturerId || !distributorId || !manufacturingDate || !expiryDate) {
        res.status(400).json({
          error: 'Manufacturer, distributor, manufacturing date, and expiry date are required.',
        });
        return;
      }

      const [mfgRow] = await db
        .select()
        .from(manufacturers)
        .where(eq(manufacturers.id, Number(manufacturerId)))
        .limit(1);
      const [distRow] = await db
        .select()
        .from(distributors)
        .where(eq(distributors.id, Number(distributorId)))
        .limit(1);

      if (!mfgRow || !distRow) {
        res.status(400).json({ error: 'Invalid manufacturer or distributor reference.' });
        return;
      }

      let targetMedId = medicineId ? Number(medicineId) : undefined;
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
            manufacturerId: mfgRow.id,
            storageCategory: newMedicine.storageCategory || 'Controlled Room 15–25°C',
            tempMinC: Number(newMedicine.tempMinC ?? storageMinC ?? 15),
            tempMaxC: Number(newMedicine.tempMaxC ?? storageMaxC ?? 25),
            requiresPrescription: Boolean(newMedicine.requiresPrescription),
            barcodePrefix: `890${Math.floor(1000 + Math.random() * 9000)}`,
            isSampleData: false,
          })
          .returning();
        targetMed = insertedMed[0];
        targetMedId = targetMed.id;
      }

      if (!targetMed || !targetMedId) {
        res.status(400).json({ error: 'Select a medicine or enter new medicine details.' });
        return;
      }

      const cleanBatchNum =
        batchNumber?.trim().toUpperCase() ||
        `MTX-${mfgRow.name.slice(0, 3).toUpperCase().replace(/[^A-Z]/g, 'X')}-${Date.now()
          .toString()
          .slice(-6)}`;
      const qrCode = `MTX-QR-${cleanBatchNum}`;

      const dup = await db
        .select()
        .from(medicineBatches)
        .where(eq(medicineBatches.batchNumber, cleanBatchNum))
        .limit(1);
      if (dup.length > 0) {
        res.status(409).json({ error: `Batch ID ${cleanBatchNum} already exists.` });
        return;
      }

      const minC = Number(storageMinC ?? targetMed.tempMinC);
      const maxC = Number(storageMaxC ?? targetMed.tempMaxC);
      const hMin = Number(humidityMinPct ?? 30);
      const hMax = Number(humidityMaxPct ?? 65);
      const qty = Math.max(1, Number(batchQuantity || 500));
      const parsedTemp =
        initialTempC !== null && initialTempC !== undefined && String(initialTempC) !== ''
          ? Number(initialTempC)
          : Number(((minC + maxC) / 2).toFixed(1));
      const parsedHumidity =
        initialHumidityPct !== null &&
        initialHumidityPct !== undefined &&
        String(initialHumidityPct) !== ''
          ? Number(initialHumidityPct)
          : 46.0;

      const tempStatus = evaluateTempStatus(parsedTemp, minC, maxC);
      const expiryInfo = computeExpiryInfo(expiryDate);
      const tempViolation = tempStatus === 'Out of Range';

      const created = await db.transaction(async (tx) => {
        const [batch] = await tx
          .insert(medicineBatches)
          .values({
            medicineId: targetMedId!,
            manufacturerId: mfgRow.id,
            distributorId: distRow.id,
            batchNumber: cleanBatchNum,
            qrCode,
            batchQuantity: qty,
            manufacturingDate,
            expiryDate,
            purchaseDate: manufacturingDate,
            supplierName: mfgRow.name,
            storageMinC: minC,
            storageMaxC: maxC,
            currentTempC: parsedTemp,
            minRecordedTempC: parsedTemp,
            maxRecordedTempC: parsedTemp,
            tempStatus,
            humidityMinPct: hMin,
            humidityMaxPct: hMax,
            currentHumidityPct: parsedHumidity,
            lastTempUpdatedAt: new Date(),
            qualityCleared: !tempViolation && !expiryInfo.isExpired,
            isRecalled: false,
            verificationStatus: tempViolation ? 'Flagged' : 'Verified',
            isSampleData: false,
          })
          .returning();

        await tx.insert(temperatureLogs).values({
          batchId: batch.id,
          recordedTempC: parsedTemp,
          humidityPct: parsedHumidity,
          sensorId: `MFG-QA-${mfgRow.city.slice(0, 3).toUpperCase()}01`,
          sourceType: 'Simulated Telemetry',
          status: tempStatus === 'Data Unavailable' ? 'Normal' : tempStatus,
          recordedBy: actor.fullName,
          isSampleData: false,
        });

        await tx.insert(supplyChainTransfers).values({
          batchId: batch.id,
          stage: 'Manufacturer',
          fromEntity: mfgRow.name,
          toEntity: distRow.name,
          location: `${mfgRow.city}, ${mfgRow.state || mfgRow.country}`,
          quantity: qty,
          responsibleUser: actor.fullName,
          responsibleRole: 'Manufacturer QA',
          shipmentDate: manufacturingDate,
          receivedDate: null,
          storageCondition: targetMed!.storageCategory,
          tempAtTransferC: parsedTemp,
          verificationStatus: tempViolation ? 'Flagged' : 'Verified',
          notes: `Manufactured ${qty} units with QR code ${qrCode}.`,
          isSampleData: false,
        });

        await recordHashedAuditLog(tx, {
          actorUid: actor.uid,
          actorName: actor.fullName,
          actorRole: actor.role,
          action: 'MANUFACTURER_BATCH_REGISTERED',
          entityType: 'medicine_batch',
          entityId: cleanBatchNum,
          details: `${mfgRow.name} registered batch ${cleanBatchNum} (${qty} units of ${targetMed!.brandName}, QR: ${qrCode}).`,
        });

        return batch;
      });

      broadcastEvent('batch:created', { batch: created });
      res.status(201).json({ batch: created, medicine: targetMed });
    } catch (error) {
      console.error('Manufacturer batch creation error:', error);
      res.status(500).json({ error: 'Failed to register medicine batch.' });
    }
  });

  app.post('/api/manufacturer/shipments', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor || !['manufacturer', 'admin'].includes(actor.role)) {
        res.status(403).json({ error: 'Manufacturer or Admin role required.' });
        return;
      }

      const {
        manufacturerId,
        distributorId,
        batchId,
        quantity,
        dispatchDate,
        expectedArrivalDate,
        currentLocation,
        recordedTempC,
        recordedHumidityPct,
        notes,
      } = req.body as {
        manufacturerId: number;
        distributorId: number;
        batchId: number;
        quantity: number;
        dispatchDate?: string;
        expectedArrivalDate?: string;
        currentLocation?: string;
        recordedTempC?: number | null;
        recordedHumidityPct?: number | null;
        notes?: string;
      };

      const [mfgRow] = await db
        .select()
        .from(manufacturers)
        .where(eq(manufacturers.id, Number(manufacturerId)))
        .limit(1);
      const [distRow] = await db
        .select()
        .from(distributors)
        .where(eq(distributors.id, Number(distributorId)))
        .limit(1);
      const [batchRow] = await db
        .select({ batch: medicineBatches, medicine: medicines })
        .from(medicineBatches)
        .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
        .where(eq(medicineBatches.id, Number(batchId)))
        .limit(1);

      if (!mfgRow || !distRow || !batchRow) {
        res.status(400).json({ error: 'Valid manufacturer, distributor, and batch required.' });
        return;
      }

      const qty = Math.max(1, Number(quantity || batchRow.batch.batchQuantity));
      const shipmentCode = `SHP-MFG-${Math.random().toString(36).substring(2, 7).toUpperCase()}`;
      const today = new Date().toISOString().slice(0, 10);

      const created = await db.transaction(async (tx) => {
        const [shp] = await tx
          .insert(shipments)
          .values({
            shipmentCode,
            batchId: batchRow.batch.id,
            fromRole: 'manufacturer',
            fromEntity: mfgRow.name,
            fromOrgId: mfgRow.id,
            toRole: 'distributor',
            toEntity: distRow.name,
            toOrgId: distRow.id,
            quantity: qty,
            status: 'In Transit',
            currentLocation:
              currentLocation?.trim() || `${mfgRow.city} Plant → ${distRow.city} Hub`,
            recordedTempC:
              recordedTempC !== undefined && recordedTempC !== null
                ? Number(recordedTempC)
                : batchRow.batch.currentTempC,
            recordedHumidityPct:
              recordedHumidityPct !== undefined && recordedHumidityPct !== null
                ? Number(recordedHumidityPct)
                : batchRow.batch.currentHumidityPct,
            qrCode: batchRow.batch.qrCode,
            dispatchDate: dispatchDate || today,
            expectedArrivalDate: expectedArrivalDate || null,
            createdByUid: actor.uid,
            notes: notes?.trim() || '',
            isSampleData: false,
          })
          .returning();

        await tx.insert(alerts).values({
          targetRole: 'distributor',
          batchId: batchRow.batch.id,
          alertType: 'shipment_arriving',
          severity: 'info',
          title: `Shipment Arriving: ${batchRow.medicine.brandName} (${shipmentCode})`,
          message: `${mfgRow.name} dispatched ${qty} units of batch ${batchRow.batch.batchNumber} to ${distRow.name}.`,
        });

        await recordHashedAuditLog(tx, {
          actorUid: actor.uid,
          actorName: actor.fullName,
          actorRole: actor.role,
          action: 'MANUFACTURER_SHIPMENT_DISPATCHED',
          entityType: 'shipment',
          entityId: shipmentCode,
          details: `Dispatched ${qty} units of ${batchRow.batch.batchNumber} from ${mfgRow.name} to ${distRow.name}.`,
        });

        return shp;
      });

      broadcastEvent('shipment:updated', { shipment: created });
      broadcastEvent('alert:created', { targetRole: 'distributor' });
      res.status(201).json({ shipment: created });
    } catch (error) {
      console.error('Create manufacturer shipment error:', error);
      res.status(500).json({ error: 'Failed to create shipment.' });
    }
  });

  // ---------- DISTRIBUTOR SHIPMENTS & RECEIVING ----------
  app.post('/api/distributor/register', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const { name, licenseNumber, city, state, contactPhone, contactEmail, coldChainCapable } =
        req.body as {
          name: string;
          licenseNumber: string;
          city: string;
          state: string;
          contactPhone: string;
          contactEmail: string;
          coldChainCapable?: boolean;
        };

      if (!name?.trim() || !licenseNumber?.trim() || !city?.trim() || !state?.trim()) {
        res.status(400).json({ error: 'Name, license number, city, and state are required.' });
        return;
      }

      const created = await db.transaction(async (tx) => {
        const [dist] = await tx
          .insert(distributors)
          .values({
            name: name.trim(),
            licenseNumber: licenseNumber.trim().toUpperCase(),
            city: city.trim(),
            state: state.trim(),
            coldChainCapable: coldChainCapable !== false,
            contactPhone: contactPhone?.trim() || '',
            contactEmail: contactEmail?.trim() || actor.email,
            verificationStatus: 'pending',
            isSampleData: false,
          })
          .returning();

        await tx
          .update(users)
          .set({ role: 'distributor', distributorId: dist.id })
          .where(eq(users.id, actor.id));

        await tx.insert(alerts).values({
          targetRole: 'admin',
          alertType: 'availability',
          severity: 'info',
          title: `New Distributor Registration: ${dist.name}`,
          message: `License ${dist.licenseNumber} in ${dist.city} awaiting Super Admin approval.`,
        });

        await recordHashedAuditLog(tx, {
          actorUid: actor.uid,
          actorName: actor.fullName,
          actorRole: 'distributor',
          action: 'DISTRIBUTOR_REGISTERED',
          entityType: 'distributor',
          entityId: String(dist.id),
          details: `Registered distributor ${dist.name} (${dist.licenseNumber}).`,
        });

        return dist;
      });

      broadcastEvent('organization:registered', { type: 'distributor', org: created });
      res.status(201).json({ distributor: created });
    } catch (error) {
      console.error('Register distributor error:', error);
      res.status(500).json({ error: 'Failed to register distributor.' });
    }
  });

  app.get('/api/distributor/shipments', async (req, res) => {
    try {
      await ensureDatabaseReady();
      const distributorId = req.query['distributorId'] ? Number(req.query['distributorId']) : null;
      const rows = await db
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
          distributorId
            ? or(
                and(eq(shipments.toRole, 'distributor'), eq(shipments.toOrgId, distributorId)),
                and(eq(shipments.fromRole, 'distributor'), eq(shipments.fromOrgId, distributorId)),
              )
            : sql`true`,
        )
        .orderBy(desc(shipments.createdAt));

      res.json({ shipments: rows });
    } catch (error) {
      console.error('Fetch distributor shipments error:', error);
      res.status(500).json({ error: 'Failed to load shipments.' });
    }
  });

  app.post('/api/distributor/shipments/:id/receive', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor || !['distributor', 'admin'].includes(actor.role)) {
        res.status(403).json({ error: 'Distributor or Admin role required.' });
        return;
      }

      const id = Number(req.params['id']);
      const { qrCode, recordedTempC, recordedHumidityPct, location } = req.body as {
        qrCode?: string;
        recordedTempC?: number | null;
        recordedHumidityPct?: number | null;
        location?: string;
      };

      const [row] = await db
        .select({ shipment: shipments, batch: medicineBatches, medicine: medicines })
        .from(shipments)
        .innerJoin(medicineBatches, eq(shipments.batchId, medicineBatches.id))
        .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
        .where(eq(shipments.id, id))
        .limit(1);

      if (!row) {
        res.status(404).json({ error: 'Shipment not found.' });
        return;
      }

      if (qrCode && qrCode.trim().toUpperCase() !== row.batch.qrCode.toUpperCase() && qrCode.trim().toUpperCase() !== row.batch.batchNumber.toUpperCase()) {
        res.status(400).json({ error: 'Scanned QR code does not match shipment batch.' });
        return;
      }

      const nextTemp =
        recordedTempC !== undefined && recordedTempC !== null ? Number(recordedTempC) : row.batch.currentTempC;
      const nextHumidity =
        recordedHumidityPct !== undefined && recordedHumidityPct !== null
          ? Number(recordedHumidityPct)
          : row.batch.currentHumidityPct;

      const tempStatus = evaluateTempStatus(nextTemp, row.batch.storageMinC, row.batch.storageMaxC);
      const humStatus = evaluateHumidityStatus(
        nextHumidity,
        row.batch.humidityMinPct,
        row.batch.humidityMaxPct,
      );

      const updated = await db.transaction(async (tx) => {
        const [shp] = await tx
          .update(shipments)
          .set({
            status: 'Delivered',
            currentLocation: location?.trim() || `${row.shipment.toEntity} Receiving Dock`,
            recordedTempC: nextTemp,
            recordedHumidityPct: nextHumidity,
            deliveredAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(shipments.id, id))
          .returning();

        await tx.insert(supplyChainTransfers).values({
          batchId: row.batch.id,
          stage: 'Distributor',
          fromEntity: row.shipment.fromEntity,
          toEntity: row.shipment.toEntity,
          location: location?.trim() || `${row.shipment.toEntity} Dock`,
          quantity: row.shipment.quantity,
          responsibleUser: actor.fullName,
          responsibleRole: 'Distributor Logistics',
          shipmentDate: row.shipment.dispatchDate,
          receivedDate: new Date().toISOString().slice(0, 10),
          storageCondition: row.medicine.storageCategory,
          tempAtTransferC: nextTemp,
          verificationStatus:
            tempStatus === 'Out of Range' || humStatus === 'Out of Range' ? 'Flagged' : 'Verified',
          notes: `Shipment ${row.shipment.shipmentCode} QR verified on receipt.`,
          isSampleData: false,
        });

        await tx
          .update(medicineBatches)
          .set({
            distributorId: row.shipment.toOrgId,
            currentTempC: nextTemp,
            currentHumidityPct: nextHumidity,
            tempStatus,
            lastTempUpdatedAt: new Date(),
          })
          .where(eq(medicineBatches.id, row.batch.id));

        if (nextTemp !== null) {
          await tx.insert(temperatureLogs).values({
            batchId: row.batch.id,
            recordedTempC: nextTemp,
            humidityPct: nextHumidity,
            sensorId: `DIST-DOCK-${row.shipment.toOrgId}`,
            sourceType: 'Simulated Telemetry',
            status: tempStatus === 'Data Unavailable' ? 'Normal' : tempStatus,
            recordedBy: actor.fullName,
            isSampleData: false,
          });
        }

        if (tempStatus === 'Out of Range') {
          await tx.insert(alerts).values({
            targetRole: 'all',
            batchId: row.batch.id,
            alertType: 'temperature_violation',
            severity: 'critical',
            title: `Transit Temp Violation: ${row.medicine.brandName} (${row.batch.batchNumber})`,
            message: `Received at ${nextTemp}°C (limit ${row.batch.storageMinC}–${row.batch.storageMaxC}°C).`,
          });
        }
        if (humStatus === 'Out of Range') {
          await tx.insert(alerts).values({
            targetRole: 'all',
            batchId: row.batch.id,
            alertType: 'humidity_violation',
            severity: 'warning',
            title: `Humidity Violation: ${row.medicine.brandName} (${row.batch.batchNumber})`,
            message: `Recorded humidity ${nextHumidity}% RH outside ${row.batch.humidityMinPct}–${row.batch.humidityMaxPct}% RH.`,
          });
        }

        await recordHashedAuditLog(tx, {
          actorUid: actor.uid,
          actorName: actor.fullName,
          actorRole: actor.role,
          action: 'DISTRIBUTOR_SHIPMENT_RECEIVED',
          entityType: 'shipment',
          entityId: row.shipment.shipmentCode,
          details: `Distributor received ${row.shipment.quantity} units of ${row.batch.batchNumber} (Temp ${nextTemp}°C, Humidity ${nextHumidity}%).`,
        });

        return shp;
      });

      broadcastEvent('shipment:updated', { shipment: updated });
      res.json({ shipment: updated });
    } catch (error) {
      console.error('Distributor receive error:', error);
      res.status(500).json({ error: 'Failed to receive shipment.' });
    }
  });

  app.post('/api/distributor/shipments', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor || !['distributor', 'admin'].includes(actor.role)) {
        res.status(403).json({ error: 'Distributor or Admin role required.' });
        return;
      }

      const {
        distributorId,
        pharmacyId,
        batchId,
        quantity,
        dispatchDate,
        expectedArrivalDate,
        currentLocation,
        recordedTempC,
        recordedHumidityPct,
        notes,
      } = req.body as {
        distributorId: number;
        pharmacyId: number;
        batchId: number;
        quantity: number;
        dispatchDate?: string;
        expectedArrivalDate?: string;
        currentLocation?: string;
        recordedTempC?: number | null;
        recordedHumidityPct?: number | null;
        notes?: string;
      };

      const [distRow] = await db
        .select()
        .from(distributors)
        .where(eq(distributors.id, Number(distributorId)))
        .limit(1);
      const [pharmRow] = await db
        .select()
        .from(pharmacies)
        .where(eq(pharmacies.id, Number(pharmacyId)))
        .limit(1);
      const [batchRow] = await db
        .select({ batch: medicineBatches, medicine: medicines })
        .from(medicineBatches)
        .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
        .where(eq(medicineBatches.id, Number(batchId)))
        .limit(1);

      if (!distRow || !pharmRow || !batchRow) {
        res.status(400).json({ error: 'Valid distributor, pharmacy, and batch required.' });
        return;
      }

      const expiryInfo = computeExpiryInfo(batchRow.batch.expiryDate);
      if (expiryInfo.isExpired || batchRow.batch.isRecalled) {
        res.status(400).json({
          error: 'Safety lock: expired or recalled batches cannot be dispatched to pharmacies.',
        });
        return;
      }

      const qty = Math.max(1, Number(quantity || 50));
      const shipmentCode = `SHP-DST-${Math.random().toString(36).substring(2, 7).toUpperCase()}`;
      const today = new Date().toISOString().slice(0, 10);

      const created = await db.transaction(async (tx) => {
        const [shp] = await tx
          .insert(shipments)
          .values({
            shipmentCode,
            batchId: batchRow.batch.id,
            fromRole: 'distributor',
            fromEntity: distRow.name,
            fromOrgId: distRow.id,
            toRole: 'pharmacy',
            toEntity: pharmRow.name,
            toOrgId: pharmRow.id,
            quantity: qty,
            status: 'Dispatched',
            currentLocation:
              currentLocation?.trim() || `${distRow.city} Hub → ${pharmRow.city}`,
            recordedTempC:
              recordedTempC !== undefined && recordedTempC !== null
                ? Number(recordedTempC)
                : batchRow.batch.currentTempC,
            recordedHumidityPct:
              recordedHumidityPct !== undefined && recordedHumidityPct !== null
                ? Number(recordedHumidityPct)
                : batchRow.batch.currentHumidityPct,
            qrCode: batchRow.batch.qrCode,
            dispatchDate: dispatchDate || today,
            expectedArrivalDate: expectedArrivalDate || today,
            createdByUid: actor.uid,
            notes: notes?.trim() || '',
            isSampleData: false,
          })
          .returning();

        await tx.insert(alerts).values({
          targetRole: 'pharmacy',
          pharmacyId: pharmRow.id,
          batchId: batchRow.batch.id,
          alertType: 'shipment_arriving',
          severity: 'info',
          title: `Shipment Arriving: ${batchRow.medicine.brandName} (${shipmentCode})`,
          message: `${distRow.name} dispatched ${qty} units of batch ${batchRow.batch.batchNumber} to ${pharmRow.name}. Scan QR on arrival to stock.`,
        });

        await recordHashedAuditLog(tx, {
          actorUid: actor.uid,
          actorName: actor.fullName,
          actorRole: actor.role,
          action: 'DISTRIBUTOR_SHIPMENT_DISPATCHED',
          entityType: 'shipment',
          entityId: shipmentCode,
          details: `Dispatched ${qty} units of ${batchRow.batch.batchNumber} from ${distRow.name} to ${pharmRow.name}.`,
        });

        return shp;
      });

      broadcastEvent('shipment:updated', { shipment: created });
      broadcastEvent('alert:created', { pharmacyId: pharmRow.id });
      res.status(201).json({ shipment: created });
    } catch (error) {
      console.error('Distributor dispatch error:', error);
      res.status(500).json({ error: 'Failed to create dispatch order.' });
    }
  });

  app.patch('/api/distributor/shipments/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor || !['distributor', 'admin'].includes(actor.role)) {
        res.status(403).json({ error: 'Distributor or Admin role required.' });
        return;
      }

      const id = Number(req.params['id']);
      const { status, currentLocation, recordedTempC, recordedHumidityPct, notes } = req.body as {
        status?: 'Created' | 'In Transit' | 'Dispatched' | 'Delivered';
        currentLocation?: string;
        recordedTempC?: number | null;
        recordedHumidityPct?: number | null;
        notes?: string;
      };

      const [existing] = await db
        .select({ shipment: shipments, batch: medicineBatches, medicine: medicines })
        .from(shipments)
        .innerJoin(medicineBatches, eq(shipments.batchId, medicineBatches.id))
        .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
        .where(eq(shipments.id, id))
        .limit(1);

      if (!existing) {
        res.status(404).json({ error: 'Shipment not found.' });
        return;
      }

      const nextTemp =
        recordedTempC !== undefined && recordedTempC !== null
          ? Number(recordedTempC)
          : existing.shipment.recordedTempC;
      const nextHumidity =
        recordedHumidityPct !== undefined && recordedHumidityPct !== null
          ? Number(recordedHumidityPct)
          : existing.shipment.recordedHumidityPct;

      const tempStatus = evaluateTempStatus(
        nextTemp,
        existing.batch.storageMinC,
        existing.batch.storageMaxC,
      );
      const humStatus = evaluateHumidityStatus(
        nextHumidity,
        existing.batch.humidityMinPct,
        existing.batch.humidityMaxPct,
      );

      const updated = await db.transaction(async (tx) => {
        const [shp] = await tx
          .update(shipments)
          .set({
            status: status || existing.shipment.status,
            currentLocation: currentLocation?.trim() || existing.shipment.currentLocation,
            recordedTempC: nextTemp,
            recordedHumidityPct: nextHumidity,
            notes: notes !== undefined ? notes.trim() : existing.shipment.notes,
            deliveredAt: status === 'Delivered' ? new Date() : existing.shipment.deliveredAt,
            updatedAt: new Date(),
          })
          .where(eq(shipments.id, id))
          .returning();

        if (nextTemp !== null) {
          await tx
            .update(medicineBatches)
            .set({
              currentTempC: nextTemp,
              currentHumidityPct: nextHumidity,
              tempStatus,
              lastTempUpdatedAt: new Date(),
              qualityCleared:
                tempStatus === 'Out of Range' ? false : existing.batch.qualityCleared,
            })
            .where(eq(medicineBatches.id, existing.batch.id));

          await tx.insert(temperatureLogs).values({
            batchId: existing.batch.id,
            recordedTempC: nextTemp,
            humidityPct: nextHumidity,
            sensorId: `TRANSIT-${existing.shipment.shipmentCode}`,
            sourceType: 'Simulated Telemetry',
            status: tempStatus === 'Data Unavailable' ? 'Normal' : tempStatus,
            recordedBy: actor.fullName,
            isSampleData: false,
          });
        }

        if (tempStatus === 'Out of Range') {
          await tx.insert(alerts).values({
            targetRole: 'all',
            batchId: existing.batch.id,
            alertType: 'temperature_violation',
            severity: 'critical',
            title: `Shipment Temp Violation: ${existing.shipment.shipmentCode}`,
            message: `${existing.medicine.brandName} reached ${nextTemp}°C (limit ${existing.batch.storageMinC}–${existing.batch.storageMaxC}°C).`,
          });
        }
        if (humStatus === 'Out of Range') {
          await tx.insert(alerts).values({
            targetRole: 'all',
            batchId: existing.batch.id,
            alertType: 'humidity_violation',
            severity: 'warning',
            title: `Shipment Humidity Violation: ${existing.shipment.shipmentCode}`,
            message: `${existing.medicine.brandName} reached ${nextHumidity}% RH (limit ${existing.batch.humidityMinPct}–${existing.batch.humidityMaxPct}%).`,
          });
        }

        await recordHashedAuditLog(tx, {
          actorUid: actor.uid,
          actorName: actor.fullName,
          actorRole: actor.role,
          action: 'SHIPMENT_TELEMETRY_UPDATED',
          entityType: 'shipment',
          entityId: existing.shipment.shipmentCode,
          details: `Status=${shp.status}, Location=${shp.currentLocation}, Temp=${nextTemp}°C, Humidity=${nextHumidity}%.`,
        });

        return shp;
      });

      broadcastEvent('shipment:updated', { shipment: updated });
      res.json({ shipment: updated });
    } catch (error) {
      console.error('Update shipment error:', error);
      res.status(500).json({ error: 'Failed to update shipment.' });
    }
  });

  // ---------- PHARMACY REGISTRATION & RECEIVE SHIPMENT VIA QR SCAN ----------
  app.post('/api/pharmacy/register', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const {
        name,
        licenseNumber,
        ownerName,
        phone,
        email,
        address,
        city,
        state,
        pincode,
        latitude,
        longitude,
        is24Hours,
        coldStorageCertified,
      } = req.body as {
        name: string;
        licenseNumber: string;
        ownerName?: string;
        phone: string;
        email?: string;
        address: string;
        city: string;
        state: string;
        pincode: string;
        latitude?: number;
        longitude?: number;
        is24Hours?: boolean;
        coldStorageCertified?: boolean;
      };

      if (!name?.trim() || !licenseNumber?.trim() || !phone?.trim() || !address?.trim() || !city?.trim()) {
        res.status(400).json({ error: 'Pharmacy name, license, phone, address, and city are required.' });
        return;
      }

      const dup = await db
        .select()
        .from(pharmacies)
        .where(eq(pharmacies.licenseNumber, licenseNumber.trim().toUpperCase()))
        .limit(1);
      if (dup.length > 0) {
        res.status(409).json({ error: 'A pharmacy with this license number is already registered.' });
        return;
      }

      const created = await db.transaction(async (tx) => {
        const [pharm] = await tx
          .insert(pharmacies)
          .values({
            name: name.trim(),
            licenseNumber: licenseNumber.trim().toUpperCase(),
            ownerName: ownerName?.trim() || actor.fullName,
            phone: phone.trim(),
            email: email?.trim() || actor.email,
            address: address.trim(),
            city: city.trim(),
            state: state?.trim() || 'Karnataka',
            pincode: pincode?.trim() || '560001',
            latitude: Number.isFinite(Number(latitude)) ? Number(latitude) : 12.9716,
            longitude: Number.isFinite(Number(longitude)) ? Number(longitude) : 77.5946,
            verificationStatus: 'pending',
            is24Hours: Boolean(is24Hours),
            coldStorageCertified: coldStorageCertified !== false,
            isSampleData: false,
          })
          .returning();

        await tx
          .update(users)
          .set({ role: 'pharmacy', pharmacyId: pharm.id })
          .where(eq(users.id, actor.id));

        await tx.insert(alerts).values({
          targetRole: 'admin',
          pharmacyId: pharm.id,
          alertType: 'availability',
          severity: 'info',
          title: `New Pharmacy Registration: ${pharm.name}`,
          message: `License ${pharm.licenseNumber} (${pharm.city}) awaiting Super Admin verification.`,
        });

        await recordHashedAuditLog(tx, {
          actorUid: actor.uid,
          actorName: actor.fullName,
          actorRole: 'pharmacy',
          action: 'PHARMACY_REGISTERED',
          entityType: 'pharmacy',
          entityId: String(pharm.id),
          details: `Registered pharmacy ${pharm.name} (${pharm.licenseNumber}) pending verification.`,
        });

        return pharm;
      });

      broadcastEvent('organization:registered', { type: 'pharmacy', org: created });
      res.status(201).json({ pharmacy: created });
    } catch (error) {
      console.error('Register pharmacy error:', error);
      res.status(500).json({ error: 'Failed to register pharmacy.' });
    }
  });

  app.post('/api/pharmacy/shipments/receive-scan', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor || !['pharmacy', 'admin'].includes(actor.role)) {
        res.status(403).json({ error: 'Pharmacy or Admin role required.' });
        return;
      }

      const { pharmacyId, code, shipmentId, unitPriceInr } = req.body as {
        pharmacyId: number;
        code: string;
        shipmentId?: number;
        unitPriceInr?: number;
      };

      const cleanCode = (code ?? '').trim();
      if (!pharmacyId || (!cleanCode && !shipmentId)) {
        res.status(400).json({ error: 'Pharmacy ID and scanned QR/shipment code are required.' });
        return;
      }

      const [pharm] = await db
        .select()
        .from(pharmacies)
        .where(eq(pharmacies.id, Number(pharmacyId)))
        .limit(1);
      if (!pharm) {
        res.status(404).json({ error: 'Pharmacy not found.' });
        return;
      }

      const rows = await db
        .select({ shipment: shipments, batch: medicineBatches, medicine: medicines })
        .from(shipments)
        .innerJoin(medicineBatches, eq(shipments.batchId, medicineBatches.id))
        .innerJoin(medicines, eq(medicineBatches.medicineId, medicines.id))
        .where(
          shipmentId
            ? eq(shipments.id, Number(shipmentId))
            : and(
                eq(shipments.toRole, 'pharmacy'),
                eq(shipments.toOrgId, pharm.id),
                or(
                  eq(shipments.qrCode, cleanCode),
                  eq(shipments.shipmentCode, cleanCode),
                  eq(medicineBatches.batchNumber, cleanCode.toUpperCase()),
                ),
              ),
        )
        .orderBy(desc(shipments.createdAt))
        .limit(1);

      if (rows.length === 0) {
        res.status(404).json({
          error: `No incoming shipment found at ${pharm.name} matching "${cleanCode}".`,
        });
        return;
      }

      const target = rows[0];
      if (target.shipment.status === 'Delivered') {
        res.status(409).json({
          error: `Shipment ${target.shipment.shipmentCode} was already received and stocked.`,
        });
        return;
      }

      const expiryInfo = computeExpiryInfo(target.batch.expiryDate);
      const isUnsafe =
        expiryInfo.isExpired ||
        target.batch.isRecalled ||
        (target.batch.tempStatus === 'Out of Range' && !target.batch.qualityCleared);

      const result = await db.transaction(async (tx) => {
        const [updatedShp] = await tx
          .update(shipments)
          .set({
            status: 'Delivered',
            currentLocation: `${pharm.name}, ${pharm.city}`,
            deliveredAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(shipments.id, target.shipment.id))
          .returning();

        const existingInv = await tx
          .select()
          .from(inventory)
          .where(
            and(
              eq(inventory.pharmacyId, pharm.id),
              eq(inventory.batchId, target.batch.id),
              eq(inventory.isDeleted, false),
            ),
          )
          .limit(1);

        let invRow;
        let backInStock = false;
        if (existingInv.length > 0) {
          const prevQty = existingInv[0].stockQuantity;
          const nextQty = prevQty + target.shipment.quantity;
          backInStock = prevQty === 0 && nextQty > 0 && !isUnsafe;
          const [updInv] = await tx
            .update(inventory)
            .set({
              stockQuantity: nextQty,
              unitPriceInr: unitPriceInr ? Number(unitPriceInr) : existingInv[0].unitPriceInr,
              isBlockedForSale: isUnsafe || existingInv[0].isBlockedForSale,
              updatedAt: new Date(),
            })
            .where(eq(inventory.id, existingInv[0].id))
            .returning();
          invRow = updInv;
        } else {
          const [newInv] = await tx
            .insert(inventory)
            .values({
              pharmacyId: pharm.id,
              batchId: target.batch.id,
              stockQuantity: target.shipment.quantity,
              lowStockThreshold: 15,
              unitPriceInr: Number(unitPriceInr || 120),
              isBlockedForSale: isUnsafe,
              blockReason: isUnsafe ? 'Blocked automatically due to expiry/recall/temp excursion.' : null,
              isDeleted: false,
              isSampleData: false,
            })
            .returning();
          invRow = newInv;
          backInStock = !isUnsafe;
        }

        await tx.insert(supplyChainTransfers).values({
          batchId: target.batch.id,
          stage: 'Pharmacy',
          fromEntity: target.shipment.fromEntity,
          toEntity: pharm.name,
          location: `${pharm.city}, ${pharm.state}`,
          quantity: target.shipment.quantity,
          responsibleUser: actor.fullName,
          responsibleRole: 'Pharmacist',
          shipmentDate: target.shipment.dispatchDate,
          receivedDate: new Date().toISOString().slice(0, 10),
          storageCondition: target.medicine.storageCategory,
          tempAtTransferC: target.batch.currentTempC,
          verificationStatus: isUnsafe ? 'Flagged' : 'Verified',
          notes: `Received shipment ${target.shipment.shipmentCode} via QR scan.`,
          isSampleData: false,
        });

        if (backInStock) {
          await tx.insert(alerts).values({
            targetRole: 'patient',
            pharmacyId: pharm.id,
            batchId: target.batch.id,
            alertType: 'back_in_stock',
            severity: 'info',
            title: `Back in Stock: ${target.medicine.brandName}`,
            message: `${pharm.name} (${pharm.city}) received ${target.shipment.quantity} units of batch ${target.batch.batchNumber}.`,
          });
        }

        await recordHashedAuditLog(tx, {
          actorUid: actor.uid,
          actorName: actor.fullName,
          actorRole: actor.role,
          action: 'PHARMACY_SHIPMENT_RECEIVED_QR',
          entityType: 'shipment',
          entityId: target.shipment.shipmentCode,
          details: `${pharm.name} scanned & received ${target.shipment.quantity} units of ${target.batch.batchNumber}.`,
        });

        return { shipment: updatedShp, inventory: invRow };
      });

      broadcastEvent('shipment:updated', { shipment: result.shipment });
      broadcastEvent('inventory:updated', { pharmacyId: pharm.id });
      res.json(result);
    } catch (error) {
      console.error('Pharmacy QR receive error:', error);
      res.status(500).json({ error: 'Failed to receive shipment by QR.' });
    }
  });

  app.patch('/api/pharmacy/orders/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor || !['pharmacy', 'admin'].includes(actor.role)) {
        res.status(403).json({ error: 'Pharmacy or Admin role required.' });
        return;
      }

      const id = Number(req.params['id']);
      const { status } = req.body as { status: string };
      const allowed = ['Placed', 'Confirmed', 'Ready for Pickup', 'Out for Delivery', 'Completed', 'Cancelled'];
      if (!allowed.includes(status)) {
        res.status(400).json({ error: 'Invalid order status.' });
        return;
      }

      const [existingOrder] = await db
        .select()
        .from(medicineOrders)
        .where(eq(medicineOrders.id, id))
        .limit(1);
      if (!existingOrder) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }

      const updated = await db.transaction(async (tx) => {
        const [ord] = await tx
          .update(medicineOrders)
          .set({ status, updatedAt: new Date() })
          .where(eq(medicineOrders.id, id))
          .returning();

        if (status === 'Completed') {
          const items = await tx
            .select()
            .from(medicineOrderItems)
            .where(eq(medicineOrderItems.orderId, ord.id));
          const [pharm] = await tx
            .select()
            .from(pharmacies)
            .where(eq(pharmacies.id, ord.pharmacyId))
            .limit(1);
          for (const item of items) {
            await tx.insert(supplyChainTransfers).values({
              batchId: item.batchId,
              stage: 'Patient',
              fromEntity: pharm?.name || 'Verified Pharmacy',
              toEntity: `Patient (${ord.patientName})`,
              location: `${pharm?.city || 'India'}`,
              quantity: item.quantity,
              responsibleUser: actor.fullName,
              responsibleRole: 'Dispensing Pharmacist',
              shipmentDate: new Date().toISOString().slice(0, 10),
              receivedDate: new Date().toISOString().slice(0, 10),
              storageCondition: 'Dispensed to Patient',
              tempAtTransferC: null,
              verificationStatus: 'Verified',
              notes: `Order ${ord.orderCode} dispensed (${item.quantity} units).`,
              isSampleData: false,
            });
          }
        }

        await tx.insert(alerts).values({
          targetRole: 'patient',
          pharmacyId: ord.pharmacyId,
          alertType: 'reservation_update',
          severity: 'info',
          title: `Order ${ord.orderCode} Update: ${status}`,
          message: `Your medicine order ${ord.orderCode} is now ${status}.`,
        });

        await recordHashedAuditLog(tx, {
          actorUid: actor.uid,
          actorName: actor.fullName,
          actorRole: actor.role,
          action: 'ORDER_STATUS_UPDATED',
          entityType: 'medicine_order',
          entityId: ord.orderCode,
          details: `Order ${ord.orderCode} updated to ${status}.`,
        });

        return ord;
      });

      broadcastEvent('order:updated', { order: updated });
      broadcastEvent('alert:created', { targetRole: 'patient' });
      res.json({ order: updated });
    } catch (error) {
      console.error('Update order status error:', error);
      res.status(500).json({ error: 'Failed to update order status.' });
    }
  });

  // ---------- QR VERIFICATION & DUPLICATE/SUSPICIOUS DETECTION ----------
  app.post('/api/qr/verify', optionalAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = req.user ? await resolveActor(req) : null;
      const { code, city, location, deviceInfo } = req.body as {
        code: string;
        city?: string;
        location?: string;
        deviceInfo?: string;
      };

      const cleanCode = (code ?? '').trim();
      if (!cleanCode) {
        res.status(400).json({ error: 'Enter or scan a QR / batch code.' });
        return;
      }

      const scanCity = (city || actor?.city || 'Bengaluru').trim();
      const scanLoc = (location || scanCity || 'India').trim();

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
        .where(
          or(
            eq(medicineBatches.qrCode, cleanCode),
            eq(medicineBatches.batchNumber, cleanCode.toUpperCase()),
          ),
        )
        .limit(1);

      if (found.length === 0) {
        const [scanRecord] = await db
          .insert(qrScans)
          .values({
            scannedCode: cleanCode,
            batchId: null,
            verdict: 'UNVERIFIED',
            reason: `Code "${cleanCode}" is not registered in the MedTraceX manufacturer & regulatory ledger.`,
            scannerUid: actor?.uid || 'guest',
            scannerName: actor?.fullName || 'Patient / Visitor',
            scannerRole: actor?.role || 'patient',
            scanLocation: scanLoc,
            city: scanCity,
            deviceInfo: deviceInfo || 'MedTraceX Scanner',
            isAnomaly: true,
            isResolved: false,
          })
          .returning();

        await db.insert(alerts).values({
          targetRole: 'admin',
          alertType: 'suspicious_qr',
          severity: 'critical',
          title: `Unverified QR Scan Attempt: ${cleanCode}`,
          message: `Unregistered code scanned in ${scanLoc}. Possible counterfeit or tampered packaging.`,
        });

        await recordHashedAuditLog(db, {
          actorUid: actor?.uid || 'guest',
          actorName: actor?.fullName || 'Guest Scanner',
          actorRole: actor?.role || 'patient',
          action: 'QR_UNVERIFIED_SCAN',
          entityType: 'qr_scan',
          entityId: cleanCode,
          details: `Unverified QR "${cleanCode}" scanned in ${scanLoc}.`,
        });

        broadcastEvent('alert:created', { targetRole: 'admin' });
        res.json({
          verdict: 'UNVERIFIED',
          reason: scanRecord.reason,
          warnings: ['No matching manufacturer batch found in MedTraceX database. Do not consume without verification.'],
          scanCount24h: 1,
          distinctCities24h: 1,
          match: null,
          expiryInfo: null,
          transfers: [],
          scanRecord,
        });
        return;
      }

      const match = found[0];
      const expiryInfo = computeExpiryInfo(match.batch.expiryDate);
      const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

      const recentScans = await db
        .select()
        .from(qrScans)
        .where(and(eq(qrScans.batchId, match.batch.id), gte(qrScans.scannedAt, since24h)));

      const priorCities = new Set(recentScans.map((s) => (s.city || '').toLowerCase()).filter(Boolean));
      priorCities.add(scanCity.toLowerCase());
      const total24hScans = recentScans.length + 1;
      const distinctCitiesCount = priorCities.size;

      const duplicateMultiCity = distinctCitiesCount >= 2;
      const highScanVelocity = total24hScans >= 5;
      const warnings: string[] = [];

      if (match.batch.isRecalled) {
        warnings.push('CRITICAL: This batch is under an active Safety Recall.');
      }
      if (expiryInfo.isExpired) {
        warnings.push(`EXPIRED: Batch expired on ${match.batch.expiryDate}.`);
      } else if (expiryInfo.isExpiringSoon) {
        warnings.push(`Expiring soon (${expiryInfo.daysRemaining} days remaining).`);
      }
      if (match.batch.tempStatus === 'Out of Range' && !match.batch.qualityCleared) {
        warnings.push('Cold-chain / storage temperature excursion recorded without clearance.');
      }
      if (match.batch.verificationStatus === 'Blocked' || match.batch.verificationStatus === 'Flagged') {
        warnings.push(`Batch verification status is ${match.batch.verificationStatus}.`);
      }
      if (match.manufacturer.verificationStatus !== 'verified') {
        warnings.push('Manufacturer license verification is still pending.');
      }
      if (duplicateMultiCity) {
        warnings.push(
          `Duplicate QR anomaly: Scanned across ${distinctCitiesCount} different cities within 24 hours (${Array.from(priorCities).join(', ')}).`,
        );
      }
      if (highScanVelocity) {
        warnings.push(
          `Unusual scan frequency: Scanned ${total24hScans} times in the last 24 hours.`,
        );
      }

      let verdict: 'VERIFIED' | 'UNVERIFIED' | 'SUSPICIOUS' = 'VERIFIED';
      if (
        match.batch.isRecalled ||
        expiryInfo.isExpired ||
        (match.batch.tempStatus === 'Out of Range' && !match.batch.qualityCleared) ||
        match.batch.verificationStatus === 'Flagged' ||
        match.batch.verificationStatus === 'Blocked' ||
        duplicateMultiCity ||
        highScanVelocity
      ) {
        verdict = 'SUSPICIOUS';
      } else if (match.manufacturer.verificationStatus !== 'verified') {
        verdict = 'UNVERIFIED';
      }

      const reason =
        verdict === 'VERIFIED'
          ? `Authentic batch ${match.batch.batchNumber} manufactured by ${match.manufacturer.name}. Compliant storage & expiry.`
          : warnings[0] || 'Batch flagged for manual safety review.';

      const isAnomaly = verdict !== 'VERIFIED';

      const [scanRecord] = await db
        .insert(qrScans)
        .values({
          scannedCode: cleanCode,
          batchId: match.batch.id,
          verdict,
          reason,
          scannerUid: actor?.uid || 'guest',
          scannerName: actor?.fullName || 'Patient / Visitor',
          scannerRole: actor?.role || 'patient',
          scanLocation: scanLoc,
          city: scanCity,
          deviceInfo: deviceInfo || 'MedTraceX Scanner',
          isAnomaly,
          isResolved: !isAnomaly,
        })
        .returning();

      if (duplicateMultiCity || highScanVelocity) {
        await db.insert(alerts).values({
          targetRole: 'admin',
          batchId: match.batch.id,
          alertType: 'duplicate_qr',
          severity: 'critical',
          title: `Duplicate QR Activity: ${match.medicine.brandName} (${match.batch.batchNumber})`,
          message: `Scanned ${total24hScans} times across ${distinctCitiesCount} cities in 24h. Latest scan: ${scanLoc}.`,
        });
        broadcastEvent('alert:created', { targetRole: 'admin' });
      } else if (verdict === 'SUSPICIOUS') {
        await db.insert(alerts).values({
          targetRole: 'admin',
          batchId: match.batch.id,
          alertType: 'suspicious_qr',
          severity: 'warning',
          title: `Suspicious QR Scan: ${match.medicine.brandName} (${match.batch.batchNumber})`,
          message: reason,
        });
        broadcastEvent('alert:created', { targetRole: 'admin' });
      }

      await recordHashedAuditLog(db, {
        actorUid: actor?.uid || 'guest',
        actorName: actor?.fullName || 'Guest Scanner',
        actorRole: actor?.role || 'patient',
        action: `QR_SCAN_${verdict}`,
        entityType: 'medicine_batch',
        entityId: match.batch.batchNumber,
        details: `Verdict=${verdict} in ${scanLoc}. ${reason}`,
      });

      const transfers = await db
        .select()
        .from(supplyChainTransfers)
        .where(eq(supplyChainTransfers.batchId, match.batch.id))
        .orderBy(supplyChainTransfers.id);

      res.json({
        verdict,
        reason,
        warnings,
        scanCount24h: total24hScans,
        distinctCities24h: distinctCitiesCount,
        match,
        expiryInfo,
        transfers,
        scanRecord,
      });
    } catch (error) {
      console.error('QR verify error:', error);
      res.status(500).json({ error: 'Failed to verify QR code.' });
    }
  });

  // ---------- PATIENT CART / ORDERS / SAVED MEDICINES / SUSPICIOUS REPORTS ----------
  app.post('/api/orders', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const { items, patientName, patientPhone, deliveryAddress, notes } = req.body as {
        items: Array<{ inventoryId: number; quantity: number }>;
        patientName: string;
        patientPhone: string;
        deliveryAddress: string;
        notes?: string;
      };

      if (!Array.isArray(items) || items.length === 0 || !patientName?.trim() || !patientPhone?.trim()) {
        res.status(400).json({ error: 'Cart items, patient name, and phone are required.' });
        return;
      }

      const invIds = items.map((i) => Number(i.inventoryId)).filter((n) => Number.isFinite(n));
      const dbRows = await db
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
        .where(and(inArray(inventory.id, invIds), eq(inventory.isDeleted, false)));

      if (dbRows.length === 0) {
        res.status(404).json({ error: 'Selected cart items are no longer available.' });
        return;
      }

      // Group orders per pharmacy cleanly so each pharmacy manages its own fulfillment
      const byPharmacy = new Map<number, Array<{ reqQty: number; row: (typeof dbRows)[0] }>>();
      for (const reqItem of items) {
        const row = dbRows.find((r) => r.inv.id === Number(reqItem.inventoryId));
        if (!row) {
          res.status(404).json({ error: `Inventory item ${reqItem.inventoryId} not found.` });
          return;
        }
        const qty = Math.max(1, Math.min(20, Number(reqItem.quantity || 1)));
        const expiryInfo = computeExpiryInfo(row.batch.expiryDate);
        if (
          row.inv.isBlockedForSale ||
          expiryInfo.isExpired ||
          row.batch.isRecalled ||
          (row.batch.tempStatus === 'Out of Range' && !row.batch.qualityCleared)
        ) {
          res.status(400).json({
            error: `Safety block active on ${row.medicine.brandName} (${row.batch.batchNumber}). Expired, recalled, or temp-compromised items cannot be ordered.`,
          });
          return;
        }
        if (row.inv.stockQuantity < qty) {
          res.status(400).json({
            error: `Insufficient stock for ${row.medicine.brandName} at ${row.pharmacy.name}. Only ${row.inv.stockQuantity} available.`,
          });
          return;
        }
        const list = byPharmacy.get(row.pharmacy.id) ?? [];
        list.push({ reqQty: qty, row });
        byPharmacy.set(row.pharmacy.id, list);
      }

      const createdOrders = await db.transaction(async (tx) => {
        const output = [];
        for (const [pharmacyId, entries] of byPharmacy.entries()) {
          const orderCode = `ORD-MTX-${Math.random().toString(36).substring(2, 7).toUpperCase()}`;
          const totalAmountInr = entries.reduce(
            (sum, e) => sum + e.reqQty * e.row.inv.unitPriceInr,
            0,
          );

          const [order] = await tx
            .insert(medicineOrders)
            .values({
              orderCode,
              userId: actor.id,
              pharmacyId,
              patientName: patientName.trim(),
              patientPhone: patientPhone.trim(),
              deliveryAddress: deliveryAddress?.trim() || 'Self Pickup at Pharmacy Counter',
              totalAmountInr: Math.round(totalAmountInr * 100) / 100,
              status: 'Placed',
              notes: notes?.trim() || '',
            })
            .returning();

          for (const e of entries) {
            await tx.insert(medicineOrderItems).values({
              orderId: order.id,
              inventoryId: e.row.inv.id,
              batchId: e.row.batch.id,
              medicineName: e.row.medicine.brandName,
              batchNumber: e.row.batch.batchNumber,
              quantity: e.reqQty,
              unitPriceInr: e.row.inv.unitPriceInr,
            });

            const nextStock = e.row.inv.stockQuantity - e.reqQty;
            await tx
              .update(inventory)
              .set({ stockQuantity: nextStock, updatedAt: new Date() })
              .where(eq(inventory.id, e.row.inv.id));

            if (nextStock <= e.row.inv.lowStockThreshold) {
              await tx.insert(alerts).values({
                targetRole: 'pharmacy',
                pharmacyId,
                batchId: e.row.batch.id,
                alertType: 'low_stock',
                severity: 'warning',
                title: `Low Stock After Order: ${e.row.medicine.brandName}`,
                message: `Remaining stock is ${nextStock} units (threshold ${e.row.inv.lowStockThreshold}).`,
              });
            }
          }

          await tx.insert(alerts).values({
            targetRole: 'pharmacy',
            pharmacyId,
            alertType: 'reservation_update',
            severity: 'info',
            title: `New Medicine Order ${orderCode}`,
            message: `${patientName.trim()} placed an order for ${entries.length} item(s) totaling ₹${order.totalAmountInr}.`,
          });

          await recordHashedAuditLog(tx, {
            actorUid: actor.uid,
            actorName: actor.fullName,
            actorRole: actor.role,
            action: 'PATIENT_ORDER_PLACED',
            entityType: 'medicine_order',
            entityId: orderCode,
            details: `Order ${orderCode} placed at ${entries[0].row.pharmacy.name} for ₹${order.totalAmountInr}.`,
          });

          output.push(order);
        }
        return output;
      });

      broadcastEvent('order:created', { orders: createdOrders });
      broadcastEvent('inventory:updated', {});
      broadcastEvent('alert:created', {});
      res.status(201).json({ orders: createdOrders });
    } catch (error) {
      console.error('Create order error:', error);
      res.status(500).json({ error: 'Failed to place medicine order.' });
    }
  });

  app.get('/api/orders/mine', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const orders = await db
        .select({
          order: medicineOrders,
          pharmacyName: pharmacies.name,
          pharmacyAddress: pharmacies.address,
          pharmacyPhone: pharmacies.phone,
        })
        .from(medicineOrders)
        .innerJoin(pharmacies, eq(medicineOrders.pharmacyId, pharmacies.id))
        .where(eq(medicineOrders.userId, actor.id))
        .orderBy(desc(medicineOrders.createdAt));

      const orderIds = orders.map((o) => o.order.id);
      const items =
        orderIds.length > 0
          ? await db
              .select()
              .from(medicineOrderItems)
              .where(inArray(medicineOrderItems.orderId, orderIds))
          : [];

      const enriched = orders.map((o) => ({
        ...o.order,
        pharmacyName: o.pharmacyName,
        pharmacyAddress: o.pharmacyAddress,
        pharmacyPhone: o.pharmacyPhone,
        items: items.filter((i) => i.orderId === o.order.id),
      }));

      res.json({ orders: enriched });
    } catch (error) {
      console.error('Fetch orders error:', error);
      res.status(500).json({ error: 'Failed to load orders.' });
    }
  });

  app.get('/api/saved-medicines', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const list = await db
        .select()
        .from(savedMedicines)
        .where(eq(savedMedicines.userId, actor.id))
        .orderBy(desc(savedMedicines.createdAt));

      res.json({ savedMedicines: list });
    } catch (error) {
      console.error('Fetch saved medicines error:', error);
      res.status(500).json({ error: 'Failed to load saved medicines.' });
    }
  });

  app.post('/api/saved-medicines', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const {
        medicineId,
        medicineName,
        genericName,
        reminderLabel,
        reminderTime,
        reminderFrequency,
        nextRefillDate,
        notes,
      } = req.body as {
        medicineId?: number | null;
        medicineName: string;
        genericName?: string;
        reminderLabel?: string;
        reminderTime?: string;
        reminderFrequency?: string;
        nextRefillDate?: string | null;
        notes?: string;
      };

      if (!medicineName?.trim()) {
        res.status(400).json({ error: 'Medicine name is required.' });
        return;
      }

      const [saved] = await db
        .insert(savedMedicines)
        .values({
          userId: actor.id,
          medicineId: medicineId || null,
          medicineName: medicineName.trim(),
          genericName: genericName?.trim() || '',
          reminderLabel: reminderLabel?.trim() || 'Refill / Pickup Reminder',
          reminderTime: reminderTime?.trim() || '09:00',
          reminderFrequency: reminderFrequency?.trim() || 'Refill Reminder',
          nextRefillDate: nextRefillDate || null,
          notes: notes?.trim() || '',
        })
        .returning();

      res.status(201).json({ savedMedicine: saved });
    } catch (error) {
      console.error('Save medicine error:', error);
      res.status(500).json({ error: 'Failed to save medicine reminder.' });
    }
  });

  app.delete('/api/saved-medicines/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      const id = Number(req.params['id']);
      await db
        .delete(savedMedicines)
        .where(and(eq(savedMedicines.id, id), eq(savedMedicines.userId, actor.id)));
      res.json({ deleted: true });
    } catch (error) {
      console.error('Delete saved medicine error:', error);
      res.status(500).json({ error: 'Failed to remove saved medicine.' });
    }
  });

  app.post('/api/reports/suspicious', optionalAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = req.user ? await resolveActor(req) : null;
      const {
        reporterName,
        reporterPhone,
        batchId,
        batchNumber,
        qrCode,
        medicineName,
        pharmacyName,
        location,
        reason,
        details,
      } = req.body as {
        reporterName?: string;
        reporterPhone?: string;
        batchId?: number | null;
        batchNumber?: string;
        qrCode?: string;
        medicineName: string;
        pharmacyName?: string;
        location?: string;
        reason: string;
        details: string;
      };

      if (!medicineName?.trim() || !reason?.trim() || !details?.trim()) {
        res.status(400).json({ error: 'Medicine name, reason, and details are required.' });
        return;
      }

      const reportCode = `RPT-MTX-${Math.random().toString(36).substring(2, 7).toUpperCase()}`;

      const created = await db.transaction(async (tx) => {
        const [rpt] = await tx
          .insert(suspiciousReports)
          .values({
            reportCode,
            userId: actor?.id ?? null,
            reporterName: reporterName?.trim() || actor?.fullName || 'Anonymous Patient',
            reporterPhone: reporterPhone?.trim() || actor?.phone || '',
            batchId: batchId || null,
            batchNumber: batchNumber?.trim() || '',
            qrCode: qrCode?.trim() || '',
            medicineName: medicineName.trim(),
            pharmacyName: pharmacyName?.trim() || '',
            location: location?.trim() || actor?.city || 'India',
            reason: reason.trim(),
            details: details.trim(),
            status: 'Open',
          })
          .returning();

        await tx.insert(alerts).values({
          targetRole: 'admin',
          batchId: batchId || null,
          alertType: 'suspicious_qr',
          severity: 'critical',
          title: `Patient Report ${reportCode}: ${medicineName.trim()}`,
          message: `${reason.trim()} — ${details.trim().slice(0, 140)}`,
        });

        await recordHashedAuditLog(tx, {
          actorUid: actor?.uid || 'guest',
          actorName: reporterName?.trim() || actor?.fullName || 'Patient Reporter',
          actorRole: actor?.role || 'patient',
          action: 'SUSPICIOUS_MEDICINE_REPORTED',
          entityType: 'suspicious_report',
          entityId: reportCode,
          details: `Reported ${medicineName.trim()} (${batchNumber || qrCode || 'Unknown batch'}): ${reason.trim()}.`,
        });

        return rpt;
      });

      broadcastEvent('alert:created', { targetRole: 'admin' });
      broadcastEvent('report:created', { report: created });
      res.status(201).json({ report: created });
    } catch (error) {
      console.error('Suspicious report error:', error);
      res.status(500).json({ error: 'Failed to submit suspicious medicine report.' });
    }
  });

  // ---------- SUPER ADMIN EXTRA MANAGEMENT ----------
  app.patch(
    '/api/admin/organizations/:type/:id/verify',
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        await ensureDatabaseReady();
        const actor = await resolveActor(req);
        if (!actor || actor.role !== 'admin') {
          res.status(403).json({ error: 'Super Admin role required.' });
          return;
        }

        const type = req.params['type'];
        const id = Number(req.params['id']);
        const { verificationStatus } = req.body as { verificationStatus: string };

        if (type === 'manufacturer') {
          if (!['verified', 'pending', 'rejected'].includes(verificationStatus)) {
            res.status(400).json({ error: 'Invalid verification status.' });
            return;
          }
          const [updated] = await db
            .update(manufacturers)
            .set({ verificationStatus })
            .where(eq(manufacturers.id, id))
            .returning();
          if (!updated) {
            res.status(404).json({ error: 'Manufacturer not found.' });
            return;
          }
          await recordHashedAuditLog(db, {
            actorUid: actor.uid,
            actorName: actor.fullName,
            actorRole: actor.role,
            action: 'MANUFACTURER_VERIFICATION_UPDATED',
            entityType: 'manufacturer',
            entityId: String(id),
            details: `${updated.name} (${updated.licenseNumber}) marked ${verificationStatus}.`,
          });
          res.json({ organization: updated });
          return;
        }

        if (type === 'distributor') {
          if (!['verified', 'pending', 'suspended'].includes(verificationStatus)) {
            res.status(400).json({ error: 'Invalid verification status.' });
            return;
          }
          const [updated] = await db
            .update(distributors)
            .set({ verificationStatus })
            .where(eq(distributors.id, id))
            .returning();
          if (!updated) {
            res.status(404).json({ error: 'Distributor not found.' });
            return;
          }
          await recordHashedAuditLog(db, {
            actorUid: actor.uid,
            actorName: actor.fullName,
            actorRole: actor.role,
            action: 'DISTRIBUTOR_VERIFICATION_UPDATED',
            entityType: 'distributor',
            entityId: String(id),
            details: `${updated.name} (${updated.licenseNumber}) marked ${verificationStatus}.`,
          });
          res.json({ organization: updated });
          return;
        }

        res.status(400).json({ error: 'Unsupported organization type.' });
      } catch (error) {
        console.error('Org verify error:', error);
        res.status(500).json({ error: 'Failed to update organization status.' });
      }
    },
  );

  app.patch('/api/admin/batches/:id/block', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor || actor.role !== 'admin') {
        res.status(403).json({ error: 'Super Admin role required.' });
        return;
      }

      const id = Number(req.params['id']);
      const { block, reason } = req.body as { block: boolean; reason?: string };

      const [batch] = await db
        .select()
        .from(medicineBatches)
        .where(eq(medicineBatches.id, id))
        .limit(1);
      if (!batch) {
        res.status(404).json({ error: 'Batch not found.' });
        return;
      }

      await db.transaction(async (tx) => {
        await tx
          .update(medicineBatches)
          .set({
            qualityCleared: !block,
            verificationStatus: block ? 'Blocked' : batch.isRecalled ? 'Recalled' : 'Verified',
          })
          .where(eq(medicineBatches.id, id));

        await tx
          .update(inventory)
          .set({
            isBlockedForSale: block,
            blockReason: block ? reason?.trim() || 'Blocked by Super Admin.' : null,
            updatedAt: new Date(),
          })
          .where(eq(inventory.batchId, id));

        await recordHashedAuditLog(tx, {
          actorUid: actor.uid,
          actorName: actor.fullName,
          actorRole: actor.role,
          action: block ? 'ADMIN_BATCH_BLOCKED' : 'ADMIN_BATCH_UNBLOCKED',
          entityType: 'medicine_batch',
          entityId: batch.batchNumber,
          details: reason?.trim() || (block ? 'Blocked by Super Admin.' : 'Unblocked by Super Admin.'),
        });
      });

      broadcastEvent('inventory:updated', { batchId: id });
      res.json({ blocked: block });
    } catch (error) {
      console.error('Block batch error:', error);
      res.status(500).json({ error: 'Failed to update batch block state.' });
    }
  });

  app.patch('/api/admin/qr-scans/:id/resolve', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor || actor.role !== 'admin') {
        res.status(403).json({ error: 'Super Admin role required.' });
        return;
      }
      const id = Number(req.params['id']);
      const { notes } = req.body as { notes?: string };
      const [updated] = await db
        .update(qrScans)
        .set({ isResolved: true, resolvedNotes: notes?.trim() || 'Investigated by Super Admin.' })
        .where(eq(qrScans.id, id))
        .returning();

      if (updated) {
        await recordHashedAuditLog(db, {
          actorUid: actor.uid,
          actorName: actor.fullName,
          actorRole: actor.role,
          action: 'QR_ANOMALY_RESOLVED',
          entityType: 'qr_scan',
          entityId: String(id),
          details: notes?.trim() || 'Suspicious QR scan investigated and resolved.',
        });
      }
      res.json({ scan: updated });
    } catch (error) {
      console.error('Resolve scan error:', error);
      res.status(500).json({ error: 'Failed to resolve scan.' });
    }
  });

  app.patch('/api/admin/reports/:id/resolve', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensureDatabaseReady();
      const actor = await resolveActor(req);
      if (!actor || actor.role !== 'admin') {
        res.status(403).json({ error: 'Super Admin role required.' });
        return;
      }
      const id = Number(req.params['id']);
      const { status, adminNotes } = req.body as { status: string; adminNotes?: string };
      const [updated] = await db
        .update(suspiciousReports)
        .set({
          status: status || 'Investigating',
          adminNotes: adminNotes?.trim() || '',
          updatedAt: new Date(),
        })
        .where(eq(suspiciousReports.id, id))
        .returning();

      if (updated) {
        await recordHashedAuditLog(db, {
          actorUid: actor.uid,
          actorName: actor.fullName,
          actorRole: actor.role,
          action: 'SUSPICIOUS_REPORT_UPDATED',
          entityType: 'suspicious_report',
          entityId: updated.reportCode,
          details: `Report ${updated.reportCode} marked ${updated.status}. ${adminNotes?.trim() || ''}`,
        });
      }
      res.json({ report: updated });
    } catch (error) {
      console.error('Resolve report error:', error);
      res.status(500).json({ error: 'Failed to update report.' });
    }
  });

  app.get('/api/audit/verify-chain', async (_req, res) => {
    try {
      await ensureDatabaseReady();
      const result = await verifyAuditChain();
      res.json(result);
    } catch (error) {
      console.error('Verify audit chain error:', error);
      res.status(500).json({ error: 'Failed to verify SHA-256 audit chain.' });
    }
  });
}
