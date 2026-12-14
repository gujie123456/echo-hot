import { z } from "zod";
import { SOURCE_CAPABILITIES, type SourceCapability, type SourcePermission } from "@aihot/contracts/source-permissions";
import { sql, type Db } from "@aihot/backend/db";
import { audit, Conflict } from "@aihot/backend/audit";

export const PermissionUpdate = z.object({
  expectedRevision: z.number().int().nonnegative(),
  state: z.enum(["pending", "approved", "rejected", "revoked"]),
  capabilities: z.array(z.enum(SOURCE_CAPABILITIES)).max(SOURCE_CAPABILITIES.length),
  evidence: z.string().max(20_000),
  validFrom: z.iso.datetime({ offset: true }).nullable(),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
  bodyRetentionDays: z.number().int().positive().nullable(),
  reason: z.string().trim().min(1).max(2000),
}).superRefine((value, ctx) => {
  if (value.state === "approved" && (!value.evidence.trim() || !value.validFrom || !value.expiresAt || Date.parse(value.expiresAt) <= Date.parse(value.validFrom) || Date.parse(value.expiresAt) <= Date.now())) {
    ctx.addIssue({ code: "custom", message: "Approval needs evidence, a valid start, and an explicit future expiry" });
  }
});

/** A review state or a site display flag alone never grants a right. */
export function permissionCondition(sourceId: ReturnType<typeof sql>, capability: SourceCapability, now: Date): ReturnType<typeof sql> {
  return sql`EXISTS (SELECT 1 FROM source_permissions permission
    WHERE permission.source_id = ${sourceId} AND permission.state = 'approved'
      AND length(trim(permission.evidence)) > 0 AND permission.valid_from <= ${now}
      AND permission.expires_at > ${now} AND ${capability} = ANY(permission.capabilities))` as ReturnType<typeof sql>;
}

export function bodyRetentionCondition(sourceId: ReturnType<typeof sql>, capturedAt: ReturnType<typeof sql>, now: Date): ReturnType<typeof sql> {
  return sql`EXISTS (SELECT 1 FROM source_permissions retention_permission
    WHERE retention_permission.source_id = ${sourceId}
      AND (retention_permission.body_retention_days IS NULL OR ${capturedAt} + retention_permission.body_retention_days * interval '1 day' > ${now}))` as ReturnType<typeof sql>;
}

interface Row {
  source_id: string; revision: number | null; state: SourcePermission["state"] | null; capabilities: SourceCapability[] | null;
  evidence: string | null; valid_from: Date | null; expires_at: Date | null; reviewed_by: string | null;
  body_retention_days: number | null; reviewed_at: Date | null; reason: string | null; updated_at: Date | null;
}
const dto = (row: Row): SourcePermission => ({
  sourceId: row.source_id, revision: row.revision ?? 0, state: row.state ?? "pending", capabilities: row.capabilities ?? [],
  evidence: row.evidence ?? "", validFrom: row.valid_from?.toISOString() ?? null, expiresAt: row.expires_at?.toISOString() ?? null,
  bodyRetentionDays: row.body_retention_days ?? null, reviewedBy: row.reviewed_by, reviewedAt: row.reviewed_at?.toISOString() ?? null, reason: row.reason ?? "",
  updatedAt: row.updated_at?.toISOString() ?? new Date(0).toISOString(),
});

export async function listPermissions(db: Db = sql): Promise<SourcePermission[]> {
  return (await db<Row[]>`SELECT s.id AS source_id, p.revision, p.state, p.capabilities, p.evidence, p.valid_from, p.expires_at, p.body_retention_days, p.reviewed_by, p.reviewed_at, p.reason, p.updated_at
    FROM sources s LEFT JOIN source_permissions p ON p.source_id = s.id ORDER BY s.id`).map(dto);
}

export async function getPermission(sourceId: string, db: Db = sql): Promise<SourcePermission | null> {
  const [row] = await db<Row[]>`SELECT s.id AS source_id, p.revision, p.state, p.capabilities, p.evidence, p.valid_from, p.expires_at, p.body_retention_days, p.reviewed_by, p.reviewed_at, p.reason, p.updated_at
    FROM sources s LEFT JOIN source_permissions p ON p.source_id = s.id WHERE s.id = ${sourceId}`;
  return row ? dto(row) : null;
}

export async function updatePermission(sourceId: string, input: unknown, actor: string, requestId?: string): Promise<SourcePermission | null> {
  const value = PermissionUpdate.parse(input);
  return sql.begin(async tx => {
    const [source] = await tx`SELECT id FROM sources WHERE id = ${sourceId} FOR UPDATE`;
    if (!source) return null;
    const before = (await getPermission(sourceId, tx))!;
    if (before.revision !== value.expectedRevision) throw new Conflict("Source permissions changed; reload before reviewing again");
    await tx`INSERT INTO source_permissions (source_id, revision, state, capabilities, evidence, valid_from, expires_at, body_retention_days, reviewed_by, reviewed_at, reason)
      VALUES (${sourceId}, ${before.revision + 1}, ${value.state}, ${[...new Set(value.capabilities)]}, ${value.evidence.trim()}, ${value.validFrom}, ${value.expiresAt}, ${value.bodyRetentionDays}, ${actor}, now(), ${value.reason})
      ON CONFLICT (source_id) DO UPDATE SET revision = EXCLUDED.revision, state = EXCLUDED.state,
        capabilities = EXCLUDED.capabilities, evidence = EXCLUDED.evidence, valid_from = EXCLUDED.valid_from,
        expires_at = EXCLUDED.expires_at, body_retention_days = EXCLUDED.body_retention_days, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = EXCLUDED.reviewed_at,
        reason = EXCLUDED.reason, updated_at = now()`;
    const after = (await getPermission(sourceId, tx))!;
    await audit(actor, `source-permission.${value.state}`, `source:${sourceId}`, value.reason, before, after, { db: tx, requestId });
    return after;
  });
}
