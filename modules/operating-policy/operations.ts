import { readdir, lstat, unlink } from "node:fs/promises";
import path from "node:path";
import { config } from "@aihot/backend/config";
import { pruneAuditLog, redactAuditPayload } from "@aihot/backend/audit";
import { sql } from "@aihot/backend/db";
import type { Finding } from "@aihot/backend/notify/feishu";
import { backupConfigured } from "@aihot/backend/operations/backup";
import { removeReceiptResponses, retainReceiptDiagnostics } from "@aihot/backend/providers/receipts";
import { budgetUsage } from "./budget.ts";
import { POLICY, yuan } from "./policy.ts";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

export async function operatingFindings(now: number): Promise<Finding[]> {
  const findings: Finding[] = [];
  const [stop] = await sql`SELECT value,updated_at FROM settings WHERE key='echo.operating-policy.stop'`;
  const usage = await budgetUsage(sql, new Date(now));
  if (stop) findings.push({ key: "echo:budget-stop", level: "now", owner: "only", title: "人民币预算已停止新付费请求", detail: JSON.stringify(stop.value), since: stop.updated_at,
    impact: `本日模型预留及实账 ¥${yuan(usage.day)}；本月 ¥${yuan(usage.month)}。`, heals: "不自动解锁；未知账单跨日跨月继续占用。", action: "先核验价格和账单，再在经营策略后台人工解锁；不能绕过限额。" });
  if (usage.infrastructure > POLICY.infrastructureMonthMicros || usage.total > POLICY.totalMonthMicros) findings.push({ key: "echo:infrastructure-overrun", level: "now", owner: "only", title: "基础设施或总账超出批准上限", action: "核对供应商账单并在供应商侧停用超额资源。应用不能撤销已发生的外部费用。" });

  // Site policy for a small approved source pool: one failing source matters; no fifty-source gate.
  if (process.env.COLLECT_ENABLED === "true") {
    const sources = await sql<{ id: string; name: string; fail_count: number; last_ok_at: Date | null; created_at: Date; interval_minutes: number; failed: number; total: number }[]>`
      SELECT s.id,s.name,s.fail_count,s.last_ok_at,s.created_at,s.interval_minutes,
             count(f.id) FILTER(WHERE f.status='failed')::int AS failed,count(f.id)::int AS total
      FROM sources s LEFT JOIN fetch_runs f ON f.source_id=s.id AND f.started_at >= ${new Date(now - POLICY.sourceFailureWindowHours * HOUR)} AND f.status IN ('ok','failed')
      WHERE s.enabled GROUP BY s.id`;
    for (const source of sources) {
      const quietSince = source.last_ok_at ?? source.created_at;
      const quiet = now - quietSince.getTime() >= Math.max(POLICY.sourceQuietHours * HOUR, source.interval_minutes * 2 * 60_000);
      const repeated = source.fail_count >= POLICY.sourceConsecutiveFailures;
      const highRatio = source.total >= POLICY.sourceFailureMinimum && source.failed / source.total >= POLICY.sourceFailureRatio;
      if (quiet || repeated || highRatio) findings.push({ key: `echo:source:${source.id}`, level: "today", title: `信源「${source.name}」需检查`, since: quietSince,
        impact: "该来源的新消息可能缺失。", detail: `连续失败 ${source.fail_count}；最近6小时 ${source.failed}/${source.total} 失败。`,
        action: "检查授权有效期、访问规则与本地采集记录；不得为恢复采集绕过权限。" });
    }
  }

  const [backup] = await sql`SELECT value FROM settings WHERE key='backup.last'`;
  const value = backup?.value as { at?: string; uploaded?: boolean } | undefined;
  const backupAge = value?.at ? now - new Date(value.at).getTime() : Infinity;
  if (!backupConfigured() || value?.uploaded !== true || !Number.isFinite(backupAge) || backupAge < 0 || backupAge >= POLICY.backupHours * HOUR) findings.push({ key: "echo:backup-rpo", level: "today", owner: "only", title: "独立对象备份未满足24小时恢复点", action: "配置独立存储、加密与生命周期；确认上传成功且最新备份不超过24小时。仅本地副本不算达标。" });
  const [drill] = await sql`SELECT value FROM settings WHERE key='echo.restore-drill.last'`;
  const drillValue = drill?.value as { completedAt?: string; durationMinutes?: number; evidence?: string } | undefined;
  const drillAge = drillValue?.completedAt ? now - new Date(drillValue.completedAt).getTime() : Infinity;
  const drillMinutes = Number(drillValue?.durationMinutes);
  if (typeof drillValue?.evidence !== "string" || !drillValue.evidence.trim() || typeof drillValue.durationMinutes !== "number" || !Number.isFinite(drillAge) || drillAge < 0 || drillAge >= POLICY.restoreDrillDays * DAY || !Number.isFinite(drillMinutes) || drillMinutes <= 0 || drillMinutes > 240) findings.push({ key: "echo:restore-drill", level: "today", owner: "only", title: "月度实际恢复演练尚未达标", action: "在隔离库实际恢复并验证数据/附件，记录用时与证据；目标4小时内，不能用备份成功替代恢复演练。" });
  return findings;
}

async function deleteScreenshot(name: string): Promise<boolean> {
  if (!/^[\w.-]+$/.test(name)) throw new Error("Unsafe feedback screenshot name");
  const root = path.resolve(config.dataDir, "feedback-screenshots");
  const target = path.resolve(root, name);
  if (target === root || !target.startsWith(`${root}${path.sep}`)) throw new Error("Screenshot path escapes its retention directory");
  try { await unlink(target); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

export async function retainOperatingData(now: Date): Promise<Record<string, unknown>> {
  const feedbackBefore = new Date(now.getTime() - POLICY.feedbackDays * DAY);
  const feedback = await sql<{ id: number; screenshot_key: string | null }[]>`SELECT id,screenshot_key FROM feedback WHERE created_at < ${feedbackBefore} AND (email IS NOT NULL OR page_url IS NOT NULL OR screenshot_key IS NOT NULL OR content <> '（保留期已满）' OR note IS NOT NULL OR idea IS NOT NULL)`;
  let screenshots = 0;
  for (const row of feedback) {
    if (row.screenshot_key?.startsWith("local:")) screenshots += Number(await deleteScreenshot(row.screenshot_key.slice(6)));
    await sql.begin(async tx => {
      await tx`UPDATE feedback SET content='（保留期已满）',email=NULL,page_url=NULL,screenshot_key=NULL,note=NULL,idea=NULL,updated_at=${now} WHERE id=${row.id}`;
      // Handling metadata survives, not copies of the sender's free-form contact data.
      await redactAuditPayload(`feedback:${row.id}`, "反馈材料已按30天策略清理", { db: tx });
    });
  }
  // Also remove orphan uploads, independently of forwarding configuration.
  const directory = path.resolve(config.dataDir, "feedback-screenshots");
  const entries = await readdir(directory).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
  for (const name of entries) {
    if (!/^[\w.-]+$/.test(name)) continue;
    const info = await lstat(path.join(directory, name));
    if (!info.isDirectory() && info.mtime < feedbackBefore) screenshots += Number(await deleteScreenshot(name));
  }
  const rawBefore = new Date(now.getTime() - POLICY.successLogDays * DAY);
  const failedBefore = new Date(now.getTime() - POLICY.failureLogDays * DAY);
  const receipts = await sql<{ id: number }[]>`SELECT id FROM receipts WHERE response IS NOT NULL AND response_removed_at IS NULL AND status <> 'pending'
    AND ((status IN ('received','completed') AND created_at < ${rawBefore}) OR (status NOT IN ('received','completed') AND created_at < ${failedBefore}))`;
  const rawResponses = await removeReceiptResponses(receipts.map(row => row.id), sql, now);
  // Error strings and fetch details are logs, not financial metadata. Billing identities and
  // attempt status/amount remain, but they must not become an indefinite raw-material archive.
  await retainReceiptDiagnostics({ successBefore: rawBefore, failedBefore });
  const fetchRuns = await sql`DELETE FROM fetch_runs WHERE status <> 'running' AND started_at < ${rawBefore}
    AND (status <> 'failed' OR started_at < ${failedBefore})`;
  const auditRows = await pruneAuditLog(new Date(now.getTime() - POLICY.auditDays * DAY));
  return { feedback: feedback.length, screenshots, rawResponses, fetchRuns: fetchRuns.count, audit: auditRows, note: "账单、尝试和保守预留未删除；源许可可要求比30/90天更短的原始内容保留。" };
}
