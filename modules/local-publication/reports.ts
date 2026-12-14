import { audit, Conflict } from "@aihot/backend/audit";
import { sql, type Db } from "@aihot/backend/db";
import { composeDaily, composeMonthly, composeWeekly, preflightDaily } from "@aihot/backend/reports/compose";
import { dailyEditionKey, isValidDate, isoWeekRange, monthRange } from "@aihot/contracts/time";
import type { LocalPublicationEditions } from "@aihot/contracts/admin";
import { EDITION_TIMES } from "@aihot/site";
import { z } from "zod";

const repairSchema = z.object({
  kind: z.enum(["daily", "weekly", "monthly"]),
  key: z.string().min(7).max(10),
  revision: z.number().int().positive(),
  holdVersion: z.string().regex(/^[0-9a-f]{32}$/),
  reason: z.string().trim().min(1).max(500),
});

type Held = LocalPublicationEditions["held"][number];
const correction = (db: Db) => db`c.status='failed' AND EXISTS (
  SELECT 1 FROM jsonb_array_elements_text(c.failed_reasons) AS f(reason)
  WHERE f.reason LIKE '%: factual_correction_requires_regeneration'
)`;
const holdFingerprint = (db: Db) => db`md5(c.checked_at::text || c.failed_reasons::text)`;

export async function heldEditions() {
  const rows = await sql<(Omit<Held, "checkedAt"> & { checkedAt: Date })[]>`
    SELECT r.kind, r.key, r.revision, ${holdFingerprint(sql)} AS "holdVersion", c.checked_at AS "checkedAt", c.failed_reasons AS "failedReasons"
    FROM reports r JOIN report_checks c USING (kind,key)
    WHERE r.window_end <= now() AND ${correction(sql)}
    ORDER BY CASE r.kind WHEN 'daily' THEN 0 WHEN 'weekly' THEN 1 ELSE 2 END, r.key DESC`;
  return rows.map(row => ({ ...row, checkedAt: row.checkedAt.toISOString() }));
}

export async function editionOverview(day?: string, now = new Date()): Promise<LocalPublicationEditions> {
  const key = day ?? dailyEditionKey(now, EDITION_TIMES.daily);
  if (!isValidDate(key)) throw Object.assign(new Error("请输入有效的日报日期。"), { statusCode: 400 });
  const [preflight, held] = await Promise.all([preflightDaily(key, now), heldEditions()]);
  return { preflight, held };
}

export async function repairEdition(input: unknown, actor: string, requestId?: string) {
  const { kind, key, revision, holdVersion, reason } = repairSchema.parse(input);
  const period = kind === "weekly" ? isoWeekRange(key) : kind === "monthly" ? monthRange(key) : null;
  if (!(kind === "daily" ? isValidDate(key) : period)) {
    throw Object.assign(new Error("刊期格式有误。"), { statusCode: 400 });
  }
  const assertHeld = async (db: Db) => {
    const [row] = await db<{ revision: number; version: string }[]>`
      SELECT r.revision, ${holdFingerprint(db)} AS version FROM reports r JOIN report_checks c USING (kind,key)
      WHERE r.kind=${kind} AND r.key=${key} AND r.window_end <= now() AND ${correction(db)}`;
    if (row?.revision !== revision || row.version !== holdVersion) throw new Conflict("刊期状态已变化，请刷新后再核对。");
    if (period) {
      const [days] = await db<{ blocked: boolean; version: string | null }[]>`
        SELECT coalesce(bool_or(${correction(db)}), false) AS blocked,
          string_agg(concat(r.key, ':', r.revision, ':', c.checked_at::text), '|' ORDER BY r.key) AS version
        FROM reports r LEFT JOIN report_checks c USING (kind,key)
        WHERE r.kind='daily' AND r.key BETWEEN ${period.start} AND ${period.end}`;
      if (days?.blocked) throw new Conflict("请先恢复该时段待更正的日报。");
      return days?.version ?? null;
    }
    return null;
  };
  const inputVersion = await assertHeld(sql);
  const beforeSave = async (db: Db) => {
    // Recheck after the publication lock, then save the audit and restored edition together.
    if (await assertHeld(db) !== inputVersion) throw new Conflict("本期引用的日报已变化，请刷新后再核对。");
    await audit(actor, "report.repair", `report:${kind}:${key}`, reason, { revision, holdVersion }, { revision: revision + 1 }, { db, requestId });
  };
  const repaired = kind === "daily" ? await composeDaily(key, reason, { beforeSave })
    : kind === "weekly" ? await composeWeekly(key, reason, { writeOverview: false, beforeSave })
    : await composeMonthly(key, reason, { writeOverview: false, beforeSave });
  if (!repaired) throw new Conflict("本期暂无可恢复的日报内容。");
  return { kind, ...repaired };
}
