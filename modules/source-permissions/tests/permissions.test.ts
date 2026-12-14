import { stub } from "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import Fastify from "fastify";
import { buildApp } from "../../../apps/api/src/app.ts";
import { mcpToolName } from "@aihot/contracts/mcp";
import { registerMcp } from "../../../apps/api/src/routes/mcp.ts";
import { pendingDailySelections } from "@aihot/backend/publication/reports";
import { candidates } from "@aihot/backend/reports/edition";
import { recordReportFailure } from "@aihot/backend/reports/quality";
import { z } from "zod";
import { SOURCE_CAPABILITIES, type SourceCapability } from "@aihot/contracts/source-permissions";
import { closeDb, sql } from "@aihot/backend/db";
import { collectSource } from "@aihot/backend/sources/collect";
import { config } from "@aihot/backend/config";
import { installModules, assertSourceAccess, sourceAccessAllowed, assertModelSourceAccess, assertArticleSourceAccess } from "@aihot/backend/modules";
import { Conflict } from "@aihot/backend/audit";
import { upsertMaterial, reviseMaterial } from "@aihot/backend/content/materials";
import { jinaRead } from "@aihot/backend/providers/jina";
import { chatJson } from "@aihot/backend/providers/llm";
import { paidRequest, ProviderRejectedError, ReceiptResponseExpiredError } from "@aihot/backend/providers/receipts";
import { publishArticle } from "@aihot/backend/publication/publish";
import { exportMarkdown, loadItemDetail } from "@aihot/backend/publication/detail";
import { randomUUID } from "node:crypto";
import { siteIcon } from "@aihot/backend/sources/icons";
import { latestHotRanking } from "@aihot/backend/publication/hot";
import { stopBoss } from "@aihot/backend/jobs/queue";
import module from "../server.ts";
import { registerMedia } from "../../../apps/api/src/routes/media.ts";
import { proxiedImage, proxyBodyImages, signature } from "@aihot/backend/media/imgproxy";
import { imageScopeAllowed } from "@aihot/backend/publication/media";
import { prepareQueuedRendition, proxiedRenditions } from "@aihot/backend/media/prepare";
import { getPermission, updatePermission } from "../permissions.ts";
import { eraseUnauthorizedMaterial, retainPaidResponse } from "../retention.ts";

installModules([module]);
const mcp = Fastify();
registerMcp(mcp);
test("a timeline that depends on live permissions is not stored by a browser or reverse proxy", async () => {
  const app = await buildApp();
  try {
    const timeline = await app.inject({ method: "GET", url: "/api/site/timeline" });
    assert.equal(timeline.statusCode, 200);
    assert.equal(timeline.headers["cache-control"], "no-store");
    assert.equal(timeline.headers["x-accel-expires"], "0");
  } finally {
    await app.close();
  }
});
async function tool(name: string, args: Record<string, unknown> = {}) {
  const response = await mcp.inject({ method: "POST", url: "/api/mcp", headers: {
    host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": mcpToolName(name),
  }, payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: {
    name: mcpToolName(name), arguments: args,
    _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} },
  } } });
  assert.equal(response.statusCode, 200, response.body);
  const rpc = response.headers["content-type"]?.startsWith("text/event-stream")
    ? JSON.parse(response.body.split("\n").find(line => line.startsWith("data: "))!.slice(6)) : response.json();
  return rpc.result;
}
let serial = 0;
const local = await stub(() => ({ choices: [{ message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
process.env.DEEPSEEK_BASE_URL = `${local.url}/v1`;
process.env.DEEPSEEK_API_KEY = "local-fixture";
after(async () => { await mcp.close(); await local.close(); await stopBoss(); await closeDb(); });
const now = () => new Date();
async function source(capabilities: readonly SourceCapability[] = SOURCE_CAPABILITIES) {
  const id = `permission-${++serial}`;
  await sql`INSERT INTO sources(id,name,kind,site_fulltext,syndicate_fulltext,next_fetch_at) VALUES (${id},'Fictional permission fixture','rss',true,true,'2100-01-01')`;
  if (capabilities.length) await review(id, capabilities);
  return id;
}
async function review(id: string, capabilities: readonly SourceCapability[], patch: Record<string, unknown> = {}) {
  return updatePermission(id, { expectedRevision: (await getPermission(id))!.revision, state: "approved", capabilities,
    evidence: "Fictional local licence fixture; no actual legal approval", validFrom: new Date(Date.now()-86400_000).toISOString(),
    expiresAt: new Date(Date.now()+30*86400_000).toISOString(), bodyRetentionDays: null, reason: "local-only review", ...patch }, "local-reviewer", "local-request");
}
async function article(id: string, discoveredAt = now()) {
  return (await upsertMaterial({ sourceId: id, url: `https://fixture.invalid/${id}/${++serial}`, title: "Local material", bodyText: "PROTECTED BODY",
    bodyHtml: '<p>PROTECTED BODY<img src="https://fixture.invalid/image.png"></p>', media: [{ kind: "image", url: "https://fixture.invalid/image.png" }],
    raw: { text: "PROTECTED BODY", image: "https://fixture.invalid/image.png" }, bodyStatus: "ok", discoveredAt, via: "import" })).articleId;
}

test("independent capabilities: display is not collect/store/model, absent evidence and expiry fail closed", async () => {
  const id = await source([]);
  assert.equal(await sourceAccessAllowed(id, "collect"), false);
  await review(id, ["site_fulltext"]);
  for (const cap of SOURCE_CAPABILITIES) assert.equal(await sourceAccessAllowed(id, cap), cap === "site_fulltext", cap);
  await assert.rejects(jinaRead("https://fixture.invalid", { sourceIds: [id], subject: `source:${id}`, purpose: "source_listing" }), /not currently authorized/);
  const [receipts] = await sql`SELECT count(*)::int AS n FROM receipts WHERE subject = ${`source:${id}`}`;
  assert.equal(receipts!.n, 0, "denial precedes claiming the paid request");
  await assert.rejects(review(id, ["site_fulltext"], { evidence: "" }));
  await sql`UPDATE source_permissions SET state = 'pending', evidence = '' WHERE source_id = ${id}`;
  assert.equal(await sourceAccessAllowed(id, "site_fulltext"), false);
  await sql`UPDATE source_permissions SET state = 'approved', evidence = 'fixture', expires_at = now() - interval '1 second' WHERE source_id = ${id}`;
  assert.equal(await sourceAccessAllowed(id, "site_fulltext"), false);
});

test("concurrent permission review is CAS protected and exactly one audit commits", async () => {
  const id = await source([]);
  const payload = { expectedRevision: 0, state: "approved", capabilities: ["collect"], evidence: "fixture", validFrom: now().toISOString(),
    expiresAt: new Date(Date.now()+86400_000).toISOString(), bodyRetentionDays: 1, reason: "concurrent review" };
  const results = await Promise.allSettled([updatePermission(id, payload, "one"), updatePermission(id, payload, "two")]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.ok(results.some(r => r.status === "rejected" && r.reason instanceof Conflict));
  const [audit] = await sql`SELECT count(*)::int AS n FROM audit_log WHERE subject = ${`source:${id}`}`;
  assert.equal(audit!.n, 1);
  assert.equal((await getPermission(id))!.bodyRetentionDays, 1);
});

test("a collect-only feed records all metadata and advances without starting paid processing", async () => {
  const id = await source(["collect"]);
  const listing = await stub(n => ["first", "second"].map(key => ({
    title: n !== 1 && n !== 3 && key === "first" ? "corrected" : key, url: `https://example.invalid/${id}/${key}`,
    text: "private body", updated: ["2026-01-01", "2026-02-01", "2026-01-01", "2026-03-01"][n - 1] + "T00:00:00Z",
  })));
  const previous = config.allowPrivateNetworkFetch;
  config.allowPrivateNetworkFetch = true;
  try {
    await sql`UPDATE sources SET kind = 'json_list', participation_mode = 'isolated', config = ${sql.json({
      url: listing.url, titlePaths: ["title"], summaryPaths: ["text"], urlTemplate: "{raw:url}", sourceUpdatedAtPath: "updated",
    })} WHERE id = ${id}`;
    const first = await collectSource(id);
    assert.equal(first.status, "ok");
    assert.equal(first.created, 2);
    const second = await collectSource(id);
    assert.equal(second.status, "ok");
    assert.equal(second.created, 0);
    assert.equal(second.revised, 1);
    for (let i = 0; i < 2; i++) {
      const next = await collectSource(id);
      assert.equal(next.status, "ok");
      assert.equal(next.revised, 0);
    }
    const rows = await sql`SELECT title, excerpt, body_text, published_at, source_updated_at, processing_queued_at FROM articles WHERE source_id = ${id} ORDER BY title`;
    assert.deepEqual([...rows], ["corrected", "second"].map(title => ({ title, excerpt: null, body_text: null, published_at: null,
      source_updated_at: new Date("2026-03-01T00:00:00Z"), processing_queued_at: null })));
    assert.equal(listing.hits(), 4);
  } finally {
    config.allowPrivateNetworkFetch = previous;
    await listing.close();
  }
});

test("collect-only stores identity/metadata, never bodies/raw; text-only strips images in initial and revision writes", async () => {
  const metadata = await article(await source(["collect", "use_images"]));
  const [empty] = await sql`SELECT body_text,body_html,excerpt,x_post,raw,media FROM articles WHERE id = ${metadata}`;
  assert.deepEqual([empty!.body_text,empty!.body_html,empty!.excerpt,empty!.x_post,empty!.raw], [null,null,null,null,null]);
  assert.deepEqual(empty!.media, []);
  const textSource = await source(["collect", "store_body"]);
  const id = await article(textSource);
  const [text] = await sql`SELECT body_text,body_html,raw,media FROM articles WHERE id = ${id}`;
  assert.equal(text!.body_text, "PROTECTED BODY");
  assert.doesNotMatch(text!.body_html, /<img/);
  assert.equal(text!.raw, null);
  await sql.begin(async tx => reviseMaterial(tx, id, { hash: "new-revision", title: "Changed", bodyText: "UPDATED",
    set: tx`body_text = 'UPDATED', body_html = '<picture><img src="x"></picture><p>UPDATED</p>', media = '[{"url":"x"}]'::jsonb, raw = '{"image":"x"}'::jsonb` }));
  const [revised] = await sql`SELECT body_html,raw,media FROM articles WHERE id = ${id}`;
  assert.doesNotMatch(revised!.body_html, /<(?:img|picture)/);
  assert.deepEqual(revised!.media, []);
  assert.equal(revised!.raw, null);
});

test("model licence denial and unknown quoted provenance precede local HTTP; send_model does not imply storage", async () => {
  const deniedSource = await source(["collect", "store_body"]);
  const id = await article(deniedSource);
  const hits = local.hits();
  await assert.rejects(chatJson({ model: "deepseek-flash", purpose: "permission-test", promptVersion: "local-v1", subject: `article:${id}`, system: "s", user: "PROTECTED BODY", schema: z.object({ ok: z.boolean() }) }), /not currently authorized/);
  assert.equal(local.hits(), hits);
  const allowed = await source(["collect", "send_model"]);
  const metadata = await article(allowed);
  await assertModelSourceAccess({ subject: `article:${metadata}` });
  await assert.rejects(assertModelSourceAccess({ subject: "quote:9876543210987654321", sourceIds: [allowed] }), /unknown quoted provenance/);
});

test("text-only source icon discovery is denied before HTTP and legacy icons are physically cleared", async () => {
  const sourceId = await source(["collect", "store_body"]);
  const hits = local.hits();
  assert.equal(await siteIcon(local.url, sourceId), null);
  assert.equal(local.hits(), hits);
  await sql`UPDATE sources SET icon_url = 'https://fixture.invalid/protected-icon.png' WHERE id = ${sourceId}`;
  await eraseUnauthorizedMaterial();
  assert.equal((await sql`SELECT icon_url FROM sources WHERE id = ${sourceId}`)[0]!.icon_url, null);
});

test("quoted content belongs to original author; unknown quotes and unproven quote media never persist", async () => {
  const parent = await source();
  const original = await source();
  const quoteUrl = "https://x.com/fixture/status/1234567890123456789";
  const own = { tweetId: "1234567890123456789", authorName: "Original fixture", handle: "fixture", text: "QUOTED ORIGINAL" };
  const quoted = { authorName: own.authorName, handle: own.handle, text: own.text, url: quoteUrl, media: [{ kind: "image" as const, url: "https://fixture.invalid/quote.jpg" }] };
  const input = { sourceId: parent, title: "Quoting fixture", bodyText: "OWN BODY", bodyStatus: "ok" as const, via: "import" as const,
    xPost: { ...own, tweetId: "2234567890123456789", text: "OWN BODY", quoted }, raw: { protected: quoted } };
  const unknown = (await upsertMaterial({ ...input, url: "https://x.com/fixture/status/2234567890123456789" })).articleId;
  assert.equal((await sql`SELECT x_post->'quoted' AS quoted,raw FROM articles WHERE id = ${unknown}`)[0]!.quoted, null);
  await upsertMaterial({ sourceId: original, title: "Original", url: quoteUrl, bodyText: own.text, xPost: own, via: "import" });
  const known = (await upsertMaterial({ ...input, url: "https://x.com/fixture/status/3234567890123456789", xPost: { ...input.xPost, tweetId: "3234567890123456789" } })).articleId;
  const [saved] = await sql`SELECT x_post->'quoted' AS quoted,raw FROM articles WHERE id = ${known}`;
  assert.equal(saved!.quoted.text, own.text); assert.deepEqual(saved!.quoted.media, []); assert.equal(saved!.raw, null);
  await sql`INSERT INTO quote_translations(tweet_id,text_hash,text_zh,origin) VALUES (${own.tweetId},'local-hash','PROTECTED QUOTE TRANSLATION','reused')`;
  await review(original, SOURCE_CAPABILITIES, { state: "revoked" });
  await eraseUnauthorizedMaterial();
  assert.equal((await sql`SELECT x_post->'quoted' AS quoted FROM articles WHERE id = ${known}`)[0]!.quoted, null);
  assert.equal((await sql`SELECT 1 FROM quote_translations WHERE tweet_id = ${own.tweetId}`).length, 0);
});

test("D8 short retention stops new/revised/model reads immediately and physically removes old bodies, revisions and translations", async () => {
  const sourceId = await source();
  const id = await article(sourceId, new Date(Date.now()-3*86400_000));
  await sql`INSERT INTO translations(article_id,revision,body_text,body_html,origin) VALUES (${id},1,'PROTECTED TRANSLATION','<p>PROTECTED TRANSLATION</p>','source')`;
  await review(sourceId, SOURCE_CAPABILITIES, { bodyRetentionDays: 1 });
  await assert.rejects(assertArticleSourceAccess([id], "send_model"), /not currently authorized/);
  await eraseUnauthorizedMaterial();
  const [purged] = await sql`SELECT body_text,raw FROM articles WHERE id = ${id}`;
  assert.equal(purged!.body_text, null); assert.equal(purged!.raw, null);
  assert.equal((await sql`SELECT 1 FROM translations WHERE article_id = ${id}`).length, 0);
  assert.equal((await sql`SELECT 1 FROM article_revisions WHERE article_id = ${id} AND body_text IS NOT NULL`).length, 0);
  const oldNew = await article(sourceId, new Date(Date.now()-3*86400_000));
  assert.equal((await sql`SELECT body_text FROM articles WHERE id = ${oldNew}`)[0]!.body_text, null);
  await review(sourceId, SOURCE_CAPABILITIES, { bodyRetentionDays: null });
  await assertSourceAccess(sourceId, "store_body");
  await sql`UPDATE source_permissions SET expires_at = now() - interval '1 second' WHERE source_id = ${sourceId}`;
  assert.equal(await sourceAccessAllowed(sourceId, "store_body"), false, "null retention never means past licence expiry");
});

test("never-store receipt success/error retains finance, tombstones content and never implicitly repays", async () => {
  const sourceId = await source(["collect", "send_model"]);
  const request = { service: "deepseek", purpose: "permission-test", subject: `source:${sourceId}`, identity: { local: sourceId }, requestSummary: { sourceIds: [sourceId] } };
  let calls = 0;
  const success = await paidRequest(request, async () => { calls++; return { response: { text: "NEVER STORE" }, cost: { amount: 0.01, currency: "CNY", basis: "estimated" } }; });
  assert.deepEqual(success.response, { text: "NEVER STORE" });
  const [receipt] = await sql`SELECT status,response,response_removed_at,cost,attempts FROM receipts WHERE id = ${success.receiptId}`;
  assert.equal(receipt!.response, null); assert.ok(receipt!.response_removed_at); assert.equal(Number(receipt!.cost), 0.01); assert.equal(receipt!.attempts, 1);
  await assert.rejects(paidRequest(request, async () => { calls++; return { response: {} }; }), ReceiptResponseExpiredError);
  assert.equal(calls, 1);
  const failure = { ...request, identity: { local: `${sourceId}-failure` } };
  await assert.rejects(paidRequest(failure, async () => { throw new ProviderRejectedError("PROTECTED ERROR BODY", 403, false); }));
  const [error] = await sql`SELECT id,error,response_removed_at FROM receipts WHERE subject = ${request.subject} AND status = 'failed'`;
  assert.ok(error!.response_removed_at); assert.doesNotMatch(error!.error ?? "", /PROTECTED ERROR BODY/);
  const attempts = await sql`SELECT error FROM receipt_attempts WHERE receipt_id = ${error!.id}`;
  assert.ok(attempts.every(row => !String(row.error).includes("PROTECTED ERROR BODY")));
});

test("purge handles error-only legacy receipts and unknown shard provenance without deleting financial identity", async () => {
  const [receipt] = await sql`INSERT INTO receipts(logical_key,service,purpose,subject,status,error,cost,currency) VALUES ('legacy-permissions','socialdata','local','x-shard:unknown','failed','PROTECTED LEGACY ERROR',0.02,'USD') RETURNING id`;
  await eraseUnauthorizedMaterial();
  const [purged] = await sql`SELECT error,response_removed_at,cost FROM receipts WHERE id = ${receipt!.id}`;
  assert.equal(purged!.error, null); assert.ok(purged!.response_removed_at); assert.equal(Number(purged!.cost), 0.02);
  assert.equal(await retainPaidResponse({ service: "socialdata", purpose: "local", identity: {}, requestSummary: { sourceIds: [await source()] } }, sql), false);
});

test("dynamic revocation denies existing public detail without republish; public summary keeps evidence links but not unlicensed own/quoted quotes", async (t) => {
  const sourceId = await source();
  const id = await article(sourceId);
  const [material] = await sql`SELECT url FROM articles WHERE id = ${id}`;
  const impact = { schemaVersion: 1, dates: [], dimensions: [], platforms: [], objects: [], facts: [{ text: "Local fact", confidence: "high", highRisk: true, status: "verified", failedReasons: [], informational: false,
    evidence: [{ location: "body", quote: "PROTECTED BODY", sourceUrl: material!.url }, { location: "quoted", quote: "UNAUTHORISED QUOTE", sourceUrl: "https://fixture.invalid/unknown" }] }], inferences: [], recommendations: [], risks: [], status: "verified", failedReasons: [] };
  await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,category,title_zh,summary_zh,score,selected,output) VALUES (${id},1,'rule','pass','platform-rules','本地标题','本地摘要',90,true,${sql.json({ impact })})`;
  const [story] = await sql`INSERT INTO stories(public_id,title) VALUES (${randomUUID()},'Fixture story') RETURNING id`;
  const [fact] = await sql`INSERT INTO facts(public_id,story_id,title) VALUES (${`fixture-${++serial}`},${story!.id},'Fixture fact') RETURNING id`;
  await sql`INSERT INTO fact_articles(fact_id,article_id,role) VALUES (${fact!.id},${id},'report')`;
  await publishArticle(id, { releasedAt: new Date(Date.now()-60_000) });
  const contributor = await source();
  const snapshot = { rank: 1, storyId: Number(story!.id), storyPublicId: randomUUID(), representativeItemId: id, participants: [], title: "Fixture snapshot", sourceNames: ["Fixture source"], sourceCount: 2, signalCount: 2, participantCount: 0, latestAt: new Date().toISOString() };
  const [ranking] = await sql`INSERT INTO hot_rankings(computed_at,rule_version,entries,published) VALUES (now(),'local-test',${sql.json([snapshot])},true) RETURNING id`;
  assert.equal((await latestHotRanking())!.entries.length, 0, "old snapshot has no provable contributing sources");
  await sql`UPDATE hot_rankings SET entries = ${sql.json([{ ...snapshot, sourceIds: [sourceId, contributor] }])} WHERE id = ${ranking!.id}`;
  assert.equal((await latestHotRanking())!.entries.length, 1);
  assert.equal((await tool("get_hot_topics")).structuredContent.items.length, 1, "warm the actual MCP hot answer");
  assert.ok((await tool("get_latest", { mode: "all" })).structuredContent.items.some((item: { id: string }) => item.id === id), "warm actual MCP latest answer");
  await review(contributor, SOURCE_CAPABILITIES, { state: "revoked" });
  assert.equal((await latestHotRanking())!.entries.length, 0, "nonrepresentative contributor revocation hides derived heat/participants");
  assert.equal((await tool("get_hot_topics")).structuredContent.items.length, 0, "warm MCP hot answer cannot outlive contributor rights");
  const first = await loadItemDetail(id);
  assert.equal(first.kind, "found");
  if (first.kind === "found") { assert.equal(first.item.impact!.facts[0]!.evidence[0]!.quote, "PROTECTED BODY"); assert.equal(first.item.impact!.facts[0]!.evidence[1]!.quote, ""); }
  await review(sourceId, ["collect", "store_body", "site_fulltext", "publish_summary"]);
  const summary = await loadItemDetail(id);
  assert.equal(summary.kind, "found");
  if (summary.kind === "found") { assert.equal(summary.item.impact!.facts[0]!.evidence[0]!.quote, ""); assert.equal(summary.item.impact!.facts[0]!.evidence[0]!.sourceUrl, material!.url); }
  const app = await buildApp();
  t.after(() => app.close());
  const issued = new Map<string, string>();
  for (const url of [`/og/items/${id}.png`, `/og/posters/${id}.png`]) {
    const image = await app.inject({ method: "GET", url });
    assert.equal(image.statusCode, 200);
    assert.equal(typeof image.headers.etag, "string");
    issued.set(url, String(image.headers.etag));
  }
  await review(sourceId, SOURCE_CAPABILITIES, { state: "revoked" });
  for (const [url, etag] of issued) {
    const response = await app.inject({ method: "GET", url, headers: { "if-none-match": etag } });
    assert.equal(response.statusCode, 404, `a previously prepared share image cannot outlive its source: ${url}`);
  }
  assert.equal((await loadItemDetail(id)).kind, "not_found");
  assert.ok(!(await tool("get_latest", { mode: "all" })).structuredContent.items.some((item: { id: string }) => item.id === id), "warm MCP latest answer cannot outlive source rights");
});

test("recompiling an earlier window checks the source licence today", async () => {
  const sourceId = await source();
  const at = new Date(Date.now() - 3 * 3600_000);
  const start = new Date(+at - 60_000), end = new Date(+at + 60_000);
  const id = await article(sourceId, at);
  await sql`INSERT INTO publications(article_id,title,summary,url,source_id,channel,discovered_at,timeline_at,sort_at,visible_after,eligible,selected,score)
    VALUES (${id},'Local rule','Local summary','https://fixture.invalid/review',${sourceId},'news',${at},${at},${at},${at},true,true,90)`;
  const candidatesNow = async () => (await candidates(start, end)).map(item => item.itemId);
  await review(sourceId, SOURCE_CAPABILITIES, { validFrom: new Date(+end + 60_000).toISOString() });
  assert.ok((await candidatesNow()).includes(id), "a current licence can cover a previously published item");
  // Model the passage of time after an approval expired; the edition date falls inside that old licence.
  await sql`UPDATE source_permissions SET valid_from=${start}, expires_at=${new Date(+end + 60_000)} WHERE source_id=${sourceId}`;
  assert.ok(!(await candidatesNow()).includes(id), "a past licence cannot authorize rebuilding an issue today");
});

test("MCP daily/weekly/monthly warm answers immediately disappear after QC failure without a permissions module", async () => {
  const sourceId = await source();
  const id = await article(sourceId);
  const title = "Local MCP QC fixture";
  await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,category,title_zh,summary_zh,score,selected) VALUES (${id},1,'rule','pass','platform-rules',${title},'Local summary',90,true)`;
  await publishArticle(id, { releasedAt: new Date(Date.now() - 60_000) });
  const entry = { itemId: id, title, summary: "Local frozen summary", sourceUrl: "https://fixture.invalid/mcp-qc", sourceName: "Fictional source" };
  installModules([]);
  try {
    for (const [kind, key, parameter] of [["daily", "2098-06-01", "date"], ["weekly", "2098-W23", "week"], ["monthly", "2098-06", "month"]] as const) {
      const content = kind === "daily" ? { sections: [{ label: "Local", items: [entry] }] } : { themes: [{ heading: "Local", storyRefs: [entry] }] };
      await sql`INSERT INTO reports(kind,key,window_start,window_end,content,generated_at,origin) VALUES (${kind},${key},now(),now(),${sql.json(content)},now(),'manual')`;
      for (const args of [{ [parameter]: key }, {}]) {
        const before = await tool(`get_${kind}`, args);
        assert.notEqual(before.isError, true, JSON.stringify(before));
        assert.ok(JSON.stringify(before).includes(title), "warm both exact-period and latest MCP keys");
      }
      await recordReportFailure(kind, key, new Error("Local fake evidence failure"));
      for (const args of [{ [parameter]: key }, {}]) {
        const after = await tool(`get_${kind}`, args);
        assert.equal(after.isError, true);
        assert.equal(after.structuredContent.error.code, "not_found");
        assert.ok(!JSON.stringify(after).includes(title), "failed report cannot survive through MCP answer cache");
      }
    }
  } finally { installModules([module]); }
});

test("protected media binds the signing source, article and outlet through delayed rendition work", async (t) => {
  const app = Fastify();
  registerMedia(app);
  t.after(async () => app.close());
  const owner = await source(), other = await source();
  const id = await article(owner);
  await sql`INSERT INTO publications(article_id,title,summary,url,source_id,channel,discovered_at,timeline_at,sort_at,eligible,body_mode,syndicate)
    VALUES (${id},'Fixture image','Fixture summary','https://fixture.invalid/item',${owner},'news',now(),now(),now(),true,'full',true)`;
  const url = local.url + "/shared-image";
  const parseUrl = (value: string) => new URL(value, "http://localhost");
  await sql`UPDATE sources SET icon_url=${url} WHERE id IN (${owner},${other})`;
  const issued = proxiedImage(url, "thumb", { sourceId: owner })!;
  const otherLink = proxiedImage(url, "thumb", { sourceId: other })!;
  const ownerScope = parseUrl(issued).searchParams.get("scope")!;
  const otherScope = parseUrl(otherLink).searchParams.get("scope")!;
  assert.notEqual(ownerScope, otherScope);
  const hits = local.hits();
  const denied = async (uri: string) => {
    const response = await app.inject({ url: uri, headers: { "if-none-match": "*" } });
    assert.equal(response.statusCode, 403);
    assert.equal(response.headers["cache-control"], "no-store");
  };
  const forged = parseUrl(issued);
  forged.searchParams.set("scope", otherScope);
  await denied(forged.pathname + forged.search);
  forged.searchParams.delete("scope");
  await denied(forged.pathname + forged.search);
  const exp = String(Math.floor(Date.now()/1000) + 3600);
  const legacy = new URLSearchParams({ u: url, mode: "thumb", exp, sig: signature(url, "thumb", exp) });
  await denied("/api/img-proxy?" + legacy);
  const job = (scope?: string) => ({ url, mode: "thumb", scope, format: "avif" as const });
  assert.deepEqual(await prepareQueuedRendition(job()), { skipped: true }, "legacy queued work has no source evidence");
  const html = `<a href="${url}"><img width="600" src="${url}"></a>`;
  const body = (fulltext: "site_fulltext" | "syndicate_fulltext") => proxiedRenditions([
    proxyBodyImages(html, fulltext === "syndicate_fulltext", undefined, { sourceId: owner, articleId: id, fulltext }),
  ]);
  const [site] = body("site_fulltext");
  const [feed] = body("syndicate_fulltext");
  assert.ok(site?.scope && feed?.scope && site.scope !== feed.scope);
  assert.ok(await imageScopeAllowed(site.scope));
  assert.ok(await imageScopeAllowed(feed.scope));
  await sql`UPDATE publications SET eligible=false WHERE article_id=${id}`;
  await sql`UPDATE articles SET body_html=${html} WHERE id=${id}`;
  const markdown = (await exportMarkdown(id))!.body;
  assert.ok(markdown.includes("/api/img-proxy?"));
  assert.ok(!markdown.includes(url), "a downloaded document uses the revocable proxy for its image");
  assert.ok(await imageScopeAllowed(site.scope), "a non-listed but readable editorial page retains its images");
  assert.ok(!(await imageScopeAllowed(feed.scope)), "the same article is outside the full RSS pool");
  await sql`UPDATE publications SET eligible=true WHERE article_id=${id}`;
  await review(owner, SOURCE_CAPABILITIES.filter(cap => cap !== "store_body"));
  assert.ok(!(await imageScopeAllowed(ownerScope)), "a source icon's storage licence ended");
  await review(owner, SOURCE_CAPABILITIES.filter(cap => cap !== "syndicate_fulltext"));
  assert.ok(await imageScopeAllowed(site.scope));
  assert.deepEqual(await prepareQueuedRendition(job(feed.scope)), { skipped: true });
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${id}`;
  assert.deepEqual(await prepareQueuedRendition(job(site.scope)), { skipped: true }, "an old body link cannot restart processing");
  await review(owner, SOURCE_CAPABILITIES, { state: "revoked" });
  await denied(issued);
  assert.deepEqual(await prepareQueuedRendition(job(ownerScope)), { skipped: true });
  assert.ok(await imageScopeAllowed(otherScope), "another source can keep its own licensed link to the same upstream bytes");
  assert.equal(local.hits(), hits, "denials precede image fetch, cached validators, and rendering work");
});


test("the next daily preview rechecks source permission after the item was published", async t => {
  t.mock.timers.enable({apis: ["Date"], now: new Date("2026-11-21T04:00:00Z")});
  const sourceId = await source();
  const at = new Date(Date.now() - 30_000);
  const id = await article(sourceId, at);
  await sql`INSERT INTO publications(article_id,title,summary,url,source_id,channel,published_at,discovered_at,timeline_at,sort_at,visible_after,eligible,selected,score)
    VALUES (${id},'Licensed current update','Licensed summary','https://fixture.invalid/preview',${sourceId},'news',${at},${at},${at},${at},${at},true,true,90)`;
  assert.ok((await pendingDailySelections()).items.some(i => i.itemId === id));
  await review(sourceId, SOURCE_CAPABILITIES, {state: "revoked"});
  const pending = await pendingDailySelections();
  assert.ok(!pending.items.some(i => i.itemId === id));
  assert.ok(!JSON.stringify(pending).includes('Licensed summary'));
});

test("an archived citation search cannot reveal text after source permission is revoked", async () => {
  const owner = await source();
  const at = new Date(Date.now() - 3600_000);
  const id = await article(owner, at);
  const title = "Licence archive sentinel";
  const url = "https://fixture.invalid/search-citation";
  await sql`INSERT INTO publications(article_id,title,summary,url,source_id,channel,discovered_at,timeline_at,sort_at,visible_after,eligible,selected,score)
    VALUES (${id},${title},'Body allowed by licence',${url},${owner},'news',${at},${at},${at},${at},true,true,90)`;
  const content = { sections: [{ label: "Local", items: [{ itemId: id, title, sourceUrl: url, summary: "Long frozen citation" }] }] };
  await sql`INSERT INTO reports(kind,key,window_start,window_end,content,generated_at,origin)
    VALUES ('daily','2026-10-31',${at},${at},${sql.json(content)},${at},'manual')`;
  const app = await buildApp();
  try {
    const path = "/api/site/reports/daily/search?q=sentinel";
    const warm = await app.inject({ url: path });
    assert.equal(warm.statusCode, 200);
    assert.equal(warm.json().items[0]?.title, title);
    await review(owner, SOURCE_CAPABILITIES, { state: "revoked" });
    const after = await app.inject({ url: path, headers: { "if-none-match": warm.headers.etag } });
    assert.equal(after.statusCode, 200);
    assert.deepEqual(after.json().items, []);
    assert.ok(!after.body.includes(title));
  } finally { await app.close(); }
});
