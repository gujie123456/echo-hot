// Reports: a scheduled run that starts late still writes the issue it was due for, never one whose
// window is still open; a daily whose window nothing was judged in is refused rather than published as a
// quiet day; and an older weekly that froze no summaries shows the cited articles' public summaries.
import { editionAt, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import Fastify from "fastify";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { publishArticle } from "@aihot/backend/publication/publish";
import { overrideFields } from "@aihot/backend/admin/content";
import { reportFeed } from "@aihot/backend/publication/feeds";
import { listReports, loadReport, searchDailyReports, v1Daily } from "@aihot/backend/publication/reports";
import { composeDaily, dueDaily, dueMonthly, dueWeekly, preflightDaily } from "@aihot/backend/reports/compose";
import { SITE } from "@aihot/site";
import { normalizeImpact } from "@aihot/backend/editorial/impact";
import { checkReportQuality } from "@aihot/backend/reports/quality";
import { correctReportClassification } from "@aihot/backend/reports/correct";
import { registerAdminAuth } from "../apps/api/src/routes/admin-auth.ts";
import localPublication from "../modules/local-publication/server.ts";

const T = tag();
const SOURCE = `test-reports-${T}`;
const WEEK = "2098-W20";
after(async () => {
  await stopBoss();
  await closeDb();
});

test("a late run writes the issue that was due, not today's", () => {
  assert.equal(dueDaily(editionAt("daily", "2026-09-29", 6)), "2026-09-29");
  assert.equal(dueDaily(editionAt("daily", "2026-09-30", -60)), "2026-09-29", "the 29th's run delayed until just before the next issue");
  assert.equal(dueWeekly(editionAt("weekly", "2026-09-28")), "2026-W39");
  assert.equal(dueWeekly(editionAt("weekly", "2026-10-05", -60)), "2026-W39", "Monday before its edition time: the next week is not due yet");
  assert.equal(dueWeekly(editionAt("weekly", "2026-10-05", 60)), "2026-W40");
  assert.equal(dueMonthly(editionAt("monthly", "2026-10-01")), "2026-09");
  assert.equal(dueMonthly(editionAt("monthly", "2026-10-01", -60)), "2026-08");
  assert.equal(dueMonthly(editionAt("monthly", "2027-01-15")), "2026-12");
});

test("a daily with nothing judged in its window is refused, not published as a quiet day", async () => {
  const date = "2098-01-15";
  assert.equal((await preflightDaily(date)).quality, null);
  await assert.rejects(composeDaily(date), /nothing judged/);
  const [row] = await sql`SELECT 1 FROM reports WHERE kind = 'daily' AND key = ${date}`;
  assert.equal(row, undefined);
});

test("an evidence correction can clear a daily gate without changing its selection or publication date", async () => {
  const source = `editor-evidence-${T}`;
  const key = "2026-07-17";
  const at = editionAt("daily", key, -3600);
  const url = "https://example.test/merchant-change";
  const material = { sourceId: source, url, title: "Merchant service changes", bodyText: "Approved partners can check a new inventory signal.",
    bodyStatus: "ok" as const, via: "fetch" as const, publishedAt: at, discoveredAt: at };
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode) VALUES (${source},'Merchant originals','rss','T1','editorial')`;
  const { articleId } = await upsertMaterial(material);
  const evidence = [{ location: "body", quote: material.bodyText, sourceUrl: url }];
  const bad = normalizeImpact({ dates: [{ kind: "occurrence", value: "2026-07-16", text: "开放日期", evidence }], facts: [] },
    { url, bodyText: material.bodyText, excerpt: null, xPost: null });
  await sql`INSERT INTO analyses (article_id,input_revision,origin,relevance,category,title_zh,summary_zh,score,selected,output)
    VALUES (${articleId},1,'rule','pass','ai-commerce','合作伙伴可查询库存信号','获准账号可以查看。',80,true,${sql.json({ impact: bad } as never)})`;
  await publishArticle(articleId, { releasedAt: at });
  const expectedFailure = await preflightDaily(key, new Date(+at + 60_000));
  assert.equal(expectedFailure.quality?.status, "failed");
  assert.equal(expectedFailure.entries, 1);
  assert.equal((await sql`SELECT 1 FROM report_checks WHERE kind='daily' AND key=${key}`).length, 0);
  assert.equal(await loadReport("daily", key), null);
  await assert.rejects(composeDaily(key), /missing_impact_facts.*date_without_original_evidence/);

  const event = { text: "获准的合作伙伴可以查询库存信号", confidence: "high", highRisk: false, evidence };
  const edit = (analysis: unknown, articleRevision = 1, version = 0) => overrideFields(articleId,
    { fields: { impact: { articleRevision, analysis } }, reason: "核对发布者的适用条件和原文", version }, "test");
  await assert.rejects(edit({ facts: [{ ...event, evidence: [{ ...evidence[0], quote: "Unrelated claim" }] }] }), /原文依据/);
  await assert.rejects(edit({ facts: [event], dates: [{ kind: "occurrence", value: "2026-07-16", text: "日期", evidence }] }), /原文依据/);
  await assert.rejects(edit({ facts: [event] }, 2), /原文已有新版本/);
  await edit({ facts: [event] });
  const [publication] = await sql`SELECT selected,score,published_at,impact FROM publications WHERE article_id=${articleId}`;
  assert.deepEqual([publication!.selected, publication!.score, publication!.published_at.toISOString()], [true, 80, at.toISOString()]);
  assert.equal(publication!.impact.facts[0].text, event.text);
  const expectedReady = await preflightDaily(key, new Date(+at + 60_000));
  assert.equal(expectedReady.quality?.status, "passed");
  assert.equal((await sql`SELECT status FROM report_checks WHERE kind='daily' AND key=${key}`)[0]?.status, "failed");
  await composeDaily(key);
  assert.deepEqual((await sql`SELECT content FROM reports WHERE kind='daily' AND key=${key}`)[0]?.content.quality, expectedReady.quality);
  assert.equal((await loadReport("daily", key))?.sections[0]?.items[0]?.itemId, articleId);

  await upsertMaterial({ ...material, bodyText: "The publisher removed the earlier evidence." });
  await publishArticle(articleId);
  await assert.rejects(edit({ facts: [event] }, 1, 1), /原文已有新版本/);
  assert.equal(await loadReport("daily", key), null, "the correction cannot verify a revised original");
});

test("a weekly that froze no summaries shows the articles' public summaries", async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES (${SOURCE}, 'Reports', 'rss', 'T1', 'editorial', '2100-01-01')`;
  // Found, published and released a minute ago: a rolling window that ends at the reader's clock holds it.
  const minuteAgo = new Date(Date.now() - 60_000);
  const { articleId } = await upsertMaterial({ sourceId: SOURCE, url: `https://example.com/${T}`, title: `R ${T}`, bodyText: "b", bodyHtml: "<p>b</p>", bodyStatus: "ok", via: "fetch", publishedAt: minuteAgo, discoveredAt: minuteAgo });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected)
            VALUES (${articleId}, 1, 'rule', 'pass', 'industry', ${`标题-${T}`}, ${`公开摘要-${T}`}, 80, true)`;
  await publishArticle(articleId, { releasedAt: minuteAgo });
  const content = { kind: "weekly", title: `${SITE.name} 周报 · ${WEEK}`, overview: "o", themes: [{ heading: "h", summary: "s", storyRefs: [{ itemId: articleId, title: `标题-${T}`, sourceName: "Old aggregator", sourceId: "old-source", firstParty: false, sourceUrl: "https://example.com" }] }] };
  await sql`INSERT INTO reports (kind, key, window_start, window_end, content, generated_at, origin)
            VALUES ('weekly', ${WEEK}, now(), now(), ${sql.json(content as never)}, now(), 'imported')`;
  const report = await loadReport("weekly", WEEK);
  assert.equal(report?.sections[0]?.items[0]?.summary, `公开摘要-${T}`);
  assert.equal(report?.sections[0]?.items[0]?.sourceName, "Reports");
  assert.equal(report?.sections[0]?.items[0]?.firstParty, true, "a frozen citation cannot override verified current provenance");
  await sql`UPDATE sources SET tier = 'T1_5', first_party = true WHERE id = ${SOURCE}`;
  await publishArticle(articleId);
  assert.equal((await loadReport("weekly", WEEK))?.sections[0]?.items[0]?.firstParty, false);
});

test("a factual correction stops frozen report copy everywhere until the issue is checked and regenerated", async () => {
  const source = `report-redaction-${T}`;
  const key = "2026-07-21";
  const at = editionAt("daily", key, -3600);
  const old = "所有账号都可自动获得库存信号";
  const corrected = "仅获准的合作伙伴可以查询库存信号";
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode) VALUES (${source},'Merchant corrections','rss','T1','editorial')`;
  const { articleId } = await upsertMaterial({ sourceId: source, url: "https://example.test/report-redaction", title: "库存信号公告",
    bodyText: "Approved partners can check inventory signals.", bodyStatus: "ok", via: "fetch", publishedAt: at, discoveredAt: at });
  await sql`INSERT INTO analyses (article_id,input_revision,origin,relevance,category,title_zh,summary_zh,score,selected)
    VALUES (${articleId},1,'rule','pass','ai-commerce','库存信号公告',${old},80,true)`;
  await publishArticle(articleId, { releasedAt: at });
  await composeDaily(key);
  const [saved] = await sql`SELECT revision,content FROM reports WHERE kind='daily' AND key=${key}`;
  const [indexItem] = saved!.content.sections[0].items;
  assert.equal((await loadReport("daily", key))?.sections[0]?.items[0]?.summary, old);
  assert.match(await reportFeed("daily"), new RegExp(old));
  assert.equal((await searchDailyReports(old, "1")).items.some(item => item.edition === key), true);

  const periodKey = "2026-W30";
  const onlyRelated = "2026-07-22";
  const unrelated = "2026-07-23";
  await sql`INSERT INTO reports (kind,key,window_start,window_end,content,generated_at,origin) VALUES
    ('weekly',${periodKey},${at},${at},${sql.json({ overview: `本周：${old}`, themes: [{ heading: "公告", storyRefs: [indexItem] }] } as never)},now(),'imported'),
    ('daily',${onlyRelated},${at},${at},${sql.json({ flashes: [{ itemId: 'other-item', related: [indexItem] }] } as never)},now(),'imported'),
    ('daily',${unrelated},${at},${at},${sql.json({ lead: { title: '无关一期' } } as never)},now(),'imported')`;

  // A routine editorial edit is not a correction of already issued facts.
  await overrideFields(articleId, { fields: { reason: "常规编辑" }, reason: "整理推荐理由", version: 0 }, "test");
  assert.ok(await loadReport("daily", key));
  await overrideFields(articleId, { fields: { summary: corrected }, redactPrior: true, reason: "按原文更正适用范围", version: 1 }, "test");

  assert.equal(await loadReport("daily", key), null);
  assert.equal(await loadReport("weekly", periodKey), null);
  assert.equal(await v1Daily(key), null);
  assert.doesNotMatch(await reportFeed("daily"), new RegExp(old));
  assert.equal((await searchDailyReports(old, "1")).items.some(item => item.edition === key), false);
  assert.equal((await listReports("daily")).some(issue => issue.key === onlyRelated), false);
  assert.ok(await loadReport("daily", unrelated));
  const [held] = await sql`SELECT revision,content FROM reports WHERE kind='daily' AND key=${key}`;
  assert.deepEqual(held, saved, "the original frozen issue stays available for internal audit");
  assert.ok((await checkReportQuality(sql, saved!.content)).failedReasons.some(reason => reason.includes("summary_not_current_source_fact")),
    "an in-flight report drafted before a summary-only correction also fails its final check");
  assert.equal((await checkReportQuality(sql, saved!.content, { frozen: true })).status, "passed",
    "an existing issue's frozen summary does not invalidate unrelated classification maintenance");

  const app = Fastify();
  const previousEnvironment = process.env.AIHOT_ENVIRONMENT;
  const previousPassword = config.adminPassword;
  const password = "test-edition-admin-password";
  try {
    process.env.AIHOT_ENVIRONMENT = "local-formal";
    config.adminPassword = password;
    registerAdminAuth(app);
    localPublication.http?.(app);
    const route = "/api/admin/local-publication/editions";
    assert.equal((await app.inject({ url: route })).statusCode, 401);
    const login = await app.inject({ method: "POST", url: "/api/auth/password",
      headers: { "content-type": "application/x-www-form-urlencoded" }, payload: new URLSearchParams({ password }).toString() });
    assert.equal(login.statusCode, 303);
    const cookie = login.cookies.map(c => `${c.name}=${c.value}`).join("; ");
    const { csrf } = (await app.inject({ url: "/api/admin/me", headers: { cookie } })).json();
    const overview = (await app.inject({ url: `${route}?day=${key}`, headers: { cookie } })).json();
    assert.equal(overview.preflight.quality.status, "passed");
    assert.equal(overview.preflight.entries, 1);
    const issue = (kind: string, key: string) => overview.held.find((row: { kind: string; key: string }) => row.kind === kind && row.key === key);
    assert.equal(issue("daily", key).revision, saved!.revision);
    assert.equal(await loadReport("daily", key), null, "preflight makes no publication changes");
    const payload = { kind: "daily", key, revision: saved!.revision, holdVersion: issue("daily", key).holdVersion, reason: "用核对后的原文恢复该期" };
    const repair = (body: object, token = csrf) => app.inject({ method: "POST", url: `${route}/repair`,
      headers: { cookie, "x-csrf-token": token }, payload: body });
    assert.equal((await repair(payload, "wrong-token")).statusCode, 403);
    assert.equal((await repair({ ...payload, reason: " " })).statusCode, 400);
    const period = issue("weekly", periodKey);
    assert.match((await repair({ ...payload, kind: "weekly", key: periodKey, revision: period.revision,
      holdVersion: period.holdVersion })).json().detail, /请先恢复该时段待更正的日报/);
    await sql`UPDATE report_checks SET checked_at=checked_at+interval '1 second'
      WHERE kind='daily' AND key=${key}`;
    assert.equal((await repair(payload)).statusCode, 409, "a new hold review invalidates an already-open form");
    const refreshed = (await app.inject({ url: `${route}?day=${key}`, headers: { cookie } })).json();
    payload.holdVersion = refreshed.held.find((row: { kind: string; key: string }) => row.kind === "daily" && row.key === key).holdVersion;
    const results = await Promise.all([repair(payload), repair(payload)]);
    assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 409]);
    assert.equal(results.find(r => r.statusCode === 200)?.json().entries, 1);
    const audits = await sql`SELECT reason, before, after FROM audit_log WHERE action='report.repair' AND subject=${`report:daily:${key}`}`;
    assert.deepEqual([...audits], [{ reason: payload.reason, before: { revision: saved!.revision, holdVersion: payload.holdVersion }, after: { revision: saved!.revision + 1 } }]);
    const [prior] = await sql`SELECT v.content FROM report_revisions v JOIN reports r ON r.id=v.report_id
      WHERE r.kind='daily' AND r.key=${key} AND v.revision=${saved!.revision}`;
    assert.deepEqual(prior?.content, saved!.content);
  } finally {
    config.adminPassword = previousPassword;
    if (previousEnvironment === undefined) delete process.env.AIHOT_ENVIRONMENT;
    else process.env.AIHOT_ENVIRONMENT = previousEnvironment;
    await app.close();
  }
  assert.equal((await loadReport("daily", key))?.sections[0]?.items[0]?.summary, corrected);
  assert.match(await reportFeed("daily"), new RegExp(corrected));
  assert.equal(await loadReport("weekly", periodKey), null, "regenerating the daily cannot approve the old weekly overview");
});

test("report gates persist evidence failures, distinguish publication time, and only a successful explicit rerun releases an old issue", async () => {
  const source = `quality-${T}`;
  const id = `quality-item-${T}`;
  const date = "2025-07-15";
  const at = editionAt("daily", date, -3600);
  const url = "https://example.com/quality";
  const body = "A merchant preview opened on 2025-07-14. Preview until October 10.";
  const evidence = [{ location: "body", quote: "A merchant preview opened on 2025-07-14.", sourceUrl: url }];
  const material = { url, bodyText: body, excerpt: null, xPost: null };
  const claim = { text: "商家预览开放", highRisk: false, confidence: "high", evidence };
  const impact = (confidence = "high", highRisk = false) => normalizeImpact({ facts: [{ ...claim, confidence, highRisk }], dates: [{ kind: "deadline", value: null, text: "10月10日，年份待核实", evidence: [{ location: "body", quote: "Preview until October 10.", sourceUrl: url }] }] }, material)!;
  await sql`INSERT INTO sources (id,name,kind,tier) VALUES (${source},'Original platform','rss','T1')`;
  await sql`INSERT INTO articles (id,source_id,identity_key,url,title,body_text,discovered_at,timeline_at)
    VALUES (${id},${source},${id},${url},'A',${body},${at},${at})`;
  await sql`INSERT INTO publications (article_id,title,source_id,channel,url,discovered_at,timeline_at,sort_at,eligible,selected,visible_after,visibility,score,impact)
    VALUES (${id},'A',${source},'news',${url},${at},${at},${at},true,true,${at},'public',90,${sql.json(normalizeImpact({ facts: [] }, material) as never)})`;
  const reference = { sections: [{ items: [{ itemId: id, title: "A", sourceId: source, sourceName: "Original platform", sourceUrl: url, publishedAt: null, timelineAt: at.toISOString() }] }] };
  const missing = await checkReportQuality(sql, reference);
  assert.equal(missing.status, "failed");
  assert.ok(missing.failedReasons.some((r) => r.includes("missing_impact_facts")));
  assert.equal(missing.impactCoverage, "incomplete", "an explicitly empty analysis is not complete evidence coverage");
  await assert.rejects(composeDaily(date), /missing_impact_facts/);
  await sql`UPDATE publications SET impact=NULL WHERE article_id=${id}`;
  const legacy = await checkReportQuality(sql, reference);
  assert.equal(legacy.status, "passed");
  assert.equal(legacy.impactCoverage, "legacy-unavailable");
  assert.deepEqual(legacy.uncheckedImpactIds, [id], "legacy material is never filled in or declared verified");
  await sql`UPDATE publications SET impact=${sql.json(impact("low") as never)} WHERE article_id=${id}`;
  await assert.rejects(composeDaily(date), /unverified_fact/);
  assert.equal((await sql`SELECT 1 FROM reports WHERE kind='daily' AND key=${date}`).length, 0);
  assert.equal((await sql`SELECT status FROM report_checks WHERE kind='daily' AND key=${date}`)[0]!.status, "failed");
  await sql`UPDATE publications SET impact=${sql.json(impact() as never)} WHERE article_id=${id}`;
  await composeDaily(date);
  const [saved] = await sql`SELECT content,revision,origin FROM reports WHERE kind='daily' AND key=${date}`;
  const citation = saved!.content.sections[0].items[0];
  assert.equal(citation.title, "A", "quality is not an arbitrary headline-length threshold");
  assert.equal(citation.publishedAt, null, "arrival is not silently promoted to a source publication date");
  assert.equal(citation.timelineAt, at.toISOString());
  assert.equal(saved!.origin, "rule", "daily composition remains deterministic and model-free");
  assert.deepEqual(saved!.content.quality.uncheckedImpactIds, []);
  assert.equal(saved!.content.quality.status, "passed");
  assert.ok(await loadReport("daily", date));
  const wrongSource = structuredClone(saved!.content);
  wrongSource.sections[0].items[0].sourceUrl = "https://unrelated.example/fake";
  assert.ok((await checkReportQuality(sql, wrongSource)).failedReasons.some((r) => r.includes("source_not_traceable")));
  const wrongDate = structuredClone(saved!.content);
  wrongDate.sections[0].items[0].publishedAt = at.toISOString();
  assert.ok((await checkReportQuality(sql, wrongDate)).failedReasons.some((r) => r.includes("publication_date_mismatch")));
  await sql`UPDATE publications SET impact=${sql.json(normalizeImpact({ facts: [] }, material) as never)} WHERE article_id=${id}`;
  assert.equal(await loadReport("daily", date), null, "current explicitly empty impact cannot keep a previously checked edition public");
  await sql`UPDATE publications SET impact=${sql.json(impact("high", true) as never)} WHERE article_id=${id}`;
  assert.equal(await loadReport("daily", date), null, "current high-risk unverified evidence blocks a previously checked edition at read time");
  await sql.begin(async (tx) => {
    await tx`UPDATE publications SET category='platform-rules' WHERE article_id=${id}`;
    await correctReportClassification(tx, id, "classification correction");
  });
  const [corrected] = await sql`SELECT content,revision FROM reports WHERE kind='daily' AND key=${date}`;
  assert.deepEqual(corrected!.content, saved!.content, "a failed correction also preserves the old frozen body");
  assert.equal(corrected!.revision, saved!.revision);
  await sql`UPDATE publications SET impact=${sql.json(impact() as never)},url='not-a-url' WHERE article_id=${id}`;
  await assert.rejects(composeDaily(date, "editor rerun"), /source_not_traceable/);
  const [failed] = await sql`SELECT content,revision FROM reports WHERE kind='daily' AND key=${date}`;
  assert.deepEqual(failed!.content, saved!.content, "failed rerun keeps the exact old edition for administrators");
  assert.equal(failed!.revision, saved!.revision);
  await sql`UPDATE publications SET url=${url} WHERE article_id=${id}`;
  await composeDaily(date);
  assert.equal(await loadReport("daily", date), null, "an automatic no-op cannot erase the failed rerun marker");
  await composeDaily(date, "evidence restored");
  assert.ok(await loadReport("daily", date));
  assert.equal((await sql`SELECT status FROM report_checks WHERE kind='daily' AND key=${date}`)[0]!.status, "passed");
});
