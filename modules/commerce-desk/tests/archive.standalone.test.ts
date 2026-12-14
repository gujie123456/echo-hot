import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { publishedReferences } from "@aihot/backend/publication/reference-archive";
import { isApiOwned } from "@aihot/contracts/http-policy";
import archive from "../server.ts";
import { editionTrials, trialPreviews } from "../editions.ts";
import { trialFeed } from "../trial-feed.ts";
import { load } from "cheerio";
import { applications } from "../applications.ts";
import type { CommerceAIResponse } from "../types.ts";

test("archive visibility uses the original date in Beijing, including the midnight boundary", () => {
  const records = [
    {slug: "old", publishedOn: "2025-12-01"},
    {slug: "new", publishedOn: "2026-01-01"},
  ];
  const before = publishedReferences(records, new Date("2025-12-31T15:59:59Z"));
  const after = publishedReferences(records, new Date("2025-12-31T16:00:00Z"));
  assert.deepEqual(before.map(r => r.slug), ["old"]);
  assert.deepEqual(after.map(r => r.slug), ["new", "old"]);
});

test("an original reference can already be public while its later site test is still unpublished", () => {
  const entry = {slug: "search", publishedOn: "2022-01-18", editorialTrial: {reportedAt: "2026-11-07T20:00:00+08:00"}};
  assert.deepEqual(publishedReferences([entry], new Date("2026-11-07T11:59:59Z")), [{slug:"search", publishedOn:"2022-01-18"}]);
  assert.deepEqual(publishedReferences([entry], new Date("2026-11-07T12:00:00Z")), [entry]);
});

test("anonymous readers get dated citations and actionable source conditions through the registered API", async t => {
  const url = "/api/site/commerce-ai";
  assert.ok(isApiOwned(url));
  const app = Fastify();
  t.after(() => app.close());
  archive.http!(app);
  const response = await app.inject({url});
  assert.equal(response.statusCode, 200);
  const {items} = response.json<CommerceAIResponse>();
  assert.deepEqual(items, publishedReferences(applications));
  assert.equal(new Set(applications.map(a => a.slug)).size, applications.length);
  for (const entry of applications) {
    assert.ok(entry.summary.trim() && entry.merchantAction.trim() && entry.evaluation.trim() && entry.limitation.trim() && entry.sourceName.trim());
    assert.ok(["平台已上线", "商家案例", "开源试做", "公开资料试做", "投诉案例"].includes(entry.evidenceKind));
    if (entry.evidenceKind === "开源试做" || entry.evidenceKind === "公开资料试做") {
      assert.ok(entry.guideUrl, "practice examples need a guide to try them");
      assert.equal(new URL(entry.guideUrl).protocol, "https:");
    }
    if (entry.editorialTrial) {
      const { sample, method, result, limitation, dataUrl } = entry.editorialTrial;
      assert.ok(sample.trim() && method.trim() && result.trim() && limitation.trim());
      assert.equal(new URL(dataUrl).protocol, "https:");
    }
    assert.equal(new URL(entry.sourceUrl).protocol, "https:");
    assert.equal(new Date(entry.publishedOn).toISOString().slice(0, 10), entry.publishedOn);
  }
});


test("the experiment feed exposes only site trials already reported, with working conditional reads", async t => {
  const app = Fastify();
  t.after(() => app.close());
  archive.http!(app);
  const visible = trialPreviews(publishedReferences(applications));
  const route = "/feed/commerce-trials.xml";
  const res = await app.inject({url: route});
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers["content-type"]), /application\/rss\+xml/);
  const $ = load(res.body, { xml: true });
  assert.equal($("item").length, visible.length);
  $("item").each((i, element) => {
    const row = $(element), trial = visible[i]!;
    assert.equal(row.find("title").text(), trial.question);
    assert.equal(new Date(row.find("pubDate").text()).getTime(), Date.parse(trial.reportedAt));
    assert.equal(row.find("link").text(), row.find("guid").text());
    assert.equal(new URL(row.find("link").text()).searchParams.get("app"), trial.slug);
    assert.ok(row.find("description").text().includes(trial.limitation));
  });
  const cached = await app.inject({url: route, headers: {"if-none-match": res.headers.etag}});
  assert.equal(cached.statusCode, 304);
  assert.equal(cached.body, "");
  if (visible.length) {
    const earliest = visible.at(-1)!;
    assert.equal(load(trialFeed(new Date(Date.parse(earliest.reportedAt) - 1)), { xml: true })("item").length, 0);
  }
});

test("the same Beijing cutoff assigns research to daily, weekly and monthly editions", () => {
  const sample = {slug: "audit", question: "verified?", result: "yes", limitation: "sample"};
  const before = {...sample, reportedAt: "2026-05-31T07:59:59.999+08:00"};
  const boundary = {...sample, reportedAt: "2026-05-31T08:00:00+08:00"};
  const midnight = {...sample, reportedAt: "2026-06-01T00:00:00+08:00"};
  const all = [before, boundary, midnight];
  assert.deepEqual(editionTrials(all, "daily", "2026-05-31"), [before]);
  assert.deepEqual(editionTrials(all, "daily", "2026-06-01"), [boundary, midnight]);
  assert.deepEqual(editionTrials(all, "weekly", "2026-W23"), [boundary, midnight]);
  assert.deepEqual(editionTrials(all, "monthly", "2026-06"), [boundary, midnight]);
});
