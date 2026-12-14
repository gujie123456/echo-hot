import assert from "node:assert/strict";
import { rename, writeFile } from "node:fs/promises";
import { sql, closeDb } from "@aihot/backend/db";
import { installModules } from "@aihot/backend/modules";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { collectSource } from "@aihot/backend/sources/collect";
import { processArticle } from "@aihot/backend/jobs/content";
import { groupArticle } from "@aihot/backend/events/group";
import { composeStoryDigest } from "@aihot/backend/events/digest";
import { chatJson, MODELS } from "@aihot/backend/providers/llm";
import { completeReceipt } from "@aihot/backend/providers/receipts";
import { z } from "zod";
import { composeDaily, preflightDaily } from "@aihot/backend/reports/compose";
import { beijingDate, beijingAt, addDays, dailyEditionKey, isValidDate } from "@aihot/contracts/time";
import { EDITION_TIMES } from "@aihot/site";
import { registerPublicSources, publicSources } from "./catalog.ts";
import { saveTariff, budgetUsage } from "../../modules/operating-policy/budget.ts";
import { heldEditions, repairEdition } from "../../modules/local-publication/reports.ts";

installModules(SERVER_MODULES);
assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/echo_formal_publication");
assert.equal(process.env.AIHOT_ENVIRONMENT, "local-formal");
assert.equal(new URL(process.env.LLM_BASE_URL!).hostname, "127.0.0.1");
assert.equal(process.env.FEISHU_CONTENT_PUSH_ENABLED, "false");

async function snapshot() {
  const state = {
    checkedAt: new Date().toISOString(),
    sources: await sql`SELECT s.id, s.name, s.enabled, s.last_fetch_at, s.last_ok_at, s.next_fetch_at, s.fail_count,
      p.state, p.revision, p.expires_at, p.capabilities FROM sources s
      LEFT JOIN source_permissions p ON p.source_id = s.id ORDER BY s.id`,
    articles: await sql`SELECT id, source_id, title, url, published_at, publication_time, backfill,
      backfill_reason, processing_state, processing_error, processing_retry_at, revision, grouping_status, grouping_error
      FROM articles ORDER BY published_at DESC NULLS LAST`,
    publications: await sql`SELECT article_id, title, score, selected, visibility, url, published_at, backfill
      FROM publications ORDER BY published_at DESC NULLS LAST`,
    receipts: await sql`SELECT purpose, status, count(*)::int AS n FROM receipts GROUP BY purpose, status ORDER BY purpose, status`,
    receiptLedger: await sql`SELECT id, logical_key, purpose, model, status, usage, request->>'maxTokens' AS max_tokens,
      response->'choices'->0->>'finish_reason' AS finish_reason FROM receipts ORDER BY id`,
    pricing: await sql`SELECT service, model, revision, context_tokens, output_tokens, expires_at FROM echo_model_tariffs ORDER BY service, model`,
    reports: await sql`SELECT kind, key, origin, generated_at FROM reports ORDER BY key`,
    checks: await sql`SELECT kind, key, status, failed_reasons FROM report_checks ORDER BY key`,
    stories: await sql`SELECT id, title, digest_updated_at, version FROM stories WHERE merged_into IS NULL ORDER BY id`,
    budget: await budgetUsage(),
  };
  const file = new URL("../../.data/formal-publication/latest-state.json", import.meta.url);
  await writeFile(new URL(file.href + ".tmp"), JSON.stringify(state, null, 2));
  await rename(new URL(file.href + ".tmp"), file);
  return state;
}

async function groupPending(deadline: number, articleIds?: string[]) {
  const rows = await sql`SELECT a.id FROM articles a JOIN sources s ON s.id = a.source_id
    WHERE a.processing_state = 'analyzed' AND a.grouping_status = 'pending' AND s.participation_mode = 'editorial'
      ${articleIds ? sql`AND a.id IN ${sql(articleIds)}` : sql``}
      AND EXISTS (SELECT 1 FROM analyses an WHERE an.article_id = a.id AND an.input_revision = a.revision AND an.relevance = 'pass')
    ORDER BY a.published_at`;
  for (const row of rows) {
    if (Date.now() >= deadline) break;
    try {
      const result = await groupArticle(row.id);
      console.log("grouping", JSON.stringify({ id: row.id, ...result }));
    } catch (error) {
      console.log("grouping-incomplete", JSON.stringify({ id: row.id, reason: (error as Error).message }));
    }
  }
}

async function digestStories(deadline: number, articleIds?: string[]) {
  const rows = await sql`SELECT s.id FROM stories s WHERE s.merged_into IS NULL
    ${articleIds ? sql`AND EXISTS (SELECT 1 FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id
      WHERE f.story_id = s.id AND fa.article_id IN ${sql(articleIds)})` : sql``}
    ORDER BY s.id`;
  for (const row of rows) {
    if (Date.now() >= deadline) break;
    try {
      // Unchanged evidence reuses the existing digest and receipt inside this normal handler.
      console.log("digest", JSON.stringify({ id: row.id, ...await composeStoryDigest(row.id) }));
    } catch (error) {
      console.log("digest-incomplete", JSON.stringify({ id: row.id, reason: (error as Error).message }));
    }
  }
}

try {
  const action = process.argv[2];
  if (action === "analyze" || action === "check-model") {
    // The loopback GGUF service evaluates exactly one request at a time; long notices took 121 s on this GPU.
    MODELS.default!.singleSlotTimeoutMs = 240_000;
    const [tariff] = await sql`SELECT context_tokens, output_tokens FROM echo_model_tariffs
      WHERE service = 'llm' AND model = 'qwen2.5-7b-instruct-q4_k_m'`;
    assert(tariff?.context_tokens === 32768 && tariff?.output_tokens === 16384,
      "Local model capacity and registered bounds differ; review the existing tariff before analysis");
  }
  if (action === "register") {
    await registerPublicSources(process.argv.slice(3));
    const [old] = await sql`SELECT revision FROM echo_model_tariffs
      WHERE service = 'llm' AND model = 'qwen2.5-7b-instruct-q4_k_m'`;
    if (!old) await saveTariff({
      service: "llm", model: "qwen2.5-7b-instruct-q4_k_m", kind: "chat", currency: "CNY",
      contextTokens: 32768, outputTokens: 16384, inputMicrosPerMtok: 0, outputMicrosPerMtok: 0,
      perRequestMicros: 0, maxBatchItems: 1, coversAllCharges: true,
      validFrom: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      evidence: "Self-hosted existing Qwen2.5 7B GGUF through a loopback-only endpoint; actual local inference, zero external model billing.",
      reason: "Persistent isolated formal-publication verification; no external paid models", expectedRevision: 0,
    }, "local-formal-audit");
  } else if (action === "collect") {
    const requested = process.argv.slice(3);
    const ids = requested.length ? requested : publicSources.map(source => source.id);
    assert(ids.every(id => publicSources.some(source => source.id === id)), "Unknown source");
    for (const id of ids) console.log("collection", JSON.stringify({ id, ...await collectSource(id) }));
  } else if (action === "check-model") {
    const [article] = await sql`SELECT id, source_id, title, body_text, excerpt FROM articles
      ORDER BY published_at DESC NULLS LAST LIMIT 1`;
    assert(article, "Collect an authorized real article before this capacity check");
    const result = await chatJson({
      model: "default", purpose: "local_model_capacity_check", subject: `capacity:${article.id}`,
      sourceIds: [article.source_id], promptVersion: "local-formal-context-32768-v1",
      system: '仅依据提供的原文，用一句中文概括。输出 JSON：{"summary":"一句概括"}。不要增加原文没有的事实。',
      user: `${article.title}\n${(article.body_text || article.excerpt || "").slice(0, 1500)}`,
      schema: z.object({ summary: z.string().min(1).max(300) }), temperature: 0, maxTokens: 16384,
    });
    await completeReceipt(sql, result.receiptId);
    const [receipt] = await sql`SELECT id, status, request->>'maxTokens' AS max_tokens, usage,
      response->'choices'->0->>'finish_reason' AS finish_reason
      FROM receipts WHERE id = ${result.receiptId}`;
    console.log("model-capacity-check", JSON.stringify({ receipt, reused: result.reused, published: false }));
  } else if (action === "analyze") {
    const minutes = Number(process.env.ECHO_FORMAL_BATCH_MINUTES ?? 30);
    assert(Number.isInteger(minutes) && minutes >= 1 && minutes <= 60);
    const deadline = Date.now() + minutes * 60_000;
    const requested = process.argv.slice(3);
    const all = requested.length === 1 && requested[0] === "all";
    // A named run only processes that material and its events, including pending work on retry.
    const scope = requested.length && !all ? requested : undefined;
    await groupPending(deadline, scope);
    // A resumed batch observes settled state and normal retry times; it never requests a fresh sample.
    const rows = scope
      ? await sql`SELECT id, title FROM articles WHERE id IN ${sql(scope)} AND processing_state = 'new'
          AND (processing_retry_at IS NULL OR processing_retry_at <= now()) ORDER BY published_at DESC NULLS LAST`
      : await sql`SELECT id, title FROM articles WHERE processing_state = 'new'
          AND (processing_retry_at IS NULL OR processing_retry_at <= now())
          ORDER BY published_at DESC NULLS LAST LIMIT ${all ? null : 3}`;
    for (const row of rows) {
      if (Date.now() >= deadline) {
        console.log("analysis-paused", JSON.stringify({ reason: "batch time limit; resume with analyze all" }));
        break;
      }
      console.log("analysis-start", JSON.stringify({ id: row.id, title: row.title }));
      try {
        console.log("analysis", JSON.stringify({ id: row.id, title: row.title, ...await processArticle(row.id) }));
      } catch (error) {
        console.log("analysis-incomplete", JSON.stringify({ id: row.id, reason: (error as Error).message }));
      }
      await groupPending(deadline, scope);
      await snapshot();
    }
    await digestStories(deadline, scope);
    console.log("analysis-finished");
  } else if (action === "report") {
    let day = beijingDate(new Date());
    if (beijingAt(day, EDITION_TIMES.daily) > new Date()) day = addDays(day, -1);
    try {
      console.log("daily", JSON.stringify(await composeDaily(day)));
    } catch (error) {
      console.log("daily-not-published", JSON.stringify({ day, reason: (error as Error).message }));
    }
  } else if (action === "repair-report") {
    assert.equal(process.env.MODEL_CALLS_ENABLED, "false");
    const [kind, key, reason, ...extra] = process.argv.slice(3);
    if (!kind || !key || !reason?.trim() || extra.length) throw new Error("用法：repair-report <daily|weekly|monthly> <刊期> <更正原因>");
    const held = (await heldEditions()).find(row => row.kind === kind && row.key === key);
    if (!held) throw new Error("该刊期没有待恢复的事实更正。");
    console.log("report-repaired", JSON.stringify(await repairEdition({
      kind, key, reason, revision: held.revision, holdVersion: held.holdVersion,
    }, "local-formal-audit")));
  } else if (action === "preflight") {
    assert.equal(process.env.MODEL_CALLS_ENABLED, "false");
    assert.equal(process.env.COLLECT_ENABLED, "false");
    const [mode] = await sql`SHOW transaction_read_only`;
    assert.equal(mode?.transaction_read_only, "on");
    const now = new Date();
    const date = process.argv[3] ?? dailyEditionKey(now, EDITION_TIMES.daily);
    assert(process.argv.length <= 4 && isValidDate(date), "请输入有效的日报日期 YYYY-MM-DD");
    console.log(JSON.stringify(await preflightDaily(date, now)));
  } else {
    assert.equal(action, "status");
  }
  if (action !== "preflight") {
    const state = await snapshot();
    await writeFile(new URL(`../../.data/formal-publication/state-${Date.now()}.json`, import.meta.url), JSON.stringify(state, null, 2));
    const processing: Record<string, number> = {};
    for (const article of state.articles) processing[article.processing_state] = (processing[article.processing_state] ?? 0) + 1;
    console.log("state", JSON.stringify({ sources: state.sources.length, articles: state.articles.length, processing,
      publications: state.publications.length, receipts: state.receipts, reports: state.reports, budget: state.budget }));
  }
} finally {
  await stopBoss();
  await closeDb();
}
