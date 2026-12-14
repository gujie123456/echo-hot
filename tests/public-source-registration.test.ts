import "./setup.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { config } from "@aihot/backend/config";
import { unsupportedConfig } from "@aihot/backend/sources/config-keys";
import { adobeAdReleases, adobePaymentReleases, googleSearchReleases, bagistoReleases, bagistoNoticeFile, shopwareReleases, shopwareNoticeFile, vercelShopReleases } from "../modules/commerce-desk/ai-release-notes.ts";
import { adobeVipPage, adobeVipNoticeFile, adobeVipReleases } from "../modules/commerce-desk/ai-release-notes.ts";
import { euMarketplaceIndex, euMarketplaceLicense, euMarketplaceNews } from "../modules/commerce-desk/eu-marketplace-notices.ts";
import { sellerSheetNoticeFile, sellerSheetReleases } from "../modules/commerce-desk/ai-release-notes.ts";
import { nbsRetailCandidate, nbsRetailIndex, nbsRetailListings, nbsRetailTerms } from "../modules/commerce-desk/nbs-retail.ts";
import { samrRuleCandidate, samrNetworkIndex, samrNetworkRules, samrRuleListings, samrWebsiteTerms } from "../modules/commerce-desk/samr-ecommerce-rules.ts";
import { ottomBenchmarkCandidate, ottomBenchmarkData, ottomMethodology } from "../modules/commerce-desk/ottom-benchmark.ts";
import { licensedOriginal, ottomBenchmarkPage, ottomCredit, ottomSourceName } from "@aihot/site/pages/licensed-source-credit.ts";
import { hongKongProductNotices, hongKongBulletins, rappelConsoRecords } from "../modules/commerce-desk/regulatory-feeds.ts";
import { collectSource } from "@aihot/backend/sources/collect";
import { fetchWebList } from "@aihot/backend/sources/web-list";
import { noiseFiltered } from "@aihot/backend/sources/filters";
import { closeDb, sql } from "@aihot/backend/db";
import { installModules } from "@aihot/backend/modules";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { createSource, fetchNow, updateSource } from "@aihot/backend/admin/sources";
import { fetchJsonList } from "@aihot/backend/sources/json-list";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { queueProcessing } from "@aihot/backend/jobs/content";
import { enqueue, getBoss, QUEUES, stopBoss } from "@aihot/backend/jobs/queue";
import { loadAnalyzeInput, buildMaterial } from "@aihot/backend/editorial/input";
import { buildScoreInput, awaitsMaterial } from "@aihot/backend/editorial/analyze";
import { buildArticlePrompt, MAX_BODY_CHARS, prefilterUser, renderContext, translateInputOf, understandUser } from "@aihot/backend/editorial/writing";
import { publishArticle } from "@aihot/backend/publication/publish";
import { candidates } from "@aihot/backend/reports/edition";
import { buildApp } from "../apps/api/src/app.ts";
import { getPermission, updatePermission } from "../modules/source-permissions/permissions.ts";
import { publicSources, registerPublicSources } from "../scripts/public-sources/catalog.ts";
import { collectScheduledSources, dueDailies, dueSources, modelPlan } from "../scripts/public-sources/cycle.ts";

installModules(SERVER_MODULES);
after(async () => { await stopBoss(); await closeDb(); });

const catalogReviewComplete = new Date("2026-11-24T06:02:00Z");

test("a local timer completes the audited manual collection once even when the source is also due", async () => {
  const id = "echo-us-federal-register-commerce";
  const sourceUrl = publicSources.find(source => source.id === id)?.config.url;
  assert.ok(sourceUrl);
  const listing = new URL(sourceUrl);
  const previous = [getGlobalDispatcher(), config.allowPrivateNetworkFetch, config.egressProxyUrl, config.adminPassword] as const;
  const previousEnvironment = process.env.AIHOT_ENVIRONMENT;
  const previousCollection = process.env.COLLECT_ENABLED;
  process.env.AIHOT_ENVIRONMENT = "local-formal";
  process.env.COLLECT_ENABLED = "false";
  config.adminPassword = "test-local-admin-password";
  const app = await buildApp();
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  config.allowPrivateNetworkFetch = true;
  config.egressProxyUrl = null;
  const readListing = () => agent.get(listing.origin).intercept({ path: listing.pathname + listing.search })
    .reply(200, { results: [] });
  try {
    await registerPublicSources([id]);
    const boss = await getBoss();
    await sql`UPDATE sources SET next_fetch_at=now()+interval '1 hour' WHERE id=${id}`;
    const login = await app.inject({
      method: "POST", url: "/api/auth/password", headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ password: config.adminPassword }).toString(),
    });
    assert.equal(login.statusCode, 303);
    const cookie = login.cookies.map(({ name, value }) => `${name}=${value}`).join("; ");
    const me = await app.inject({ url: "/api/admin/me", headers: { cookie } });
    assert.equal(me.statusCode, 200);
    const request = await app.inject({
      method: "POST", url: `/api/admin/sources/${id}/fetch`, headers: { cookie, "x-csrf-token": me.json().csrf },
    });
    assert.equal(request.statusCode, 200);
    const requested = request.json<{ jobId: string }>();
    assert.ok(requested.jobId);
    const status = async () => {
      const response = await app.inject({ url: `/api/admin/local-publication/collection/${id}`, headers: { cookie } });
      assert.equal(response.statusCode, 200);
      return response.json().request;
    };
    assert.equal((await boss.getJobById(QUEUES.fetchSource, requested.jobId))?.state, "created");
    assert.equal((await status())?.state, "queued");
    assert.equal((await sql`SELECT id FROM fetch_runs WHERE source_id=${id}`).length, 0);
    assert.ok(!(await dueSources()).includes(id));
    process.env.COLLECT_ENABLED = "true";
    readListing();
    assert.deepEqual(await collectScheduledSources(), [{ sourceId: id, status: "ok", found: 0, created: 0, revised: 0 }]);
    const complete = await boss.getJobById(QUEUES.fetchSource, requested.jobId);
    assert.equal(complete?.state, "completed");
    assert.deepEqual(complete.output, { sourceId: id, status: "ok", found: 0, created: 0, revised: 0 });
    const finished = await status();
    assert.equal(finished?.state, "succeeded");
    assert.equal(finished?.created, 0);
    assert.ok(finished?.finishedAt);
    assert.deepEqual(await collectScheduledSources(), []);

    await sql`UPDATE sources SET next_fetch_at=now()-interval '1 second' WHERE id=${id}`;
    const automatic = await enqueue(QUEUES.fetchSource, { sourceId: id });
    const manual = await fetchNow(id, "operator");
    assert.ok(automatic && manual?.jobId);
    readListing();
    assert.equal((await collectScheduledSources()).length, 1);
    assert.equal((await boss.getJobById(QUEUES.fetchSource, automatic))?.state, "completed");
    assert.equal((await boss.getJobById(QUEUES.fetchSource, manual.jobId))?.state, "completed");
    const [runs] = await sql`SELECT count(*)::int AS count FROM fetch_runs WHERE source_id=${id}`;
    assert.equal(runs?.count, 2);
    agent.assertNoPendingInterceptors();
  } finally {
    await app.close();
    await sql`DELETE FROM sources WHERE id=${id}`;
    setGlobalDispatcher(previous[0]);
    config.allowPrivateNetworkFetch = previous[1];
    config.egressProxyUrl = previous[2];
    config.adminPassword = previous[3];
    if (previousEnvironment === undefined) delete process.env.AIHOT_ENVIRONMENT;
    else process.env.AIHOT_ENVIRONMENT = previousEnvironment;
    if (previousCollection === undefined) delete process.env.COLLECT_ENABLED;
    else process.env.COLLECT_ENABLED = previousCollection;
    await agent.close();
  }
});

test("a local timer does not fetch a paused source, an unaudited forced job or an interrupted request", async () => {
  const id = "echo-us-federal-register-commerce";
  await registerPublicSources([id]);
  try {
    const boss = await getBoss();
    const interrupted = await fetchNow(id, "operator");
    assert.ok(interrupted?.jobId);
    assert.equal((await boss.fetch(QUEUES.fetchSource))[0]?.id, interrupted.jobId);
    await sql`UPDATE pgboss.job SET started_on=now()-interval '1 hour' WHERE name=${QUEUES.fetchSource} AND id=${interrupted.jobId}`;
    const paused = await fetchNow(id, "operator");
    const unaudited = await enqueue(QUEUES.fetchSource, { sourceId: id, force: true });
    assert.ok(paused?.jobId && unaudited);
    await sql`UPDATE sources SET enabled=false WHERE id=${id}`;
    assert.deepEqual(await collectScheduledSources(), []);
    assert.deepEqual((await boss.getJobById(QUEUES.fetchSource, interrupted.jobId))?.output,
      { sourceId: id, status: "failed", reason: "interrupted" });
    assert.deepEqual((await boss.getJobById(QUEUES.fetchSource, paused.jobId))?.output,
      { sourceId: id, status: "skipped", reason: "not_eligible" });
    assert.deepEqual((await boss.getJobById(QUEUES.fetchSource, unaudited))?.output,
      { sourceId: id, status: "failed", reason: "unaudited" });
    assert.equal((await sql`SELECT id FROM fetch_runs WHERE source_id=${id}`).length, 0);
  } finally {
    await sql`DELETE FROM sources WHERE id=${id}`;
  }
});

test("the regulator source ingests issued law excerpts at the signed promulgation date", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: catalogReviewComplete });
  const title = "网络交易平台规则监督管理办法";
  const url = samrNetworkRules + "2026/art_" + "1".repeat(32) + ".html";
  const draft = samrNetworkRules + "2026/art_" + "2".repeat(32) + ".html";
  const list = `<ul class="contentLeft0102box"><li><a href="${new URL(url).pathname}">${title}</a></li>
    <li><a href="${new URL(draft).pathname}">网络交易平台规则征求意见稿</a></li></ul>`;
  const article = `<meta name="ArticleTitle" content="${title}"><meta name="ContentSource" content="网络交易监督管理司">
    <meta name="PubDate" content="2026-11-23 11:00">
    <div class="zt_xilan_07"><p>（2026年11月19日国家市场监督管理总局、国家互联网信息办公室令第151号公布</p>
    <p>自2027年1月1日起施行）</p><p>第一章 总则</p><p>第二条 网络交易平台经营者制定规则适用本办法。</p>
    <p>第四条 平台应当向平台内经营者公示收费事项。</p>
    <p><img src="/photo"><a href="/outside">第三方材料</a></p></div>`;
  const listing = samrRuleListings(list);
  assert.deepEqual(listing, [{ title, url }]);
  assert.throws(() => samrRuleListings("<html><script src='cms.js'></script></html>"), /缺少规章栏目/);
  const item = samrRuleCandidate(listing[0]!, article)!;
  assert.equal(item.publicationTime, "2026-11-19");
  assert.equal(item.publishedAt!.toISOString(), "2026-11-18T16:00:00.000Z");
  assert.equal(item.bodyHtml, null);
  assert.deepEqual(item.media, []);
  assert.match(item.bodyText!, /2027年1月1日/);
  assert.doesNotMatch(item.bodyText!, /第三方材料|2026-11-23/);
  assert.equal(samrRuleCandidate(listing[0]!, article.replace("令第151号公布", "征求意见")), null);
  assert.equal(samrRuleCandidate(listing[0]!, article.replace("网络交易监督管理司", "行业媒体")), null);

  const previous = [getGlobalDispatcher(), config.allowPrivateNetworkFetch, config.egressProxyUrl] as const;
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  config.allowPrivateNetworkFetch = true;
  config.egressProxyUrl = null;
  try {
    const sourceId = "echo-cn-samr-ecommerce-rules";
    await registerPublicSources([sourceId]);
    const source = publicSources.find(entry => entry.id === sourceId)!;
    assert.deepEqual(unsupportedConfig(source.kind, source.config), []);
    const pool = agent.get(new URL(samrNetworkIndex).origin);
    pool.intercept({ path: new URL(samrWebsiteTerms).pathname }).reply(200, "新的内容使用规则");
    await assert.rejects(fetchWebList(source as never), /使用条件须重新核对/);
    pool.intercept({ path: new URL(samrWebsiteTerms).pathname }).reply(200,
      "不得利用内容进行商业性的原版原式地转载，也不得歪曲和篡改本网站所发布的内容。不得擅自转载本网站由其他单位提供的信息和服务内容。");
    pool.intercept({ path: new URL(samrNetworkIndex).pathname }).reply(200, list);
    pool.intercept({ path: new URL(url).pathname }).reply(200, article);
    assert.deepEqual(await fetchWebList(source as never), [item]);
    assert.deepEqual((await getPermission(sourceId))?.capabilities, ["collect", "fetch_body", "store_body", "send_model", "publish_summary"]);
    const [registered] = await sql`SELECT site_fulltext,syndicate_fulltext FROM sources WHERE id=${sourceId}`;
    assert.equal(registered?.site_fulltext, false);
    assert.equal(registered?.syndicate_fulltext, false);
    agent.assertNoPendingInterceptors();
  } finally {
    setGlobalDispatcher(previous[0]);
    config.allowPrivateNetworkFetch = previous[1];
    config.egressProxyUrl = previous[2];
    await agent.close();
  }
});

test("repeated open-source registration preserves a manual withdrawal and a separately registered source", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: catalogReviewComplete });
  const [fresh, manual] = publicSources;
  await createSource({
    id: manual!.id, name: manual!.name, kind: manual!.kind, config: manual!.config, tier: "T1",
    interval_minutes: 360, site_fulltext: false, syndicate_fulltext: false, participation_mode: "editorial",
  }, "test-operator");
  await assert.rejects(registerPublicSources(["echo-hk-product-notices", "unknown-source"]), /未知/);
  assert.equal(await getPermission("echo-hk-product-notices"), null);
  await registerPublicSources(["echo-hk-product-notices"]);
  assert.equal((await getPermission("echo-hk-product-notices"))?.state, "approved");
  assert.equal(await getPermission(fresh!.id), null);
  await registerPublicSources();
  await registerPublicSources();
  const approved = (await getPermission(fresh!.id))!;
  assert.equal(approved.revision, 1);
  assert.equal(approved.state, "approved");
  assert(approved.capabilities.includes("publish_summary"));
  assert(!approved.capabilities.includes("site_fulltext"));
  assert(!approved.capabilities.includes("syndicate_fulltext"));
  assert.equal((await getPermission(manual!.id))?.state, "pending");
  const payments = (await getPermission("echo-adobe-commerce-payments"))!;
  assert.equal(payments.state, "approved");
  assert.equal(Date.parse(payments.validFrom!), Date.parse("2026-11-21T15:03:00Z"));
  assert(!payments.capabilities.includes("site_fulltext"));
  const bagisto = (await getPermission("echo-bagisto-merchant-releases"))!;
  assert.equal(bagisto.state, "approved");
  assert.equal(Date.parse(bagisto.validFrom!), Date.parse("2026-11-21T16:42:00Z"));
  assert.deepEqual(bagisto.capabilities, ["collect", "store_body", "send_model", "publish_summary"]);
  const shopware = (await getPermission("echo-shopware-merchant-ai"))!;
  assert.equal(shopware.state, "approved");
  assert.equal(Date.parse(shopware.validFrom!), Date.parse("2026-11-21T17:57:00Z"));
  assert.deepEqual(shopware.capabilities, ["collect", "store_body", "send_model", "publish_summary"]);
  const hkProducts = (await getPermission("echo-hk-product-notices"))!;
  assert.equal(hkProducts.state, "approved");
  assert.equal(hkProducts.revision, 1);
  assert.deepEqual(hkProducts.capabilities, ["collect", "store_body", "send_model", "publish_summary"]);
  const vercel = (await getPermission("echo-vercel-shop-merchant-ai"))!;
  assert.equal(vercel.state, "approved");
  assert.equal(vercel.revision, 1);
  assert.deepEqual(vercel.capabilities, ["collect", "store_body", "send_model", "publish_summary"]);
  const [vercelSource] = await sql`SELECT config,site_fulltext,syndicate_fulltext FROM sources WHERE id='echo-vercel-shop-merchant-ai'`;
  assert.equal(vercelSource!.config.materialScope, "excerpt");
  assert.equal(vercelSource!.config.fetchPublicContent, false);
  assert.equal(vercelSource!.site_fulltext, false);
  assert.equal(vercelSource!.syndicate_fulltext, false);
  const opss = (await getPermission("echo-uk-opss-online-removals"))!;
  assert.equal(opss.state, "approved");
  assert.deepEqual(opss.capabilities, ["collect", "fetch_body", "store_body", "send_model", "publish_summary"]);
  await updatePermission("echo-shopware-merchant-ai", {
    ...shopware, expectedRevision: shopware.revision, state: "revoked", capabilities: [], reason: "test withdrawal",
  }, "test-operator");
  await updatePermission(fresh!.id, {
    ...approved, expectedRevision: approved.revision, state: "revoked", capabilities: [], reason: "test withdrawal",
  }, "test-operator");
  await registerPublicSources();
  assert.equal((await getPermission(fresh!.id))?.state, "revoked");
  assert.equal((await getPermission("echo-shopware-merchant-ai"))?.state, "revoked");
});

test("Ottom reads the same licensed archived benchmark twice and skips an ordinary nightly change", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: catalogReviewComplete });
  const archiveUrl = ottomBenchmarkPage + "/v5.0.0";
  const official = {
    category: "all", version: "v5.0.0", license: ottomCredit.licenseUrl, methodology: ottomMethodology, methodologyVersion: "bench-v8",
    agentVersion: "agent-v2", window: { start: "2026-08-25", end: "2026-11-23", days: 90 }, storesScanned: 484,
    storesMeasuredAtEveryStage: 448, storesStoppedBeforeCheckout: 35, storesLeftOutForScoringVersion: 1, storesLeftOutForAgentVersion: 0,
    summary: "An AI shopping agent reached the payment step on 80% of the 484 stores scanned in this window. Of the 448 measured at every stage, 86% reached it.",
    caveat: "Ottom requires that at least ten catalogue products can be read in one request. It mostly admits Shopify and WooCommerce stores.",
    metrics: { observedStoreCount: 484, paymentReached: { scannedRate: 80, scannedStoreCount: 484 },
      checkout: { completionRate: 86, storeCount: 448 }, stalls: [{ code: "missing_gtin", title: "Products have no GTIN or MPN to match against", storeShare: 63 }] },
    readability: { scanned: 480 }, restricted: { secret: "merchant-level rows are outside the allowed material" },
  };
  const latest = { ...official, url: ottomBenchmarkPage, updatedAt: "2026-11-23T03:20:15.065Z" };
  const archive = { ...official, url: archiveUrl, issuedOn: "2026-11-23" };
  const candidate = ottomBenchmarkCandidate(latest, archive);
  assert.equal(candidate.url, archiveUrl);
  assert.equal(candidate.publicationTime, archive.issuedOn);
  assert.equal(candidate.publishedAt!.toISOString(), "2026-11-23T00:00:00.000Z");
  assert.equal(candidate.excerpt, latest.summary);
  assert.match(candidate.bodyText!, /63% of the 484 stores scanned/);
  assert.match(candidate.bodyText!, /never submits payment/);
  assert.doesNotMatch(candidate.bodyText!, /480|merchant-level/);
  assert.equal(licensedOriginal(ottomCredit.source, archiveUrl, candidate.title)?.licenseUrl, ottomCredit.licenseUrl);
  assert.equal(licensedOriginal(ottomSourceName, archiveUrl, candidate.title)?.licenseUrl, ottomCredit.licenseUrl);
  assert.equal(licensedOriginal(ottomCredit.source, archiveUrl.replace("ottom.io", "ottom.example"), candidate.title), null);
  assert.throws(() => ottomBenchmarkCandidate(latest, { ...archive, issuedOn: "2026-11-22" }), /实际发布时间/);
  assert.throws(() => ottomBenchmarkCandidate(latest, { ...archive, storesMeasuredAtEveryStage: 449 }), /样本窗口/);
  assert.throws(() => ottomBenchmarkCandidate(latest, archive, new Date("2026-11-23T03:20:14.065Z")), /实际发布时间/);

  const saved = [getGlobalDispatcher(), config.allowPrivateNetworkFetch, config.egressProxyUrl] as const;
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  config.allowPrivateNetworkFetch = true;
  config.egressProxyUrl = null;
  try {
    const id = "echo-ottom-checkout-benchmark";
    await registerPublicSources([id]);
    const source = publicSources.find(entry => entry.id === id)!;
    const pool = agent.get(new URL(ottomBenchmarkPage).origin);
    const path = (url: string) => new URL(url).pathname;
    const headers = (type: string) => ({ headers: { "content-type": type + "; charset=utf-8" } });
    const terms = "<main>We publish category benchmarks under the Creative Commons Attribution 4.0 licence.</main>";
    const html = `<main><h1>${candidate.title}</h1><p>Ottom stops there and never submits payment.</p><a rel="license" href="${ottomCredit.licenseUrl}">CC BY 4.0</a></main>`;
    pool.intercept({ path: path(ottomCredit.guidanceUrl) }).reply(200, "<main>New terms</main>", headers("text/html"));
    await assert.rejects(fetchWebList(source as never), /使用条款有变化/);
    for (let i = 0; i < 2; i++) {
      pool.intercept({ path: path(ottomCredit.guidanceUrl) }).reply(200, terms, headers("text/html"));
      pool.intercept({ path: path(ottomBenchmarkData) }).reply(200, latest, headers("application/json"));
      pool.intercept({ path: path(archiveUrl) }).reply(200, html, headers("text/html"));
      pool.intercept({ path: path(archiveUrl) + "/data.json" }).reply(200, archive, headers("application/json"));
      assert.deepEqual(await fetchWebList(source as never), [candidate]);
    }
    pool.intercept({ path: path(ottomCredit.guidanceUrl) }).reply(200, terms, headers("text/html"));
    pool.intercept({ path: path(ottomBenchmarkData) }).reply(200, { ...latest, version: "v5.0.1" }, headers("application/json"));
    assert.deepEqual(await fetchWebList(source as never), []);
    assert.deepEqual((await getPermission(id))?.capabilities, ["collect", "fetch_body", "store_body", "send_model", "publish_summary"]);
    agent.assertNoPendingInterceptors();
  } finally {
    setGlobalDispatcher(saved[0]);
    config.allowPrivateNetworkFetch = saved[1];
    config.egressProxyUrl = saved[2];
    await agent.close();
  }
});

test("the local timer retries a delayed first issue and leaves paused or not-yet-due sources alone", async t => {
  const checked = new Date("2026-11-23T02:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: checked });
  const source = "echo-hk-product-notices";
  await registerPublicSources([source]);
  await sql`UPDATE sources SET next_fetch_at=now()+interval '1 hour' WHERE id=${source}`;
  try {
    assert.equal((await dueSources()).includes(source), false);
    assert.equal((await dueSources()).includes("echo-shopware-merchant-ai"), false);
    await sql`UPDATE sources SET next_fetch_at=now()-interval '1 second' WHERE id=${source}`;
    assert.ok((await dueSources()).includes(source));
    const occurred = new Date("2026-11-21T14:00:00Z");
    const url = "https://example.invalid/timer-delayed-first-issue";
    await sql`INSERT INTO articles (id,source_id,identity_key,url,title,discovered_at,timeline_at,published_at,backfill)
      VALUES ('timer-delayed-first-issue',${source},${url},${url},'Timed product withdrawal',${occurred},${occurred},${occurred},false)`;
    assert.ok((await modelPlan()).ids.includes("timer-delayed-first-issue"));
    const result = await dueDailies(checked);
    assert.equal(result.due, "2026-11-23");
    assert.deepEqual(result.waiting, ["2026-11-22"]);
    assert.ok(result.refused.some(r => r.day === "2026-11-23" && /nothing judged/.test(r.reason)));
  } finally {
    await sql`DELETE FROM articles WHERE id='timer-delayed-first-issue'`;
    await sql`UPDATE sources SET next_fetch_at=NULL WHERE id=${source}`;
  }
});

test("a failed current review delays a quiet edition without suppressing a verified headline", async t => {
  const now = new Date("2026-11-26T02:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const sourceId = "echo-hk-product-notices";
  await registerPublicSources([sourceId]);
  const created: string[] = [];
  async function timedReport(name: string, at: Date, outcome: "low" | "chosen" | "failed") {
    const {articleId, backfill} = await upsertMaterial({sourceId, url:`https://example.invalid/${name}`,
      title: name, bodyText: "Reviewed fixture source text.", bodyStatus: "ok", publishedAt: at, discoveredAt: at, via: "fetch"});
    assert.equal(backfill, false);
    created.push(articleId);
    if (outcome === "failed") {
      await sql`UPDATE articles SET processing_state='failed', processing_error='model call outcome unknown' WHERE id=${articleId}`;
      return articleId;
    }
    const selected = outcome === "chosen";
    await sql`UPDATE articles SET processing_state='analyzed', grouping_status='complete' WHERE id=${articleId}`;
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected)
              VALUES (${articleId}, 1, 'rule', 'pass', 'ai-commerce', ${name}, '已核对摘要', ${selected ? 90 : 30}, ${selected})`;
    assert.equal((await publishArticle(articleId, {releasedAt: at}))?.selected, selected);
    return articleId;
  }
  try {
    const firstWindow = new Date("2026-11-24T14:00:00Z"), secondWindow = new Date("2026-11-25T14:00:00Z");
    await timedReport("timer-judged-low", firstWindow, "low");
    const unresolved = await timedReport("timer-first-unresolved", firstWindow, "failed");
    await timedReport("timer-headline-chosen", secondWindow, "chosen");
    await timedReport("timer-second-unresolved", secondWindow, "failed");

    const initial = await dueDailies(now);
    assert.ok(initial.issued.includes("2026-11-26"));
    assert.ok(initial.refused.some(({day, reason}) => day === "2026-11-25" && /review failed/.test(reason)));
    assert.equal((await sql`SELECT key FROM reports WHERE kind='daily' AND key='2026-11-25'`).length, 0);

    // A failed historical import cannot withhold the window once its current material was judged.
    await sql`UPDATE articles SET backfill=true WHERE id=${unresolved}`;
    assert.ok((await dueDailies(now)).issued.includes("2026-11-25"));
  } finally {
    await sql`DELETE FROM reports WHERE kind='daily' AND key IN ('2026-11-25', '2026-11-26')`;
    await sql`DELETE FROM articles WHERE id=ANY(${created}::text[])`;
  }
});

test("the formal EU marketplace source preserves its official issue day and first-party limits", async t => {
  const id = "echo-eu-dsa-marketplace";
  t.mock.timers.enable({ apis: ["Date"], now: catalogReviewComplete });
  await registerPublicSources([id]);
  const permission = await getPermission(id);
  assert.deepEqual(permission?.capabilities, ["collect", "fetch_body", "store_body", "send_model", "publish_summary"]);
  assert.match(permission?.evidence ?? "", /CC BY 4\.0/);
  const url = euMarketplaceNews + "temu-preliminary-finding";
  const pathIndex = new URL(euMarketplaceIndex);
  const catalogue = `<div class="ecl-container">
    <div class="ecl-row"><div>Designated service</div><div class="ecl-col-8">Temu</div></div>
    <div class="ecl-row"><div>DSA enforcement actions</div><ul><li>17.11.2026: preliminary findings (<a href="${url}">press release</a>)</li></ul></div></div>`;
  const title = "The Commission issues preliminary findings concerning Temu";
  const issuerText = "The Commission has issued preliminary findings following an investigation of the marketplace's trader checks. The platform may respond to the findings. No final decision has been adopted in this proceeding.";
  const detail = `<link rel="canonical" href="${url}"><h1>${title}</h1>
    <ul><li class="ecl-page-header__meta-item">PRESS RELEASE</li><li class="ecl-page-header__meta-item">Publication 17 November 2026</li></ul>
    <div class="cnt-main-body"><p>${issuerText}</p><blockquote>Do not retain these third-party words.</blockquote></div>
    <p>Last update: 23 November 2026</p>`;
  const previous = [getGlobalDispatcher(), config.allowPrivateNetworkFetch, config.egressProxyUrl] as const;
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  config.allowPrivateNetworkFetch = true;
  config.egressProxyUrl = null;
  try {
    const licence = new URL(euMarketplaceLicense);
    agent.get(licence.origin).intercept({ path: licence.pathname }).reply(200, `<div class="content_main_wrapper">
      Unless otherwise indicated, content owned by the EU on this website is licensed under the Creative Commons Attribution 4.0 International licence.
      Reuse is allowed, provided appropriate credit is given and changes are indicated.</div>`).times(2);
    agent.get(pathIndex.origin).intercept({ path: pathIndex.pathname }).reply(200, catalogue).times(2);
    agent.get(pathIndex.origin).intercept({ path: new URL(url).pathname }).reply(200, detail).times(2);
    assert.equal((await collectSource(id)).created, 1);
    assert.equal((await collectSource(id)).created, 0);
    const [row] = await sql`SELECT id,title,url,publication_time,excerpt,body_text,backfill FROM articles WHERE source_id=${id}`;
    assert.deepEqual({ title: row?.title, url: row?.url, publicationTime: row?.publication_time, backfill: row?.backfill },
      { title, url, publicationTime: "2026-11-17", backfill: true });
    assert.equal(row?.excerpt ?? row?.body_text, issuerText);
    const material = await loadAnalyzeInput(row!.id);
    assert.equal(material?.materialScope, "excerpt");
    assert.equal(material?.bodyText, issuerText);
    assert.equal(awaitsMaterial(material!), false, "bounded original evidence does not request a generic full body");
    const [source] = await sql`SELECT name,site_fulltext,syndicate_fulltext FROM sources WHERE id=${id}`;
    assert.match(source!.name, /^欧盟委员会 · Digital Strategy/);
    assert.equal(source!.site_fulltext || source!.syndicate_fulltext, false);
    agent.get(licence.origin).intercept({ path: licence.pathname }).reply(200, '<div class="content_main_wrapper">Server inaccessibility</div>');
    const registered = publicSources.find(entry => entry.id === id)!;
    await assert.rejects(fetchWebList(registered as never), /使用及署名条款有变化/);
    agent.assertNoPendingInterceptors();
  } finally {
    setGlobalDispatcher(previous[0]);
    config.allowPrivateNetworkFetch = previous[1];
    config.egressProxyUrl = previous[2];
    await agent.close();
  }
});

test("the RappelConso trial requires explicit registration and collects without publication or model processing", async t => {
  const id = "echo-fr-rappelconso-online";
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-23T10:00:00Z") });
  assert.equal(await getPermission(id), null, "regular catalogue registration skips the isolated trial");
  await registerPublicSources([id]);
  await registerPublicSources([id]);
  const permission = await getPermission(id);
  assert.equal(permission?.revision, 1);
  assert.deepEqual(permission?.capabilities, ["collect", "store_body"]);
  assert.match(permission?.evidence ?? "", /Licence Ouverte v2\.0/);
  const [registered] = await sql`SELECT participation_mode, site_fulltext, syndicate_fulltext FROM sources WHERE id=${id}`;
  assert.deepEqual({ ...registered }, { participation_mode: "isolated", site_fulltext: false, syndicate_fulltext: false });
  assert.ok(!(await dueSources()).includes(id));

  const previous = [getGlobalDispatcher(), config.allowPrivateNetworkFetch, config.egressProxyUrl] as const;
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  config.allowPrivateNetworkFetch = true;
  config.egressProxyUrl = null;
  try {
    const feed = new URL(rappelConsoRecords);
    const record = { id: 24116, numero_fiche: "2026-11-0125", numero_version: 1, date_publication: "2026-11-20T15:01:31+00:00",
      libelle: "friton de canard", zone_geographique_de_vente: "france entière", motif_rappel: "vs insuffisante",
      distributeurs: "vendu en remise directe au magasin et sur bienmanger.com",
      conduites_a_tenir_par_le_consommateur: "ne plus consommer", lien_vers_la_fiche_rappel: "https://rappel.conso.gouv.fr/fiche-rappel/24116/interne" };
    agent.get(feed.origin).intercept({ path: (path: string) => {
      const requested = new URL(path, feed.origin);
      return requested.pathname === feed.pathname && requested.searchParams.get("limit") === "100"
        && requested.searchParams.get("where") === "date_publication >= date'2026-11-09'"
        && !requested.searchParams.get("select")?.includes("numero_contact");
    } }).reply(200, { total_count: 1, results: [record] }).times(2);
    assert.equal((await collectSource(id)).created, 1);
    assert.equal((await collectSource(id)).created, 0);
    const [item] = await sql`SELECT id, published_at, source_updated_at, body_text FROM articles WHERE source_id=${id}`;
    assert.equal(item?.published_at?.toISOString(), "2026-11-20T15:01:31.000Z");
    assert.equal(item?.source_updated_at?.toISOString(), "2026-11-20T15:01:31.000Z");
    assert.match(item?.body_text ?? "", /bienmanger\.com/);
    assert.ok(!(await modelPlan()).ids.includes(item!.id));
    assert.equal((await sql`SELECT 1 FROM publications WHERE article_id=${item!.id}`).length, 0);
    agent.assertNoPendingInterceptors();
  } finally {
    setGlobalDispatcher(previous[0]);
    config.allowPrivateNetworkFetch = previous[1];
    config.egressProxyUrl = previous[2];
    await agent.close();
  }
});

test("the local timer can recover the missed issue holding an item released after its arrival-day cutoff", async () => {
  const sourceId = "echo-hk-product-notices";
  await registerPublicSources([sourceId]);
  const arrival = new Date("2026-11-20T23:45:00Z"), release = new Date("2026-11-21T00:00:00Z");
  const issueEnd = new Date("2026-11-22T00:00:00Z");
  const { articleId, backfill } = await upsertMaterial({ sourceId, url: "https://example.invalid/timer-missed-release-day",
    title: "过了截稿才开放的原文", bodyText: "Exact fixture text for the report", bodyStatus: "ok",
    publishedAt: arrival, discoveredAt: arrival, via: "fetch" });
  assert.equal(backfill, false);
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected)
            VALUES (${articleId}, 1, 'rule', 'pass', 'ai-commerce', '已核对标题', '已核对摘要', 90, true)`;
  const publication = await publishArticle(articleId, { releasedAt: release });
  assert.equal(publication?.selected, true);
  assert.deepEqual((await candidates(release, issueEnd)).map(item => item.itemId), [articleId]);

  const checked = new Date("2026-11-23T01:00:00Z");
  const result = await dueDailies(checked);
  assert.equal(result.due, "2026-11-23");
  assert.ok(result.issued.includes("2026-11-22"), "the next timer run recovers the issue in which readers could first see the item");
  const reports = await sql`SELECT key, content FROM reports WHERE kind='daily' AND key BETWEEN '2026-11-21' AND '2026-11-23' ORDER BY key`;
  assert.deepEqual(reports.filter(r => r.content.leadItemId === articleId).map(r => r.key), ["2026-11-22"]);
  assert.ok(!(await dueDailies(checked)).issued.includes("2026-11-22"));
});

test("registering the excerpt scope preserves stored Shopware judgements and permissions", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: catalogReviewComplete });
  const entry = publicSources.find(source => source.id === "echo-shopware-merchant-ai")!;
  const { materialScope: _, ...legacy } = entry.config as Record<string, unknown>;
  const [source] = await sql`SELECT updated_at FROM sources WHERE id=${entry.id}`;
  await updateSource(entry.id, { version: source!.updated_at.toISOString(), patch: { config: legacy }, reason: "registered before excerpt scope" }, "test-operator");
  const prior = (await getPermission(entry.id))!;
  await updatePermission(entry.id, { ...prior, expectedRevision: prior.revision, state: "approved",
    capabilities: entry.capabilities, reason: "seed already analysed material" }, "test-operator");
  const body = "Official version text. The cleanup only runs where scheduled tasks are consumed.";
  const material = { sourceId: entry.id, url: "https://github.com/shopware/shopware/releases/tag/v6.7.12.0", title: "Shopware v6.7.12.0",
    bodyText: body, excerpt: body.slice(0, 20), bodyStatus: "ok" as const, via: "fetch" as const };
  const { articleId } = await upsertMaterial(material);
  const [receipt] = await sql`INSERT INTO receipts(logical_key,service,purpose,status,request,response)
    VALUES('shopware-excerpt-upgrade','test','score_article','completed','{}','{"attentionScore":50}') RETURNING *`;
  const [analysis] = await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,score,receipt_ids)
    VALUES(${articleId},1,'model','pass',50,${[receipt!.id]}) RETURNING *`;
  await sql`UPDATE articles SET processing_state='analyzed' WHERE id=${articleId}`;
  const [oldArticle] = await sql`SELECT * FROM articles WHERE id=${articleId}`;
  const approved = (await getPermission(entry.id))!;
  await updatePermission(entry.id, { ...approved, expectedRevision: approved.revision, state: "revoked",
    capabilities: [], reason: "manual revocation" }, "test-operator");
  const permission = await getPermission(entry.id);
  assert.equal((await loadAnalyzeInput(articleId))!.materialScope, undefined);
  await registerPublicSources();
  await registerPublicSources();
  assert.equal((await loadAnalyzeInput(articleId))!.materialScope, "excerpt");
  assert.deepEqual((await sql`SELECT * FROM articles WHERE id=${articleId}`)[0], oldArticle);
  assert.deepEqual((await sql`SELECT * FROM analyses WHERE article_id=${articleId}`).map(row => ({ ...row })), [{ ...analysis }]);
  assert.deepEqual((await sql`SELECT * FROM receipts WHERE id=${receipt!.id}`)[0], receipt);
  assert.deepEqual(await getPermission(entry.id), permission);
  assert.equal((await sql`SELECT count(*)::int AS n FROM audit_log WHERE actor='echo-public-sources' AND action='source.update' AND subject=${"source:" + entry.id}`)[0]!.n, 1);
});

test("summary configuration upgrades preserve withdrawn permissions and do not replace an operator's changed source", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: catalogReviewComplete });
  const entries = publicSources.filter(entry => entry.kind === "json_list");
  const permissions = await Promise.all(entries.map(entry => getPermission(entry.id)));
  for (const entry of entries) {
    const { fetchPublicContent: _policy, ...oldConfig } = entry.config as Record<string, unknown>;
    const [row] = await sql`SELECT updated_at FROM sources WHERE id=${entry.id}`;
    await updateSource(entry.id, { version: row!.updated_at.toISOString(), patch: { config: { ...oldConfig, summaryIsBody: true }, enabled: false }, reason: "legacy fixture" }, "test-operator");
  }
  await registerPublicSources();
  await registerPublicSources();
  for (const [index, entry] of entries.entries()) {
    const [row] = await sql`SELECT config,enabled FROM sources WHERE id=${entry.id}`;
    assert.equal(row!.config.summaryIsBody, false);
    assert.equal(row!.config.fetchPublicContent, false);
    assert.equal(row!.enabled, false);
    assert.deepEqual(await getPermission(entry.id), permissions[index]);
    assert.deepEqual(row!.config, entry.config);
    assert.equal((await sql`SELECT count(*)::int AS n FROM audit_log WHERE actor='echo-public-sources' AND action='source.update' AND subject=${"source:" + entry.id}`)[0]!.n, 1);
  }
  const entry = entries[0]!;
  const [row] = await sql`SELECT updated_at FROM sources WHERE id=${entry.id}`;
  await updateSource(entry.id, { version: row!.updated_at.toISOString(), patch: { config: { ...entry.config, publishedAfter: "2026-11-01T00:00:00Z" } } }, "test-operator");
  await assert.rejects(registerPublicSources(), /已有配置不同/);
  const [preserved] = await sql`SELECT config FROM sources WHERE id=${entry.id}`;
  assert.equal(preserved!.config.publishedAfter, "2026-11-01T00:00:00Z");
});

test("official abstracts reach analysis as summaries without requesting an unlicensed body", async () => {
  const previousDispatcher = getGlobalDispatcher();
  const previousPrivate = config.allowPrivateNetworkFetch;
  const previousProxy = config.egressProxyUrl;
  const agent = new MockAgent(); agent.disableNetConnect(); setGlobalDispatcher(agent);
  config.allowPrivateNetworkFetch = true; config.egressProxyUrl = null;
  const entry = publicSources.find(row => row.id === "echo-us-federal-register-commerce")!;
  const source = { ...entry, id: "summary-policy-test", config: { ...entry.config, url: "https://summary.example/list" }, participation_mode: "editorial", uses: [] };
  try {
    await createSource({ id: source.id, name: "Agency abstract fixture", kind: source.kind, config: source.config, tier: "T1" }, "test-operator");
    await updatePermission(source.id, { expectedRevision: 0, state: "approved", capabilities: entry.capabilities,
      validFrom: "2026-01-01T00:00:00Z", expiresAt: "2099-01-01T00:00:00Z", bodyRetentionDays: null, evidence: "offline fixture", reason: "offline fixture" }, "test-operator");
    const abstract = "The agency changes international postal merchandise entry requirements.";
    agent.get("https://summary.example").intercept({ path: "/list" }).reply(200, { results: [{ title: "Mail entry changes", abstract,
      document_number: "fixture", publication_date: "2026-11-22", html_url: "https://www.federalregister.gov/documents/2026/11/22/fixture" }] });
    const [candidate] = await fetchJsonList(source as never);
    assert(candidate);
    assert.equal(candidate.bodyText, null);
    assert.equal(candidate.bodyStatus, "none");
    assert.equal(candidate.excerpt, abstract);
    const { articleId } = await upsertMaterial({ ...candidate, sourceId: source.id, via: "fetch" });
    const input = (await loadAnalyzeInput(articleId))!;
    assert.equal(awaitsMaterial(input), false);
    for (const text of [renderContext(input), buildScoreInput(input), buildMaterial(input)]) {
      assert.match(text, /仅摘要/); assert.doesNotMatch(text, /【完整正文】|【材料质量】完整正文/);
    }
    assert(await queueProcessing(articleId), "the summary queues analysis despite having no fetch_body permission");
    const jobs = await sql`SELECT name FROM pgboss.job WHERE data->>'articleId'=${articleId}`;
    assert.deepEqual(jobs.map(row => row.name), ["content.analyze"]);
    agent.assertNoPendingInterceptors();
  } finally {
    config.allowPrivateNetworkFetch = previousPrivate; config.egressProxyUrl = previousProxy;
    setGlobalDispatcher(previousDispatcher); await agent.close();
  }
});

test("Bagisto versions retain dated merchant changes and AI prerequisites without promoting unreleased work", t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-22T00:00:00Z") });
  const version = (number: string, date: string, content: string) => `## **v${number} (${date})** - *Release*\n\n${content}\n\n`;
  const input = "# CHANGELOG for v2.5\n\n## Unreleased\n\n- A future AI assistant.\n\n"
    + version("2.5.2", "18th of November 2026", "- Admin addresses now use the customer's channel settings.\n- Notifications require a running worker.")
    + version("2.5.0", "6th of October 2026", "- Requires PHP 8.4.\n- Magic AI now reports invalid API keys.\n- Review translation treats shopper text as data.\n\n```js\nprivateCode()\n```\n\n![Brand](logo.png)")
    + version("2.6.0", "20th of November 2099", "- Future release.")
    + version("2.4.9", "31st of November 2026", "- Invalid date.")
    + "## v2.4.8 (November 2026) - Release\n\n- Month-only publication.\n";
  const notes = bagistoReleases(input);
  assert.deepEqual(notes.map(row => row.publicationTime), ["2026-11-18", "2026-10-06"]);
  assert.equal(notes[0]!.url, "https://github.com/bagisto/bagisto/blob/HEAD/CHANGELOG.md#:~:text=v2.5.2");
  assert.match(notes[0]!.bodyText!, /require a running worker/);
  assert.match(notes[1]!.bodyText!, /PHP 8.4/);
  assert.match(notes[1]!.bodyText!, /invalid API keys/);
  assert(!notes.some(row => /future AI|Future release|Invalid date|Month-only|privateCode|logo.png/.test(row.bodyText!)));
  assert.equal(bagistoReleases(input.replace("channel settings", "channel's allowed countries"))[0]!.url, notes[0]!.url);
  assert.deepEqual(bagistoReleases("# CHANGELOG for v2.5\n" + version("2.5.2", "18th of November 2026", "- © Other publisher. All rights reserved.")), []);
  assert.throws(() => bagistoReleases("Last updated today"), /版本记录/);
});

test("Bagisto normal source reads stop if the license changes or the publisher refuses access", async () => {
  const previousDispatcher = getGlobalDispatcher();
  const previousPrivate = config.allowPrivateNetworkFetch;
  const previousProxy = config.egressProxyUrl;
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  config.allowPrivateNetworkFetch = true;
  config.egressProxyUrl = null;
  try {
    const source = publicSources.find(entry => entry.id === "echo-bagisto-merchant-releases")!;
    const host = agent.get("https://raw.githubusercontent.com");
    const path = "/bagisto/bagisto/HEAD/";
    host.intercept({ path: path + "LICENSE" }).reply(200, "All rights reserved.");
    await assert.rejects(fetchWebList(source as never), /使用条款有变/);
    host.intercept({ path: path + "LICENSE" }).reply(403, "Access refused");
    await assert.rejects(fetchWebList(source as never), /HTTP 403/);
    host.intercept({ path: path + "LICENSE" }).reply(200, await readFile(bagistoNoticeFile, "utf8"));
    host.intercept({ path: path + "CHANGELOG.md" }).reply(503, "Unavailable");
    await assert.rejects(fetchWebList(source as never), /HTTP 503/);
    agent.assertNoPendingInterceptors();
  } finally {
    config.allowPrivateNetworkFetch = previousPrivate;
    config.egressProxyUrl = previousProxy;
    setGlobalDispatcher(previousDispatcher);
    await agent.close();
  }
});

test("WooCommerce reads the versioned stable changelog and stops before content if its licence changes", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-24T11:00:00Z") });
  const source = publicSources.find(entry => entry.id === "echo-woocommerce-stable-releases");
  assert.ok(source, "register a WooCommerce stable release source");
  assert.deepEqual(unsupportedConfig(source.kind, source.config), []);
  const previous = [getGlobalDispatcher(), config.allowPrivateNetworkFetch, config.egressProxyUrl] as const;
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  config.allowPrivateNetworkFetch = true;
  config.egressProxyUrl = null;
  try {
    const api = new URL(String(source.config.url));
    const directory = agent.get("https://api.wordpress.org");
    const svn = agent.get("https://plugins.svn.wordpress.org");
    const tagged = "/woocommerce/tags/11.3.1/";
    const stable = { version: "11.3.1", download_link: "https://downloads.wordpress.org/plugin/woocommerce.11.3.1.zip",
      last_updated: "2026-11-24 9:00pm GMT" };
    const discover = (fields = stable) => directory.intercept({ path: api.pathname + api.search }).reply(200, fields);
    const license = await readFile(new URL("../site/pages/licenses/woocommerce.txt", import.meta.url), "utf8");
    const readme = `=== WooCommerce ===
Stable tag: 11.3.0
License: GPLv3
License URI: https://www.gnu.org/licenses/gpl-3.0.html

== Description ==
* Fix - Generic checkout promotion outside the changelog.

== Changelog ==
= 11.4.0-dev 2026-XX-XX =
* Add - An upcoming checkout improvement.
= 11.3.1 2026-11-19 =
* Fix - Calculate tax rates for named states in classic checkout.
* Fix - Respect coupon settings for existing carts.
* Dev - Run an internal lint step.
= 11.3.0 2026-11-11 =
* Fix - A different checkout change.
== Upgrade Notice ==
* Fix - Unrelated promotional copy.
`;
    const approved = (notes = readme) => {
      discover();
      svn.intercept({ path: tagged + "license.txt" }).reply(200, license);
      svn.intercept({ path: tagged + "readme.txt" }).reply(200, notes);
    };

    discover();
    svn.intercept({ path: tagged + "license.txt" }).reply(200, "All rights reserved.");
    await assert.rejects(fetchWebList(source as never), /使用条款有变/);
    discover({ ...stable, download_link: "https://downloads.wordpress.org/plugin/woocommerce.11.3.0.zip" });
    await assert.rejects(fetchWebList(source as never), /稳定版本/);

    approved();
    const first = await fetchWebList(source as never);
    approved();
    assert.deepEqual(await fetchWebList(source as never), first);
    assert.equal(first.length, 1);
    const item = first[0]!;
    assert.equal(item.publicationTime, "2026-11-19");
    assert.equal(item.url, "https://plugins.svn.wordpress.org" + tagged + "readme.txt");
    assert.match(item.bodyText!, /named states in classic checkout/);
    assert.match(item.bodyText!, /coupon settings/);
    assert.doesNotMatch(item.bodyText!, /promotion|upcoming|internal lint|different checkout/);
    assert.equal(licensedOriginal(source.name, item.url, item.title)?.license, "GPLv3 或更新版本");
    assert.equal(licensedOriginal(source.name, "https://developer.woocommerce.com/releases/", item.title), null);

    approved(readme.replace("2026-11-19", "2026-11-31"));
    await assert.rejects(fetchWebList(source as never), /原刊日/);
    agent.assertNoPendingInterceptors();
  } finally {
    setGlobalDispatcher(previous[0]);
    config.allowPrivateNetworkFetch = previous[1];
    config.egressProxyUrl = previous[2];
    await agent.close();
  }
});

const shopwareVersion = (version: string, date: string, label = "") => `<section>
  <a href="/shopware/shopware/releases/tag/v${version}">Release v${version}</a><span class="Label">${label}</span>
  <div>release-bot released this <relative-time datetime="${date}"></relative-time></div>
  <div>Verified commit <relative-time datetime="2026-11-01T02:03:04Z"></relative-time></div></section>`;

test("Shopware matches published versions to scoped AI text and preserves publication instants and prerequisites", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-22T00:00:00Z") });
  const index = `<section>${shopwareVersion("6.7.16.0", "2026-11-02T11:18:11Z")}
    ${shopwareVersion("6.7.15.1", "2026-10-07T07:34:31Z")}
    ${shopwareVersion("6.7.17.0", "2026-11-20T12:00:00Z", "Pre-release")}
    ${shopwareVersion("6.7.18.0", "2099-11-20T12:00:00Z")}</section>`;
  const raw = `# 6.7.19.0 (upcoming)
### MCP future work
Not yet available.
# 6.7.18.0
### MCP future release
Not yet published.
# 6.7.17.0
## Previous version context
### MCP preview
Not a stable release.
# 6.7.16.0
### An unset MCP allowlist no longer grants unrestricted access
Existing integrations lose access until capabilities are explicitly selected. Administrators bypass this allowlist; integrations never do.
### Unrelated mail rendering change
Do not mistake this for an AI feature.
### Stored MCP tool results are removed after 24 hours
Large results may contain customer and order data. The cleanup only runs where scheduled tasks are consumed.

${"Additional documented AI condition. ".repeat(220)}

The final condition must also remain visible. Integration permissions must include \`<entity>:read\`.

\`\`\`js
uncollectedCode()
\`\`\`
![Screenshot](image.png)
# 6.7.14.0
### MCP old unlisted release
This release is absent from the publication index.`;
  const items = shopwareReleases(index, raw);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.publicationTime, "2026-11-02T11:18:11.000Z");
  assert.equal(items[0]!.publishedAt?.toISOString(), "2026-11-02T11:18:11.000Z");
  assert.equal(items[0]!.url, "https://github.com/shopware/shopware/releases/tag/v6.7.16.0");
  assert.match(items[0]!.bodyText!, /code examples, images and other release changes are omitted/);
  assert.match(items[0]!.bodyText!, /integrations never do/);
  assert.match(items[0]!.bodyText!, /only runs where scheduled tasks are consumed/);
  assert.match(items[0]!.bodyText!, /final condition must also remain visible/);
  assert.doesNotMatch(items[0]!.bodyText!, /Not yet|Not a stable|Do not mistake|uncollectedCode|image.png|old unlisted|Previous version context/);
  const permission = (await getPermission("echo-shopware-merchant-ai"))!;
  await updatePermission("echo-shopware-merchant-ai", {
    ...permission, expectedRevision: permission.revision, state: "approved",
    capabilities: ["collect", "store_body", "send_model", "publish_summary"], reason: "material fixture after withdrawal verification",
  }, "test-operator");
  const material = { ...items[0]!, sourceId: "echo-shopware-merchant-ai", via: "fetch" as const };
  const first = await upsertMaterial(material);
  const input = (await loadAnalyzeInput(first.articleId))!;
  const modelInputs = (a: typeof input) => [JSON.parse(prefilterUser(a)), buildScoreInput(a), buildMaterial(a),
    understandUser(a), buildArticlePrompt(translateInputOf(a))] as string[];
  assert.equal(input.materialScope, "excerpt");
  for (const text of modelInputs(input)) {
    assert.match(text, /原文节选/);
    assert.doesNotMatch(text, /【完整正文】|【材料质量】完整正文/);
    assert.match(text, /only runs where scheduled tasks are consumed/);
    assert.match(text, /final condition must also remain visible/);
    assert(text.includes("<entity>:read"));
  }
  const oldInput = { ...input, materialScope: undefined };
  assert.doesNotMatch(buildArticlePrompt(translateInputOf(oldInput)), /final condition must also remain visible/);
  assert.match(buildScoreInput(oldInput), /【完整正文】/);
  const short = await upsertMaterial({ ...material, url: "https://github.com/shopware/shopware/releases/tag/v6.7.12.5",
    bodyText: null, bodyHtml: null, bodyStatus: "none", excerpt: "Only the index description was available." });
  const summary = (await loadAnalyzeInput(short.articleId))!;
  assert.equal(summary.materialScope, "summary");
  assert.match(buildScoreInput(summary), /【仅摘要（未提供完整原文）】\nOnly the index description was available\./);
  for (const text of modelInputs({ ...input, bodyText: "x".repeat(MAX_BODY_CHARS) + "outside-the-budget" })) {
    assert.match(text, /后文未提供/);
    assert.doesNotMatch(text, /outside-the-budget/);
  }
  assert.deepEqual(unsupportedConfig("web_list", { materialScope: "full" }), ["materialScope"]);
  assert.deepEqual(unsupportedConfig("rss", { materialScope: "excerpt" }), ["materialScope"]);
  assert.equal((await upsertMaterial(material)).created, false);
  const revised = shopwareReleases(index, raw.replace("24 hours", "12 hours"))[0]!;
  await upsertMaterial({ ...revised, sourceId: material.sourceId, via: "fetch" });
  const [stored] = await sql`SELECT url, published_at, publication_time, revision, body_text FROM articles WHERE id=${first.articleId}`;
  assert.equal(stored!.revision, 2);
  assert.equal(stored!.url, items[0]!.url);
  assert.equal(stored!.published_at.toISOString(), items[0]!.publishedAt!.toISOString());
  assert.match(stored!.body_text, /after 12 hours/);
  assert.throws(() => shopwareReleases(index.replace("released this", "committed this"), raw), /发布时间/);
  assert.throws(() => shopwareReleases("Maintenance", raw), /发布目录/);
  assert.deepEqual(shopwareReleases(index, raw.replace("# 6.7.16.0\n", "# 6.7.16.0\nCopyright © Another publisher\n")), []);
});

test("Shopware's normal source uses only the licensed document and public release page and fails visibly on refusal or changed terms", async () => {
  const previousDispatcher = getGlobalDispatcher();
  const previousPrivate = config.allowPrivateNetworkFetch;
  const previousProxy = config.egressProxyUrl;
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  config.allowPrivateNetworkFetch = true;
  config.egressProxyUrl = null;
  try {
    const source = publicSources.find(entry => entry.id === "echo-shopware-merchant-ai")!;
    assert.deepEqual(unsupportedConfig("web_list", source.config), []);
    const raw = agent.get("https://raw.githubusercontent.com");
    const path = "/shopware/shopware/trunk/";
    raw.intercept({ path: path + "LICENSE" }).reply(200, "All rights reserved.");
    await assert.rejects(fetchWebList(source as never), /使用条款有变/);
    raw.intercept({ path: path + "LICENSE" }).reply(403, "Access refused");
    await assert.rejects(fetchWebList(source as never), /HTTP 403/);
    const expected = await readFile(shopwareNoticeFile, "utf8");
    const index = agent.get("https://github.com");
    raw.intercept({ path: path + "LICENSE" }).reply(200, expected);
    index.intercept({ path: "/shopware/shopware/releases" }).reply(429, "Slow down");
    await assert.rejects(fetchWebList(source as never), /HTTP 429/);
    raw.intercept({ path: path + "LICENSE" }).reply(200, expected);
    index.intercept({ path: "/shopware/shopware/releases" }).reply(200, shopwareVersion("6.7.16.0", "2026-11-02T11:18:11Z"));
    raw.intercept({ path: path + "RELEASE_INFO-6.7.md" }).reply(503, "Unavailable");
    await assert.rejects(fetchWebList(source as never), /HTTP 503/);
    raw.intercept({ path: path + "LICENSE" }).reply(200, expected);
    index.intercept({ path: "/shopware/shopware/releases" }).reply(200, shopwareVersion("6.7.16.0", "2026-11-02T11:18:11Z"));
    raw.intercept({ path: path + "RELEASE_INFO-6.7.md" }).reply(200, "# 6.7.16.0\n## New features\n### MCP product categories\nRequires an integration allowlist.\n");
    const collected = await fetchWebList(source as never);
    assert.equal(collected.length, 1);
    assert.match(collected[0]!.bodyText!, /Requires an integration allowlist/);
    agent.assertNoPendingInterceptors();
  } finally {
    config.allowPrivateNetworkFetch = previousPrivate;
    config.egressProxyUrl = previousProxy;
    setGlobalDispatcher(previousDispatcher);
    await agent.close();
  }
});

test("Vercel Shop selects documented agent engine changes across stable releases and excludes index prose", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-23T06:00:00Z") });
  const indexSection = (version: string, date: string, label = "") => `<section>
    <a href="/vercel/shop/releases/tag/template%40${version}">Vercel Shop</a>
    <a href="/vercel/shop/releases/tag/template@${version}">tag link</a>
    <span class="Label">${label}</span>
    <div>released this <relative-time datetime="${date}"></relative-time></div>
    <div>Verified commit <relative-time datetime="2026-11-01T02:03:04Z"></relative-time></div>
    <div class="markdown-body">Unlicensed release prose, including an unrelated marketing promise.
      <a href="/vercel/shop/releases/tag/template@2026.10.1">old announcement</a>
      <p>released this <relative-time datetime="2026-11-01T00:00:00Z"></relative-time></p>
    </div>
  </section>`;
  const index = `<section>${indexSection("2026.11.4", "2026-11-22T12:00:00Z")}
    ${indexSection("2026.11.3", "2026-11-21T23:02:13Z")}
    ${indexSection("2026.11.2", "2026-11-15T14:23:12Z")}
    ${indexSection("2026.11.5", "2026-11-23T04:00:00Z", "Pre-release")}
    ${indexSection("2026.11.6", "2026-11-24T02:00:00Z")}</section>`;
  const license = "Reviewed MIT terms and copyright";
  const toUrl = (version: string, file: string) => `https://raw.githubusercontent.com/vercel/shop/template%40${version}/${file}`;
  const records = new Map<string, string>();
  for (const [version, eve] of [["2026.11.4","1.1.2"], ["2026.11.3","1.1.0"], ["2026.11.2","0.87.0"]] as const) {
    records.set(toUrl(version,"LICENSE"), license);
    records.set(toUrl(version,"package.json"), JSON.stringify({name:"vercel-shop",version,dependencies:{eve,anotherDependency:"2.0.0"}}));
  }
  records.set(toUrl("2026.11.3","README.md"), `# Vercel Shop

- Shop Agent for product discovery and cart updates, opt-in.
- Unrelated shipping promise from a different section.

Shop Agent is disabled by default. Configure the AI service before enabling it.

Read a commercial blog for unrelated announcements.`);
  const requests = new Set<string>();
  const read = async (url: string) => {
    requests.add(url);
    assert.ok(records.has(url), `unreviewed request ${url}`);
    return records.get(url)!;
  };
  const [item, extra] = await vercelShopReleases(index, license, read);
  assert.ok(item);
  assert.equal(extra, undefined);
  assert.equal(item.url, "https://github.com/vercel/shop/releases/tag/template@2026.11.3");
  assert.equal(item.publicationTime, "2026-11-21T23:02:13.000Z");
  assert.match(item.bodyText!, /Eve 1\.1\.0/);
  assert.match(item.bodyText!, /preceding stable template 2026\.11\.2 specifies Eve 0\.87\.0/);
  assert.match(item.bodyText!, /product discovery and cart updates/);
  assert.match(item.bodyText!, /disabled by default/);
  assert.doesNotMatch(item.bodyText! + item.excerpt, /unlicensed|marketing promise|commercial blog|shipping promise|anotherDependency|commit/i);
  assert.deepEqual(requests, new Set(records.keys()));
  requests.clear();
  records.set(toUrl("2026.11.3","LICENSE"), "All rights reserved");
  await assert.rejects(vercelShopReleases(index, license, read), /使用条款有变/);
  assert(!requests.has(toUrl("2026.11.3","README.md")));
  assert(!requests.has(toUrl("2026.11.3","package.json")));
  await assert.rejects(vercelShopReleases(index.replaceAll("released this", "committed this"), license, read), /发布时间/);
});

test("Chinese source scopes reject unrelated headlines, other hosts and uninstalled readers", async () => {
  const ministry = publicSources.find(entry => entry.id === "echo-cn-mofcom-commerce")!;
  const postal = publicSources.find(entry => entry.id === "echo-hk-postal-services")!;
  const postalRow = {config: postal.config} as never;
  const candidate = (title: string, excerpt: string) => ({title, excerpt, url: "https://example.test/n"}) as never;
  assert(!noiseFiltered(candidate("寄往西班牙的郵遞服務延誤", "服務受影響"), postalRow));
  assert(!noiseFiltered(candidate("香港郵政四月十三日起調整主要郵費", "收費將調整"), postalRow));
  assert(!noiseFiltered(candidate("恢復寄往中東及若干目的地的特快專遞及空郵包裹服務", "可重新寄送"), postalRow));
  assert(noiseFiltered(candidate("郵票發行資訊", "了解其他郵遞服務"), postalRow));
  assert(noiseFiltered(candidate("立法會：郵政服務的未來發展", "討論議案"), postalRow));
  assert.deepEqual(unsupportedConfig("rss", {ingestNoiseFilter: {requireTitleAny: []}}), ["ingestNoiseFilter.requireTitleAny"]);
  assert.deepEqual(unsupportedConfig("web_list", ministry.config), []);
  await assert.rejects(fetchWebList({ ...ministry, config: { ...ministry.config, url: "https://elsewhere.invalid/" } } as never), /只能读取商务部/);
  installModules([]);
  try {
    assert.deepEqual(unsupportedConfig("web_list", ministry.config), ["adapter=mofcom_originals"]);
    await assert.rejects(fetchWebList(ministry as never), /未安装/);
  } finally {
    installModules(SERVER_MODULES);
  }
});

test("Hong Kong product notices require a concrete product and local measure, excluding crime and unconfirmed dates", t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-22T00:00:00Z") });
  const notice = {
    url: "https://www.info.gov.hk/gia/general/202611/20/P2026111800561.htm", title: "一款電磁爐禁止在港供應（附圖）",
    publishedAt: new Date("2026-11-20T03:15:00Z"), publicationTime: "2026-11-20T03:15:00.000Z",
    bodyHtml: '<p>機電工程署今日公布，即日起不得在本港供應以下產品。</p><table><tr><th>品牌</th><th>型號</th></tr><tr><td>測試牌</td><td>DEMO-123</td></tr></table><img src="https://other.test/photo.jpg"><a href="https://other.test/attachment.pdf">相關附件</a>',
    media: [{ kind: "image" as const, url: "https://other.test/photo.jpg" }],
  };
  const [retained] = hongKongProductNotices([notice]);
  assert.equal(retained!.publicationTime, "2026-11-20T03:15:00.000Z");
  assert.equal(retained!.bodyHtml, null);
  assert.deepEqual(retained!.media, []);
  assert.doesNotMatch(JSON.stringify(retained), /other\.test|<img|attachment\.pdf/);
  assert.match(retained!.bodyText!, /本港供應/);
  assert.match(retained!.bodyText!, /DEMO-123/);
  const unsuitable = [
    { ...notice, title: "香港海關拘捕一名停售冒牌物品人士" },
    { ...notice, bodyHtml: notice.bodyHtml + '<p>行動中拘捕一人，案件仍在調查。</p>' },
    { ...notice, title: "政府舉行零售業座談會" },
    { ...notice, title: "取消回收一款電磁爐" },
    { ...notice, url: "https://www.news.gov.hk/chi/2026/11/product.html" },
    { ...notice, bodyHtml: '<p>機電工程署即日起禁止在港供應不合格產品。</p>' },
    { ...notice, bodyHtml: '<p>產品名稱：測試電器。加拿大要求回收該產品，香港沒有要求回收。</p>' },
    { ...notice, publishedAt: null, publicationTime: null },
    { ...notice, publishedAt: new Date("2026-11-23T00:00:00Z"), publicationTime: "2026-11-23T00:00:00.000Z" },
    { ...notice, bodyHtml: null },
    { ...notice, bodyHtml: notice.bodyHtml + '<p>© Other publisher, all rights reserved.</p>' },
  ];
  assert.deepEqual(hongKongProductNotices(unsuitable), []);
  const announced = { ...notice, title: "一款冰箱停止在港供應", bodyHtml: '<p>產品名稱：測試牌冰箱。進口商公布，十二月一日起停止在港供應該產品。</p>' };
  assert.equal(hongKongProductNotices([announced]).length, 1, "a future effective date does not change the already-published notice's date");
});

test("Hong Kong pilot reads only licensed RSS text and exposes attribution and original links through normal public exits", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-22T00:00:00Z") });
  const previousDispatcher = getGlobalDispatcher();
  const previousPrivate = config.allowPrivateNetworkFetch;
  const previousProxy = config.egressProxyUrl;
  const agent = new MockAgent(); agent.disableNetConnect(); setGlobalDispatcher(agent);
  config.allowPrivateNetworkFetch = true; config.egressProxyUrl = null;
  const source = { ...publicSources.find(row => row.id === "echo-hk-product-notices")!, uses: [], participation_mode: "editorial" as const };
  const url = "https://www.info.gov.hk/gia/general/202611/20/P2026111800561.htm";
  const app = await buildApp();
  try {
    assert.deepEqual(unsupportedConfig("web_list", source.config), []);
    const item = (title: string, date: string) => `<item><title>${title}</title><link>${url}</link><pubDate>${date}</pubDate><description><![CDATA[<p>機電工程署即日起禁止在港供應以下產品。</p><p>產品名稱：測試牌電器；型號：DEMO-123。</p><img src="https://images.test/restricted.png">]]></description></item>`;
    const rss = `<rss version="2.0"><channel><title>香港特區政府新聞公報</title><pubDate>Sun, 22 Nov 2099 02:11:38 GMT</pubDate><lastBuildDate>Tue, 12 Jul 2016 11:00:00 GMT</lastBuildDate>
      ${item("一款電器禁止在港供應", "Fri, 20 Nov 2026 11:15:00 +0800")}
      ${item("網店售賣冒牌貨品被捕", "Fri, 20 Nov 2026 14:00:00 +0800")}
      ${item("一款電器禁止在港供應", "")}</channel></rss>`;
    const host = agent.get("https://www.info.gov.hk");
    host.intercept({ path: "/gia/rss/general_zh.xml" }).reply(200, rss);
    const items = await fetchWebList(source as never);
    assert.equal(items.length, 1);
    assert.equal(items[0]!.publicationTime, "2026-11-20T03:15:00.000Z");
    assert.equal(items[0]!.bodyStatus, "ok");
    assert.deepEqual(items[0]!.media, []);
    const { articleId } = await upsertMaterial({ ...items[0]!, sourceId: source.id, via: "fetch" });
    assert.equal((await upsertMaterial({ ...items[0]!, sourceId: source.id, via: "fetch" })).revised, false);
    await sql`INSERT INTO analyses (article_id,input_revision,origin,relevance,category,title_zh,summary_zh,reason_zh,score,selected)
      VALUES (${articleId},1,'rule','pass','platform-rules','指定型号停止在港供应','机电工程署通知，指定型号不得在香港供应。','offline publication fixture',90,true)`;
    await sql`UPDATE articles SET grouping_status='complete' WHERE id=${articleId}`;
    await publishArticle(articleId, { releasedAt: new Date("2026-11-21T23:59:00Z") });
    const query = encodeURIComponent("指定型号停止在港供应");
    for (const path of [`/api/site/items/${articleId}`, `/api/v1/items?mode=all&q=${query}`, `/items/${articleId}/markdown`, `/api/v1/agent/search?q=${query}`, "/feed/all.xml"]) {
      const response = await app.inject({ method: "GET", url: path });
      assert.equal(response.statusCode, 200, path);
      assert.ok(response.body.includes(source.name), path + " keeps government and open-data credit outside removable editorial brackets");
      assert.ok(response.body.includes(url), path + " keeps the original link");
      assert.doesNotMatch(response.body, /images\.test|DEMO-123/, path + " does not redistribute the source body or images");
    }
    host.intercept({ path: "/gia/rss/general_zh.xml" }).reply(403, "Refused");
    await assert.rejects(fetchWebList(source as never), /HTTP 403/);
    host.intercept({ path: "/gia/rss/general_zh.xml" }).reply(200, "Not an RSS document");
    await assert.rejects(fetchWebList(source as never), /feed|RSS|Atom/i);
    await assert.rejects(fetchWebList({ ...source, config: { ...source.config, url: "https://www.news.gov.hk/feed.xml" } } as never), /只能读取/);
    assert.equal(source.config.url, hongKongBulletins);
    agent.assertNoPendingInterceptors();
  } finally {
    await app.close();
    config.allowPrivateNetworkFetch = previousPrivate; config.egressProxyUrl = previousProxy;
    setGlobalDispatcher(previousDispatcher); await agent.close();
  }
});


test("commerce AI announcements keep the publisher's release day and only reuse licensed release text", () => {
  const google = '<p>Except as otherwise noted, the content of this page is licensed under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a></p>'
    + '<section class="releases"><h2 id="November_01_2026">November 01, 2026</h2><div class="devsite-release-note"><p>Custom constraints are available in Preview for AI Commerce Search.</p></div></section>'
    + '<footer>Last updated November 07, 2026</footer>';
  const [first] = googleSearchReleases(google);
  assert.equal(first?.publicationTime, "2026-11-01");
  assert(first?.url.endsWith("#November_01_2026"));
  assert(!first?.bodyText?.includes("Last updated"));
  assert.throws(() => googleSearchReleases(google.replace("by/4.0", "by-nc/4.0")), /许可/);
  assert.deepEqual(googleSearchReleases(google.replaceAll("2026", "2099")), []);
  assert.deepEqual(googleSearchReleases(google.replace("Custom constraints", "© Third party. Custom constraints")), []);

  const row = (day: string, body: string) => `| ${day} | Campaigns | ${body} | reference |`;
  const table = ["# Editorial last update 9 November 2026", "| Date | Feature | Description | For More Information |", "|---|---|---|---|",
    row("4 November 2026", "Apply [!DNL Google Ads] campaign budget recommendations by opting in."),
    row("", "AI Max includes additional campaign controls."),
    row("31 October 2026", "Navigation menu changed."), row("26 October 2026", "Beta support for ChatGPT Ads."),
  ].join("\n");
  const notes = adobeAdReleases(table);
  assert.deepEqual(notes.map(n => n.publicationTime), ["2026-11-04", "2026-10-26"]);
  assert.match(notes[0]!.bodyText!, /Adobe Advertising Search, Social, & Commerce/);
  assert.match(notes[0]!.bodyText!, /Google Ads/);
  assert.match(notes[0]!.bodyText!, /AI Max/);
  assert(!notes[0]!.bodyText!.includes("reference"));
  assert.notEqual(notes[0]!.url, notes[1]!.url);
  assert.equal(adobeAdReleases(table.replace("opting in", "contacting Adobe"))[0]?.url, notes[0]!.url);
  assert.throws(() => adobeAdReleases("Last updated today"), /版本表/);
});

test("Commerce payment updates retain version dates, merchant eligibility and stable original links", t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-22T00:00:00Z") });
  const version = (number: string, day: string, text: string) => `## v${number}\n\n_${day}_\n\n[!BADGE Supported]{type=Informative tooltip="Supported"} Adobe Commerce versions 2.4.6 and newer\n\n${text}\n`;
  const input = "Last update: November 21, 2026\n## Hosted service updates\n_June 8, 2026_\nUnversioned dashboard update.\n"
    + version("2.17.1", "November 16, 2026", "![Fixed issue](../assets/fix.svg)<!-- internal issue --> Fixed a PayPal checkout failure.")
    + version("2.17.0", "October 22, 2026", "Eligible merchants with a PayPal overcapture agreement can capture additional amounts within PayPal's approved limit.\n\n```js\nprivateCode()\n```\n")
    + version("2.18.0", "November 30, 2099", "Future version.")
    + version("2.16.0", "November 31, 2026", "Invalid date.");
  const notes = adobePaymentReleases(input);
  assert.deepEqual(notes.map(row => row.publicationTime), ["2026-11-16", "2026-10-22"]);
  assert.equal(notes[0]!.url, "https://experienceleague.adobe.com/en/docs/commerce/payment-services/release-notes#v2171");
  assert.match(notes[0]!.title, /Payment Services v2.17.1.*PayPal checkout failure/);
  assert.match(notes[0]!.bodyText!, /Adobe Commerce versions 2.4.6 and newer/);
  assert.match(notes[1]!.bodyText!, /with a PayPal overcapture agreement/);
  assert.match(notes[1]!.bodyText!, /within PayPal's approved limit/);
  assert(!notes.some(row => /Last update|dashboard update|privateCode|internal issue|assets\/fix/.test(row.bodyText!)));
  assert.equal(adobePaymentReleases(input.replace("checkout failure", "checkout issue"))[0]!.url, notes[0]!.url);
  assert.deepEqual(adobePaymentReleases(version("2.17.1", "November 16, 2026", "© Third party. All rights reserved.")), []);
  assert.throws(() => adobePaymentReleases("# General product overview"), /版本章节/);
});

test("Adobe VIP's distinct export report leaves the existing recommendations edition and evidence intact", t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-23T14:00:00Z") });
  const doc = [
    "# Release notes", "", "This section lists only features that are currently available in production.",
    "", "## Churn propensity in Recommendations", "", "### November 23, 2026", "",
    "Resellers can see churn signals. An empty object means there is no data.",
    "", "| State | Action |", "|---|---|", "| Empty | Mark as unknown. |",
    "", "**Why it matters**", "", "Partners can now identify at-risk customers and high-growth opportunities using data-driven signals.",
    "", "**Action required**", "", "Request the churn propensity before a renewal.",
    "", "### Testing in sandbox", "", "Never use these test customer rows.",
    "", "## Data exports", "", "### November 23, 2026", "", "The churn propensity dataset is available as CSV.",
    "", "Create a report using `POST /v3/reports`, then download only when it has completed.",
    "", "## Partner recommendations", "", "### November 24, 2026", "", "A future flag.",
    "", "## Account screening", "", "### November 23, 2026", "", "Unrelated changes.",
    "", "## API changes", "", "### November 23, 2026", "", "Other API housekeeping.",
  ].join("\n");
  const guide = "## Propensity Intelligence\n\n### Propensity types\n\n**Note:** Currently, only the churn propensity type is supported.\n\n### Probability ratings\n\n**Note:** Currently, only `HIGH` is supported.";
  const exportsGuide = ["# Data exports", "", "## Scope and access", "",
    "Partner identity is determined by authentication. Partners can view only reports of their own resellers.", "",
    "Set `scope.level` to `partner` or set it to `reseller` with an authorized reseller ID. Invalid reseller IDs contribute no rows.",
    "", "## Sandbox samples", "", "Sandbox scenarios are planned."].join("\n");
  const [item, report, ...extra] = adobeVipReleases(doc, guide, exportsGuide);
  assert.ok(item && report);
  assert.deepEqual(extra, []);
  assert.equal(item.publicationTime, "2026-11-23");
  assert.equal(item.url, adobeVipPage + "#:~:text=November%2023%2C%202026");
  assert.match(item.bodyText!, /Adobe resellers and distribution partners/);
  assert.match(item.bodyText!, /only HIGH is supported/);
  assert.match(item.bodyText!, /Empty\s+Mark as unknown/);
  assert.match(item.bodyText!, /Request the churn propensity before a renewal/);
  assert.match(item.bodyText!, /churn propensity dataset is available as CSV/);
  assert.doesNotMatch(item.bodyText!, /Why it matters|high-growth opportunities|test customer|future flag|Unrelated|housekeeping/);
  assert.equal(report.publicationTime, item.publicationTime);
  assert.equal(report.url, adobeVipPage + "#data-exports");
  assert.match(report.title, /Data exports/);
  assert.match(report.excerpt!, /dataset is available as CSV/);
  assert.match(report.bodyText!, /Data exports\n\nNovember 23, 2026/);
  assert.match(report.bodyText!, /POST \/v3\/reports/);
  assert.match(report.bodyText!, /Partners can view only reports of their own resellers/);
  assert.match(report.bodyText!, /Invalid reseller IDs contribute no rows/);
  assert.doesNotMatch(report.bodyText!, /only HIGH|renewal|Mark as unknown|test customer|Sandbox scenarios/);
  assert.deepEqual(adobeVipReleases(doc, guide, exportsGuide), [item, report]);
  const futureExport = doc.replace("## Data exports\n\n### November 23", "## Data exports\n\n### November 25");
  assert.equal(adobeVipReleases(futureExport, guide, "").length, 1);
  assert.throws(() => adobeVipReleases(doc.replace("available in production", "coming soon"), guide, exportsGuide), /正式发布说明/);
  assert.throws(() => adobeVipReleases(doc, "", exportsGuide), /生产环境/);
  assert.throws(() => adobeVipReleases(doc, guide, ""), /授权或导出范围/);
});

test("Adobe VIP source does not request release text after a copyright notice changes", async () => {
  const previous = [getGlobalDispatcher(), config.allowPrivateNetworkFetch, config.egressProxyUrl] as const;
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  config.allowPrivateNetworkFetch = true;
  config.egressProxyUrl = null;
  try {
    const source = publicSources.find(entry => entry.id === "echo-adobe-vip-marketplace")!;
    assert.deepEqual(unsupportedConfig(source.kind, source.config), []);
    const raw = agent.get("https://raw.githubusercontent.com");
    const notices = await readFile(adobeVipNoticeFile, "utf8");
    const index = notices.indexOf("\n\nApache License");
    assert.notEqual(index, -1);
    raw.intercept({path:"/AdobeDocs/VIPMP/main/COPYRIGHT"}).reply(200, "This documentation uses a different copyright notice.");
    raw.intercept({path:"/AdobeDocs/VIPMP/main/LICENSE"}).reply(200, notices.slice(index + 2));
    await assert.rejects(fetchWebList(source as never), /使用条款有变/);
    agent.assertNoPendingInterceptors();
  } finally {
    setGlobalDispatcher(previous[0]);
    config.allowPrivateNetworkFetch = previous[1];
    config.egressProxyUrl = previous[2];
    await agent.close();
  }
});

const sellerSheetGuide = ["# SellerSheet Skills", "", "## Prerequisites", "", "1. **A SellerSheet account**.",
  "2. **At least one Amazon store connected** in your SellerSheet workspace.", "3. **The SellerSheet MCP server connected in your agent.** Sign in via OAuth.",
  "", "For the dashboard skill specifically, the connected store needs **Amazon Advertising profile access**.",
  "", "## Installation", "", "Irrelevant account setup commands."].join("\n");

test("SellerSheet keeps original days, merges ad migration patch notes and splits independent seller actions", t => {
  t.mock.timers.enable({ apis: ["Date"], now: catalogReviewComplete });
  const doc = ["# Changelog", "", "All notable changes to SellerSheet Skills are documented here.",
    "", "## [Unreleased]", "", "### listing-health", "", "- A future unversioned plan.",
    "", "## [0.22.0] — 2026-12-01", "", "### listing-health", "", "- A future dated version.",
    "", "## [0.21.1] — 2026-11-20", "", "### ads-v3-archive holds the retired v3 references alone", "", "- The older reports stay available through 2026-12-31.",
    "", "## [0.21.0] — 2026-11-20", "", "### Ads performance: Stream only", "", "- Split a range at 2026-09-01. Never add the two.",
    "", "### Developer housekeeping", "", "- An unrelated change, with mentions of Marketing Stream.",
    "", "## [0.19.1] — 2026-11-10", "", "### ChatGPT and Codex: starter prompts that work as soon as a store is connected", "", "- Read listing errors, sales by week and keyword bids.",
    "", "## [0.19.0] — 2026-11-09", "", "### Amazon Ads: Amazon Marketing Cloud", "", "- Amazon AMC terms acceptance is required.",
    "", "## [0.18.1] — 2026-11-09", "", "### report-data", "", "- sp_listing_events includes suppression history.",
    "", "### Listing-health", "", "- Confirm change and re-read.", "", "```sh", "irrelevantCommand", "```",
    "", "## [0.18.0] — 2026-11-09", "", "### listing-health: new skill", "", "- Start with suppressed listings.",
    "", "## [0.17.0] — 2026-11-08", "", "### listing-health: changed terms", "", "- © Third party. All rights reserved.",
    "", "## [0.16.0-rc.1] — 2026-11-07", "", "### listing-health", "", "- Release candidate with no production publication."].join("\n");
  const notes = sellerSheetReleases(doc, sellerSheetGuide);
  assert.deepEqual(notes.map(row => row.publicationTime), ["2026-11-20", "2026-11-10", "2026-11-09", "2026-11-09"]);
  const ads = notes[0]!;
  assert.match(ads.bodyText!, /Only applies to SellerSheet Skills/);
  assert.match(ads.bodyText!, /Amazon store connected/);
  assert.match(ads.bodyText!, /Amazon Advertising profile access/);
  assert.match(ads.bodyText!, /Split a range at 2026-09-01/);
  assert.match(ads.bodyText!, /2026-12-31/);
  assert.match(notes[2]!.bodyText!, /terms acceptance/);
  assert.match(notes[3]!.bodyText!, /suppression history.*Confirm change/s);
  assert.doesNotMatch(notes.map(item => item.bodyText).join("\n"), /housekeeping|future|irrelevant|Third party|Release candidate/i);
  assert.equal(new Set(notes.map(row => row.url)).size, 4);
  const revised = sellerSheetReleases(doc.replace("## [0.21.1]", "## [0.21.2]"), sellerSheetGuide);
  assert.equal(revised[0]!.url, ads.url);
  assert.throws(() => sellerSheetReleases(doc, sellerSheetGuide.replace("Amazon store connected", "unscoped tool")), /适用条件/);
});

test("SellerSheet refuses to ingest dated releases after the author's notice changes", async () => {
  const previous = [getGlobalDispatcher(), config.allowPrivateNetworkFetch, config.egressProxyUrl] as const;
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  config.allowPrivateNetworkFetch = true;
  config.egressProxyUrl = null;
  try {
    const source = publicSources.find(entry => entry.id === "echo-sellersheet-amazon-ai")!;
    assert.deepEqual(unsupportedConfig(source.kind, source.config), []);
    const raw = agent.get("https://raw.githubusercontent.com");
    const notices = await readFile(sellerSheetNoticeFile, "utf8");
    const index = notices.indexOf("\n\nApache License");
    assert.notEqual(index, -1);
    raw.intercept({path:"/sellersheetai/sellersheet-skills/main/NOTICE"}).reply(200, "Different publication license.");
    raw.intercept({path:"/sellersheetai/sellersheet-skills/main/LICENSE"}).reply(200, notices.slice(index + 2));
    await assert.rejects(fetchWebList(source as never), /使用条款有变/);
    agent.assertNoPendingInterceptors();
  } finally {
    setGlobalDispatcher(previous[0]);
    config.allowPrivateNetworkFetch = previous[1];
    config.egressProxyUrl = previous[2];
    await agent.close();
  }
});

test("official retail statistics feed retains the dated online figures and their comparison scope", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: catalogReviewComplete });
  const title = "2026年1—10月份社会消费品零售总额增长1.0%";
  const url = "https://www.stats.gov.cn/sj/zxfb/202611/t20261116_1965839.html";
  const item = (text: string, link: string, date = "2026-11-16 10:00:01") =>
    `<item><title>${text}</title><link>${link}</link><pubDate>${date}</pubDate><description>目录摘要无电商指标</description></item>`;
  const rss = `<rss><channel><link>https://www.stats.gov.cn/sj/zxfb/</link>${item(title, url)}${item(title, url)}
    ${item("2026年10月份70个大中城市商品住宅销售价格变动情况", url.replace("1965839", "1965920"))}
    ${item(title, url.replace("www.stats.gov.cn", "other.invalid"))}
    ${item(title, url.replace("20261116", "20261113"))}
    ${item(title, url.replace("20261116", "20261127"), "2026-11-27 10:00:01")}</channel></rss>`;
  const [listing, ...remainder] = nbsRetailListings(rss);
  assert.ok(listing);
  assert.equal(listing.url, url);
  assert.deepEqual(remainder, []);
  const metrics = "1—10月份，全国网上商品和服务零售额169811亿元，同比增长3.7%。其中，网上商品零售额107274亿元，增长2.9%；在网上商品零售额中，吃类、穿类、用类商品分别增长15.3%、1.8%、0.1%。网上服务零售额62537亿元，增长5.0%。";
  const definition = "为更加全面反映网上消费市场发展状况，扩大网络服务平台统计范围。网上商品和服务零售额与网上零售额数据不可比。";
  const original = `<title>${title} - 国家统计局</title><meta name="ArticleTitle" content="${title}"><meta name="PubDate" content="2026/11/16 10:00"><meta name="ContentSource" content="">
    <div class="trs_editor_view"><p>此前行业会议在其他地区举行。</p><p>${metrics}</p><p>${definition}</p><p><img src="/photo.jpg"></p></div>
    <div class="trs_editor_view"><p>${metrics}</p><p>${definition}</p></div>`;
  const candidate = nbsRetailCandidate(listing, original)!;
  assert.equal(candidate.publishedAt!.toISOString(), "2026-11-16T02:00:00.000Z");
  assert.equal(candidate.publicationTime, "2026-11-16T02:00:00.000Z");
  assert.equal(candidate.bodyText, metrics + "\n\n" + definition);
  assert.equal(candidate.bodyHtml, null);
  assert.deepEqual(candidate.media, []);
  assert.equal(nbsRetailCandidate(listing, original.replace('name="ContentSource" content=""', 'name="ContentSource" content="其他媒体"')), null);
  assert.equal(nbsRetailCandidate(listing, original + '<meta name="Author" content="个人署名">'), null);
  assert.throws(() => nbsRetailCandidate(listing, original.replace("2026/11/16", "2026/11/17")), /原刊日期不同/);
  assert.throws(() => nbsRetailCandidate(listing, original.replaceAll(metrics, "没有零售额")), /缺少可核对/);
  assert.equal(nbsRetailCandidate(listing, original.replace("<p>此前行业会议", "<p>未经授权不得转载。</p><p>此前行业会议")), null);

  const previous = [getGlobalDispatcher(), config.allowPrivateNetworkFetch, config.egressProxyUrl] as const;
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  config.allowPrivateNetworkFetch = true;
  config.egressProxyUrl = null;
  try {
    const sourceId = "echo-cn-nbs-online-retail";
    await registerPublicSources([sourceId]);
    const source = publicSources.find(entry => entry.id === sourceId)!;
    assert.deepEqual(unsupportedConfig(source.kind, source.config), []);
    const pool = agent.get(new URL(nbsRetailIndex).origin);
    pool.intercept({ path: new URL(nbsRetailTerms).pathname }).reply(200, "新条件不允许复用");
    await assert.rejects(fetchWebList(source as never), /使用条件须重新核对/);
    pool.intercept({ path: new URL(nbsRetailTerms).pathname }).reply(200,
      "用户可以在本网站下载和使用国家统计局发布的统计数据。转载或引用必须是以新闻性或资料性公共免费信息为使用目的。");
    pool.intercept({ path: new URL(nbsRetailIndex).pathname }).reply(200, rss);
    pool.intercept({ path: new URL(url).pathname }).reply(200, original);
    assert.deepEqual((await fetchWebList(source as never))[0], candidate);
    assert.deepEqual((await getPermission(sourceId))?.capabilities, ["collect", "fetch_body", "store_body", "send_model", "publish_summary"]);
    const [registered] = await sql`SELECT name,site_fulltext,syndicate_fulltext FROM sources WHERE id=${sourceId}`;
    assert.equal(registered?.name, "引自国家统计局网站 · www.stats.gov.cn");
    assert.equal(registered?.site_fulltext, false);
    assert.equal(registered?.syndicate_fulltext, false);
    agent.assertNoPendingInterceptors();
  } finally {
    setGlobalDispatcher(previous[0]);
    config.allowPrivateNetworkFetch = previous[1];
    config.egressProxyUrl = previous[2];
    await agent.close();
  }
});
