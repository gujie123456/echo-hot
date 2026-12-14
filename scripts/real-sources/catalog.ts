// Run via run.py. This private catalogue reads the metadata collected by the normal source pipeline.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { createSource } from "@aihot/backend/admin/sources";
import { sql, closeDb } from "@aihot/backend/db";
import { installModules, sourceAccessCondition } from "@aihot/backend/modules";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { assertSupportedConfig } from "@aihot/backend/sources/config-keys";
import { collectSource } from "@aihot/backend/sources/collect";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { getPermission, updatePermission } from "../../modules/source-permissions/permissions.ts";

const https = z.url().refine(value => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password;
});
const Manifest = z.array(z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{2,79}$/), name: z.string().min(1), kind: z.enum(["rss", "json_list", "web_list"]),
  config: z.record(z.string(), z.unknown()), evidenceUrls: z.array(https).nonempty(), evidenceNote: z.string().min(1),
  attribution: z.string().min(1), reviewedAt: z.iso.datetime({ offset: true }), reviewUntil: z.iso.datetime({ offset: true }),
  intervalMinutes: z.number().int().min(60).max(1440), dateMeaning: z.enum(["published", "updated", "unknown"]),
}).strict());
type Entry = z.infer<typeof Manifest>[number];

const dir = path.resolve(import.meta.dirname, "../../.data/real-sources");
const mode = process.argv[2];
const db = new URL(process.env.DATABASE_URL!);
assert(db.hostname === "127.0.0.1" && db.pathname === "/echo_source_pilot" && db.username === "echo_source_pilot");
assert((mode === "status" || mode === "collect") && process.env.MODEL_CALLS_ENABLED === "false");
installModules(SERVER_MODULES);
const manifest = Manifest.parse(JSON.parse(readFileSync(new URL("./sources.json", import.meta.url), "utf8")));
assert.equal(new Set(manifest.map(entry => entry.id)).size, manifest.length, "Duplicate source id");

function endpoint(entry: Entry): string {
  return https.parse(entry.kind === "rss" ? entry.config.feedUrl : entry.config.url);
}
function evidence(entry: Entry): string {
  return [entry.evidenceNote, entry.attribution, ...entry.evidenceUrls, "仅限登记的公开端点与必要元数据；本地复核截止 " + entry.reviewUntil].join("\n");
}

// A failed collectSource run can request a retry sooner than this pilot's reviewed frequency.
// Include the start of even an interrupted attempt. Both the launcher and catalogue use this value.
const nextAllowed = sql`greatest(s.next_fetch_at, s.last_fetch_at + make_interval(mins => s.interval_minutes),
  (SELECT max(fr.started_at) FROM fetch_runs fr WHERE fr.source_id=s.id) + make_interval(mins => s.interval_minutes))`;

async function register(entry: Entry) {
  const endpointUrl = endpoint(entry);
  assertSupportedConfig(entry.kind, entry.config);
  assert(!(entry.kind === "json_list" && entry.dateMeaning !== "published" && entry.config.publishedAtPath),
    "发布时间只能使用原站明确的首次发布字段");
  assert(!entry.config.detail && !entry.config.fetchPublicContent && !entry.config.headers && !entry.config.bodyJson && !entry.config.method,
    "试点只接受无鉴权的列表 GET，不读取详情、图片或付费代理");
  assert(!/^https:\/\/r\.jina\.ai\//i.test(endpointUrl), "试点不使用付费代理");
  const lookup = () => sql`SELECT s.kind,s.config,s.enabled,s.interval_minutes,s.participation_mode,s.site_fulltext,s.syndicate_fulltext,
    ${nextAllowed} AS next_fetch_at FROM sources s WHERE s.id=${entry.id}`;
  let [source] = await lookup();
  if (!source) {
    await createSource({ id: entry.id, name: entry.name, kind: entry.kind, config: entry.config, tier: "T1",
      participation_mode: "isolated", interval_minutes: entry.intervalMinutes, site_fulltext: false, syndicate_fulltext: false }, "local-source-pilot");
    [source] = await lookup();
  }
  assert(source, `同一端点已存在于另一个信源记录，停止采集 ${entry.id}`);
  assert(source.kind === entry.kind && !source.site_fulltext && !source.syndicate_fulltext &&
    source.participation_mode === "isolated" && source.interval_minutes === entry.intervalMinutes,
    `信源配置与已审清单不一致：${entry.id}`);
  assert.deepEqual(source.config, entry.config, `信源端点或提取规则与审核记录不一致：${entry.id}`);
  const permission = await getPermission(entry.id);
  assert(permission);
  const now = Date.now();
  if (Date.parse(entry.reviewedAt) > now || now >= Date.parse(entry.reviewUntil)) return "复核日期不在有效范围内";
  // A newly dated review can update our previous collect-only grant. An operator's
  // revocation, restriction, or independent review is never overwritten here.
  const reviewedAgain = permission.state === "approved" && permission.reviewedBy === "local-source-pilot" &&
    permission.capabilities.length === 1 && permission.capabilities[0] === "collect" && permission.reviewedAt &&
    Date.parse(entry.reviewedAt) > Date.parse(permission.reviewedAt);
  if (permission.revision === 0 || reviewedAgain) {
    await updatePermission(entry.id, {expectedRevision: permission.revision, state: "approved", capabilities: ["collect"],
      evidence: evidence(entry), validFrom: entry.reviewedAt, expiresAt: entry.reviewUntil, bodyRetentionDays: null,
      reason: "按已核实原站使用条件记录元数据试点的内部复核期限"}, "local-source-pilot");
  } else if (permission.state !== "approved" || permission.evidence !== evidence(entry) ||
             permission.capabilities.length !== 1 || permission.capabilities[0] !== "collect" ||
             !permission.validFrom || Date.parse(permission.validFrom) > now ||
             !permission.expiresAt || Date.parse(permission.expiresAt) <= now) {
    return "权限已变更，保留台账原状并等待复核";
  }
  if (!source.enabled) return "已暂停";
  if (source.next_fetch_at && new Date(source.next_fetch_at).getTime() > now) return "尚未到允许的下次抓取时间";
  return null;
}

async function exportCatalog() {
  const ids = manifest.map(source => source.id);
  const rows = await sql`SELECT s.id,s.kind,s.config,s.interval_minutes,s.participation_mode,s.site_fulltext,s.syndicate_fulltext,s.last_fetch_at,s.last_ok_at,
    ${nextAllowed} AS next_fetch_at,s.last_error,s.enabled,p.state,p.capabilities,p.valid_from,p.expires_at,p.evidence
    FROM sources s LEFT JOIN source_permissions p ON p.source_id=s.id WHERE s.id=ANY(${ids}::text[])`;
  const sources = manifest.map(entry => {
    const row = rows.find(r => r.id === entry.id);
    let state = row?.state ?? "pending";
    if (row && state === "approved") {
      if (!row.expires_at || row.expires_at.getTime() <= Date.now() || Date.parse(entry.reviewUntil) <= Date.now()) state = "expired";
      else if (!row.valid_from || row.valid_from.getTime() > Date.now()) state = "pending";
      else if (!row.enabled) state = "paused";
      else if (row.evidence !== evidence(entry) || row.capabilities?.length !== 1 || row.capabilities[0] !== "collect" ||
               row.kind !== entry.kind || row.participation_mode !== "isolated" || row.site_fulltext || row.syndicate_fulltext ||
               row.interval_minutes !== entry.intervalMinutes || !isDeepStrictEqual(row.config, entry.config)) state = "pending_review";
    }
    return {id:entry.id,name:entry.name,kind:entry.kind,endpoint:endpoint(entry),attribution:entry.attribution,
      evidenceUrls:entry.evidenceUrls,evidenceNote:entry.evidenceNote,reviewedAt:entry.reviewedAt,reviewUntil:entry.reviewUntil,
      permissionState:state,enabled:row?.enabled ?? false,capabilities:row?.capabilities ?? [],intervalMinutes:entry.intervalMinutes,
      lastFetchAt:row?.last_fetch_at ?? null,lastSuccessAt:row?.last_ok_at ?? null,nextFetchAt:row?.next_fetch_at ?? null,
      lastError:row?.last_error ?? null,itemCount:0};
  });
  const activeIds = sources.filter(source=>source.permissionState === "approved").map(source=>source.id);
  const articles = await sql`SELECT a.id,a.source_id AS "sourceId",a.title,a.url,
    a.published_at AS "publishedAt",a.source_updated_at AS "sourceUpdatedAt",a.discovered_at AS "collectedAt"
    FROM articles a JOIN sources s ON s.id=a.source_id
    WHERE s.enabled AND a.source_id=ANY(${activeIds}::text[]) AND ${sourceAccessCondition(sql`a.source_id`, "collect")}
    ORDER BY coalesce(a.source_updated_at,a.published_at,a.discovered_at) DESC, a.id`;
  for (const source of sources) source.itemCount = articles.filter(article => article.sourceId === source.id).length;
  const result = {schemaVersion:1,generatedAt:new Date().toISOString(),sources,articles};
  const [checks] = await sql`SELECT
    (SELECT count(*) FROM fetch_runs) AS "fetchRuns",
    (SELECT count(*) FROM articles) AS "storedArticles",
    (SELECT count(*) FROM articles WHERE body_text IS NOT NULL OR body_html IS NOT NULL OR excerpt IS NOT NULL
      OR raw IS NOT NULL OR x_post IS NOT NULL OR jsonb_array_length(media)>0) AS "articlesWithRestrictedContent",
    (SELECT count(*) FROM analyses) AS analyses, (SELECT count(*) FROM receipts) AS receipts,
    (SELECT count(*) FROM publications) AS publications`;
  for (const [name, value] of [["catalog.json", result], ["diagnostics.json", checks]] as const) {
    const file = path.join(dir, name);
    writeFileSync(file + ".new", JSON.stringify(value, null, 2) + "\n");
    renameSync(file + ".new", file);
  }
  console.log(`来源 ${sources.length} 个，仍有有效采集许可的条目 ${articles.length} 条。`);
}

try {
  if (mode === "collect") {
    assert.equal(process.env.COLLECT_ENABLED, "true");
    for (const entry of manifest) {
      try {
        const reason = await register(entry);
        if (reason) { console.log(entry.id, reason); continue; }
        const result = await collectSource(entry.id);
        console.log(JSON.stringify(result));
        if (result.status === "failed") process.exitCode = 1;
      } catch (error) { console.error(entry.id, String(error)); process.exitCode = 1; }
    }
  }
  await exportCatalog();
} finally { await stopBoss(); await closeDb(); }
