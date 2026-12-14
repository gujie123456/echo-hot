import assert from "node:assert/strict";
import test from "node:test";
import { HttpStatusError } from "@aihot/backend/lib/http-fetch";
import { enrichEbrunRetail } from "./ebrun-summaries.ts";
import type { Reading, ReaderItem } from "./read.ts";

const now = new Date("2026-11-07T15:00:00+08:00");
const publishedAt = "2026-11-06T10:20:30+08:00";
const mobile = (id: number) => `https://m.ebrun.com/${id}.html`;
const desktop = (id: number) => `https://www.ebrun.com/20261106/${id}.shtml`;
const item = (id: number): ReaderItem => ({url: mobile(id), title: "零售经营消息 " + id, publishedAt, excerpt: null});
function channel(slug: string, items: ReaderItem[]): Reading {
  return {source: "亿邦动力", name: "亿邦动力 · 未来零售 · " + slug, kind: "html", tier: "T2", excerptVersion: 1,
    feedUrl: "https://m.ebrun.com/#" + slug, sourcePage: "https://m.ebrun.com/", status: "ok",
    lastAttemptAt: now.toISOString(), lastSuccessAt: now.toISOString(), items};
}
test("same article in multiple platform lists uses one verified head and keeps each listing's date and title", async () => {
  const a = channel("抖音", [item(1)]);
  const b = channel("视频号", [{...item(1), publishedAt: "2026-11-06T09:20:00+08:00", title: "同一文章的副标题"}]);
  const urls: string[] = [];
  const rows = await enrichEbrunRetail([a, b], [], [], now, async url => {
    urls.push(url);
    return `<head><link rel="canonical" href="${desktop(1)}"><meta name="description" content="费用  调整"></head><body>完整正文</body>`;
  });
  assert.deepEqual(urls, [mobile(1)]);
  for (const [i, row] of rows.entries()) {
    const original = [a, b][i]!.items[0]!;
    assert.equal(row.items[0]!.url, desktop(1));
    assert.equal(row.items[0]!.excerpt, "费用 调整");
    assert.equal(row.items[0]!.publishedAt, original.publishedAt);
    assert.equal(row.items[0]!.title, original.title);
    assert.equal(original.excerpt, null);
  }
});

test("reuses RSS and earlier metadata only for the same publisher ID; older material only receives a known canonical URL", async () => {
  const rss: Reading = {...channel("订阅", [
    {...item(1), url: desktop(1), excerpt: "订阅提供的原文简介"},
    {...item(2), url: desktop(2), excerpt: "历史简介"},
  ]), kind: "rss", name: "亿邦动力 · 每日精选"};
  const prior = channel("旧栏", [{...item(3), url: desktop(3), excerpt: "上次读取的简介"}]);
  const foreign = {...rss, source: "其他来源", items: [{...item(4), url: desktop(4), excerpt: "未核实内容"}]};
  const requests: string[] = [];
  const rows = await enrichEbrunRetail([channel("抖音", [item(1), {...item(2), publishedAt: "2026-11-01T02:00:00Z"},
    item(3), {...item(4), publishedAt: null}, {...item(5), publishedAt: null, publicationDay: "2026-11-07"}])],
    [rss, foreign], [prior], now, async url => { requests.push(url); return ""; });
  assert.deepEqual(requests, []);
  assert.deepEqual(rows[0]!.items.map(r => [r.url, r.excerpt]), [
    [desktop(1), "订阅提供的原文简介"], [desktop(2), null], [desktop(3), "上次读取的简介"], [mobile(4), null], [mobile(5), null],
  ]);
});

test("a wrong or missing canonical cannot provide a summary; refreshes do not re-request a failed item within a day", async () => {
  const recent = channel("淘宝天猫", [item(1), item(2)]);
  const urls: string[] = [];
  const check = async (url: string) => {
    urls.push(url);
    return `<head><meta name="description" content="未核实的简介">${url === mobile(1) ? `<link rel="canonical" href="${desktop(9)}">` : ""}</head>`;
  };
  const rows = await enrichEbrunRetail([recent], [], [], now, check);
  assert.deepEqual(urls, [mobile(1), mobile(2)]);
  assert.deepEqual(rows[0]!.items.map(r => [r.url, r.excerpt]), [[mobile(1), null], [mobile(2), null]]);
  await enrichEbrunRetail([rows[0]!, channel("京东", [item(2)])], [], rows, new Date(now.getTime() + 1000), check);
  assert.equal(urls.length, 2);
});

test("preserves failed and cached lists, honors host refusal, and skips dates beyond the current window", async () => {
  const cached = channel("快手", [item(10)]);
  const failed: Reading = {...channel("美团", [item(11)]), status: "error", error: "上次快照"};
  const fresh = channel("京东", [{...item(5), publishedAt: "2026-11-08T08:00:00+08:00"},
    {...item(6), publishedAt: "2026-11-07"}, item(7), item(8)]);
  const calls: string[] = [];
  const output = await enrichEbrunRetail([failed, cached, fresh], [], [cached], now, async url => {
    calls.push(url);
    throw new HttpStatusError(429, "request limited");
  });
  assert.deepEqual(calls, [mobile(7)]);
  assert.equal(output[0], failed);
  assert.deepEqual(output[1], cached);
  assert.equal(output[2]!.items[3]!.excerpt, null);
});

test("a new browser observation may precede this check; a script-only challenge stops all later requests", async () => {
  const seen = new Date(now.getTime() - 60_000).toISOString();
  const fresh = {...channel("快手", [item(5), item(6), item(7)]), lastSuccessAt: seen, browserObservedAt: seen};
  const urls: string[] = [];
  const fetch = async (url: string) => {
    urls.push(url);
    if (url === mobile(5)) return `<head><link rel="canonical" href="${desktop(5)}"><meta property="og:image" content="thumb"></head><body>文章</body>`;
    return '<html><head><script>/* challenge */</script></head><body></body></html>';
  };
  const [result] = await enrichEbrunRetail([fresh], [], [], now, fetch);
  assert.deepEqual(result!.items.map(row => [row.url, row.excerpt]), [[desktop(5), null], [mobile(6), null], [mobile(7), null]]);
  assert.equal(result!.lastSuccessAt, seen);
  assert.equal(result!.status, "ok");
  await enrichEbrunRetail([fresh], [], [result!], now, fetch);
  assert.deepEqual(urls, [mobile(5), mobile(6)]);
});

test("a recent short bulletin is requested at its actual observed path", async () => {
  const url = "https://m.ebrun.com/ebrungo/zb/810123.html";
  const urls: string[] = [];
  const [row] = await enrichEbrunRetail([channel("抖音", [{...item(810123), url}])], [], [], now, async value => {
    urls.push(value);
    return "<body>快讯</body>";
  });
  assert.deepEqual(urls, [url]);
  assert.equal(row!.items[0]!.url, url);
});

test("the exact Future Retail hub fills missing cached summaries while keeping already published evidence", async () => {
  const saved = channel("淘宝天猫", [{...item(1), ebrunSummaryAttemptAt: now.toISOString()} as ReaderItem,
    {...item(2), url: desktop(2), excerpt: "已经评分过的原简介"}, item(3)]);
  const hub: Reading = {...channel("总览", [
    {...item(1), url: desktop(1), excerpt: "站方卡片的简介"},
    {...item(2), url: desktop(2), excerpt: "同一篇文章的另一种摘要"},
  ]), feedUrl: "https://www.ebrun.com/label/365126", name: "亿邦动力 · 未来零售总栏"};
  const other: Reading = {...hub, feedUrl: "https://www.ebrun.com/label/000000",
    items: [{...item(3), url: desktop(3), excerpt: "其他列表材料"}]};
  const calls: string[] = [];
  const fetch = async (url: string) => { calls.push(url); return ""; };
  const [cached] = await enrichEbrunRetail([saved], [other, hub], [saved], now, fetch);
  assert.deepEqual(cached!.items.map(r => [r.url, r.excerpt]), [
    [desktop(1), "站方卡片的简介"], [desktop(2), "已经评分过的原简介"], [mobile(3), null],
  ]);
  const fresh = channel("淘宝天猫", [item(1), item(2)]);
  const [renewed] = await enrichEbrunRetail([fresh], [hub], [{...saved, lastSuccessAt: publishedAt}], now, fetch);
  assert.deepEqual(renewed!.items.map(r => r.excerpt), ["站方卡片的简介", "已经评分过的原简介"]);
  assert.deepEqual(calls, []);
});
