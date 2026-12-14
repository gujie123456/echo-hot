// A local timer works on the already registered catalogue; registration and recovery are operator actions.
import assert from "node:assert/strict";
import { sql, closeDb } from "@aihot/backend/db";
import { installModules, sourceAccessCondition } from "@aihot/backend/modules";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { ensureQueue, getBoss, QUEUES, stopBoss, type JobData } from "@aihot/backend/jobs/queue";
import { collectSource, type CollectResult } from "@aihot/backend/sources/collect";
import { composeDaily, composeMonthly, composeWeekly, dueDaily, dueReportKeys } from "@aihot/backend/reports/compose";
import { reportReaderTime } from "@aihot/backend/reports/edition";
import { reportQualityCondition } from "@aihot/backend/reports/quality";
import { listedCondition } from "@aihot/backend/publication/scope";
import { addDays, beijingAt, isoWeekRange, monthRange } from "@aihot/contracts/time";
import { EDITION_TIMES } from "@aihot/site";
import { computeHotRanking, HEAT_WINDOW_HOURS } from "@aihot/backend/events/hot";
import { digestReports, digestInputsHash } from "@aihot/backend/publication/story-evidence";
import { publicSources } from "./catalog.ts";

const catalogue = publicSources.map(source => source.id);
const eligibleSource = () => sql`s.enabled AND s.participation_mode = 'editorial' AND s.id = ANY(${catalogue}::text[])`;
const pendingArticle = () => sql`(a.processing_state = 'new' OR
  (a.processing_state = 'analyzed' AND a.grouping_status = 'pending' AND EXISTS
    (SELECT 1 FROM analyses an WHERE an.article_id=a.id AND an.input_revision=a.revision AND an.relevance='pass')))`;

async function windowWork(start: Date, end: Date) {
  const [work] = await sql<{ waiting: boolean; failed: boolean }[]>`
    SELECT coalesce(bool_or(${pendingArticle()}), false) AS waiting,
           coalesce(bool_or(a.processing_state = 'failed' OR (a.processing_state = 'analyzed' AND a.grouping_status = 'failed')), false) AS failed
    FROM articles a JOIN sources s ON s.id=a.source_id
    WHERE ${eligibleSource()} AND ${sourceAccessCondition(sql`s.id`, "send_model")}
      AND ${sourceAccessCondition(sql`s.id`, "publish_summary")}
      AND NOT a.backfill AND a.timeline_at >= ${start} AND a.timeline_at < ${end}`;
  return work!;
}

export async function dueSources() {
  const rows = await sql<{ id: string }[]>`SELECT s.id FROM sources s WHERE ${eligibleSource()}
    AND ${sourceAccessCondition(sql`s.id`, "collect")} AND (s.next_fetch_at IS NULL OR s.next_fetch_at <= now())
    ORDER BY s.next_fetch_at NULLS FIRST, s.id`;
  return rows.map(row => row.id);
}

export async function collectScheduledSources() {
  const queue = QUEUES.fetchSource;
  await ensureQueue(queue);
  const boss = await getBoss();
  const due = new Set(await dueSources());
  const runs = new Map<string, CollectResult>();

  // No general worker supervises this database. The local lifecycle lock rules out another active
  // timer. Settle expired manual claims without retrying an external request after interruption.
  const interrupted = await sql<{ id: string; sourceId: string }[]>`
    SELECT j.id, j.data->>'sourceId' AS "sourceId" FROM pgboss.job j
    WHERE j.name=${queue} AND j.state='active' AND j.started_on + make_interval(secs => j.expire_seconds) <= now()
      AND j.data->'force' = 'true'::jsonb AND j.data->>'sourceId' = ANY(${catalogue}::text[])
      AND EXISTS (SELECT 1 FROM audit_log a WHERE a.action='source.fetch'
        AND a.subject='source:' || (j.data->>'sourceId') AND a.after->>'jobId'=j.id::text)`;
  for (const { id, sourceId } of interrupted) {
    await boss.fail(queue, id, { sourceId, status: "failed", reason: "interrupted" });
    due.delete(sourceId);
  }

  async function read(id: string) {
    const prior = runs.get(id);
    if (prior) return prior;
    // Manual collection bypasses the schedule, while respecting normal pause, cache and source permissions.
    let result: CollectResult;
    try { result = await collectSource(id); }
    catch (error) { result = { sourceId: id, status: "failed", found: 0, created: 0, revised: 0, error: (error as Error).message }; }
    runs.set(id, result);
    return result;
  }

  // Claim one at a time so an earlier source's requests do not consume the next job's duration.
  // A typical queue has at most a manual request and an automatic request per catalogue source.
  for (let index = 0; index < catalogue.length * 2; index++) {
    const [job] = await boss.fetch<JobData[typeof queue]>(queue);
    if (!job) break;
    const { sourceId, force } = job.data;
    if (force === true) {
      const [audit] = await sql`SELECT 1 FROM audit_log WHERE action='source.fetch'
        AND subject=${`source:${sourceId}`} AND after->>'jobId'=${job.id} LIMIT 1`;
      if (!audit) {
        await boss.fail(queue, job.id, { sourceId, status: "failed", reason: "unaudited" });
        continue;
      }
    }
    const [allowed] = await sql`SELECT 1 FROM sources s WHERE s.id=${sourceId} AND ${eligibleSource()}
      AND ${sourceAccessCondition(sql`s.id`, "collect")}`;
    if (!allowed || (force !== true && !due.has(sourceId) && !runs.has(sourceId))) {
      await boss.complete(queue, job.id, { sourceId, status: "skipped", reason: allowed ? "schedule_unchanged" : "not_eligible" });
      continue;
    }
    const { status, found, created, revised } = await read(sourceId);
    const outcome = { sourceId, status, found, created, revised, ...(status === "skipped" ? { reason: "not_eligible" } : {}) };
    if (status === "failed") await boss.fail(queue, job.id, outcome);
    else await boss.complete(queue, job.id, outcome);
  }
  for (const id of due) await read(id);
  return [...runs.values()];
}

export async function modelPlan() {
  const rows = await sql<{ id: string }[]>`SELECT a.id FROM articles a JOIN sources s ON s.id=a.source_id
    WHERE ${eligibleSource()} AND ${sourceAccessCondition(sql`s.id`, "send_model")}
      AND ${pendingArticle()} AND (a.processing_retry_at IS NULL OR a.processing_retry_at <= now())
    ORDER BY a.backfill, a.timeline_at DESC, a.id`;
  const ids = new Set(rows.map(row => row.id));
  // A previous short batch may have stopped after grouping and before writing the digest.
  // Compare the same evidence as the normal writer, so an unchanged story never wakes the GPU.
  const stories = await sql<{ id: number; digest: string | null; inputs_hash: string | null }[]>`
    SELECT s.id, s.digest, (SELECT d.inputs_hash FROM story_digests d WHERE d.story_id=s.id ORDER BY version DESC LIMIT 1) AS inputs_hash
    FROM stories s WHERE s.merged_into IS NULL
      AND s.latest_at >= now() - make_interval(hours => ${HEAT_WINDOW_HOURS})`;
  const evidence = Map.groupBy(await digestReports(sql, stories.map(s => s.id)), report => report.story_id);
  const dirty = stories.flatMap(story => {
    const reports = evidence.get(story.id) ?? [];
    return reports.length && (!story.digest || story.inputs_hash !== digestInputsHash(reports)) ? [reports[0]!.id] : [];
  });
  if (dirty.length) {
    const allowed = await sql<{ id: string }[]>`SELECT a.id FROM articles a JOIN sources s ON s.id=a.source_id
      WHERE a.id = ANY(${dirty}::text[]) AND ${eligibleSource()} AND ${sourceAccessCondition(sql`s.id`, "send_model")}`;
    for (const row of allowed) ids.add(row.id);
  }
  const [tariff] = await sql`SELECT 1 FROM echo_model_tariffs WHERE service='llm' AND model='qwen2.5-7b-instruct-q4_k_m'
    AND valid_from <= now() AND expires_at > now()`;
  return { ids: [...ids], currentPrice: !!tariff };
}

export async function dueDailies(now = new Date()) {
  const due = dueDaily(now);
  // A delayed first issue can be recovered after a later cutoff. Dates without candidate material
  // need not be regenerated on every wake; the current issue still records its own quality outcome.
  const candidates = await sql<{ key: string }[]>`
    WITH arrivals AS (
      SELECT a.timeline_at AS at FROM articles a JOIN sources s ON a.source_id=s.id WHERE NOT a.backfill AND ${eligibleSource()}
      UNION ALL
      SELECT ${reportReaderTime()} FROM publications p JOIN sources s ON p.source_id=s.id
      WHERE ${eligibleSource()} AND ${listedCondition(now)} AND p.selected AND NOT p.backfill
    ), days AS (
      SELECT DISTINCT ((timezone('Asia/Shanghai', at) - (${EDITION_TIMES.daily}::time - time '00:00'))::date + 1)::text AS key
      FROM arrivals
      UNION SELECT ${due}::text
    )
    SELECT key FROM days WHERE key <= ${due} AND NOT EXISTS
      (SELECT 1 FROM reports WHERE kind='daily' AND reports.key=days.key) ORDER BY key`;
  const issued: string[] = [], waiting: string[] = [], refused: { day: string; reason: string }[] = [];
  const candidatesThisRun = [...candidates.filter(row => row.key !== due).slice(-7), ...candidates.filter(row => row.key === due)];
  for (const { key: day } of candidatesThisRun) {
    const end = beijingAt(day, EDITION_TIMES.daily), start = beijingAt(addDays(day, -1), EDITION_TIMES.daily);
    const work = await windowWork(start, end);
    // Work that can still finish waits. A terminal failure must not turn a partially judged window into a quiet issue.
    if (work.waiting) { waiting.push(day); continue; }
    try { await composeDaily(day, undefined, { requireHeadline: work.failed }); issued.push(day); }
    catch (error) { refused.push({ day, reason: (error as Error).message }); }
  }
  return { due, issued, waiting, refused };
}

async function duePeriod(kind: "weekly" | "monthly", now: Date) {
  const { due, keys } = await dueReportKeys(kind, now, { fromDailies: true });
  const issued: string[] = [], waiting: string[] = [], quiet: string[] = [], refused: { key: string; reason: string }[] = [];
  const rangeOf = kind === "weekly" ? isoWeekRange : monthRange;
  const compose = kind === "weekly" ? composeWeekly : composeMonthly;
  for (const key of keys) {
    const range = rangeOf(key)!;
    const start = beijingAt(addDays(range.start, -1), EDITION_TIMES.daily);
    const end = beijingAt(range.end, EDITION_TIMES.daily);
    const work = await windowWork(start, end);
    const [held] = await sql`SELECT 1 FROM reports r WHERE r.kind='daily' AND r.key BETWEEN ${range.start} AND ${range.end}
      AND NOT (${reportQualityCondition("r")}) LIMIT 1`;
    // A first period edition must not freeze while any of its daily inputs are still being reviewed or repaired.
    if (work.waiting || held) { waiting.push(key); continue; }
    try {
      const edition = await compose(key, undefined, { writeOverview: false });
      (edition ? issued : quiet).push(key);
    } catch (error) { refused.push({ key, reason: (error as Error).message }); }
  }
  return { due, issued, waiting, quiet, refused };
}

export async function duePeriods(now = new Date()) {
  return { weekly: await duePeriod("weekly", now), monthly: await duePeriod("monthly", now) };
}

if (import.meta.main) {
  installModules(SERVER_MODULES);
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/echo_formal_publication");
  assert.equal(process.env.AIHOT_ENVIRONMENT, "local-formal");
  assert.equal(process.env.MODEL_CALLS_ENABLED, "false");
  try {
    const stage = process.argv[2];
    let result;
    if (stage === "collect") {
      assert.equal(process.env.COLLECT_ENABLED, "true");
      result = await collectScheduledSources();
    } else if (stage === "plan") result = await modelPlan();
    else if (stage === "editions") result = await dueDailies();
    else if (stage === "periods") result = await duePeriods();
    else {
      assert.equal(stage, "hot");
      result = await computeHotRanking();
    }
    console.log("cycle-result", JSON.stringify(result));
  } finally { await stopBoss(); await closeDb(); }
}
