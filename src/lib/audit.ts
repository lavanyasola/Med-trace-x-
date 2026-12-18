import { createHash } from 'crypto';
import { asc, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { auditLogs } from '../db/schema.ts';

export interface AuditEntryInput {
  actorUid: string;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  details: string;
}

export function computeAuditHash(previousHash: string, entry: AuditEntryInput): string {
  const payload = [
    previousHash || 'GENESIS',
    entry.actorUid,
    entry.actorName,
    entry.actorRole,
    entry.action,
    entry.entityType,
    entry.entityId,
    entry.details,
  ].join('|');
  return createHash('sha256').update(payload).digest('hex');
}

type AuditExecutor = Pick<typeof db, 'select' | 'insert'>;

export async function recordHashedAuditLog(
  executor: AuditExecutor,
  entry: AuditEntryInput,
) {
  const latest = await executor
    .select({ recordHash: auditLogs.recordHash })
    .from(auditLogs)
    .orderBy(desc(auditLogs.id))
    .limit(1);

  const previousHash = latest[0]?.recordHash || 'GENESIS';
  const recordHash = computeAuditHash(previousHash, entry);

  const inserted = await executor
    .insert(auditLogs)
    .values({
      ...entry,
      previousHash,
      recordHash,
    })
    .returning();

  return inserted[0];
}

export async function verifyAuditChain(): Promise<{
  valid: boolean;
  totalRecords: number;
  brokenAtId: number | null;
}> {
  const rows = await db.select().from(auditLogs).orderBy(asc(auditLogs.id));
  let expectedPrev = 'GENESIS';
  for (const row of rows) {
    if (row.previousHash !== expectedPrev) {
      return { valid: false, totalRecords: rows.length, brokenAtId: row.id };
    }
    const recomputed = computeAuditHash(expectedPrev, {
      actorUid: row.actorUid,
      actorName: row.actorName,
      actorRole: row.actorRole,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      details: row.details,
    });
    if (row.recordHash !== recomputed) {
      return { valid: false, totalRecords: rows.length, brokenAtId: row.id };
    }
    expectedPrev = row.recordHash;
  }
  return { valid: true, totalRecords: rows.length, brokenAtId: null };
}

export async function backfillAuditHashes(): Promise<void> {
  const rows = await db.select().from(auditLogs).orderBy(asc(auditLogs.id));
  let prev = 'GENESIS';
  for (const row of rows) {
    const cleanActorName = row.actorName
      .replace(/Med Trace X/g, 'MedTraceX')
      .replace(/MATRIX X/gi, 'MedTraceX');
    const cleanDetails = row.details
      .replace(/Med Trace X/g, 'MedTraceX')
      .replace(/MATRIX X/gi, 'MedTraceX');
    const expectedHash = computeAuditHash(prev, {
      actorUid: row.actorUid,
      actorName: cleanActorName,
      actorRole: row.actorRole,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      details: cleanDetails,
    });
    if (
      row.previousHash !== prev ||
      row.recordHash !== expectedHash ||
      cleanActorName !== row.actorName ||
      cleanDetails !== row.details
    ) {
      await db
        .update(auditLogs)
        .set({
          actorName: cleanActorName,
          details: cleanDetails,
          previousHash: prev,
          recordHash: expectedHash,
        })
        .where(eq(auditLogs.id, row.id));
    }
    prev = expectedHash;
  }
}
