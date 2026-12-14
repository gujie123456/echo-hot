import assert from "node:assert/strict";
import test from "node:test";
import { ebrunArticleId, parseEbrunRetail, readEbrunRetail } from "./ebrun-retail.ts";

const names = ["淘宝天猫", "抖音", "京东", "视频号", "美团", "快手", "拼多多", "小红书"];

function card(platform: string, href: string, title: string, date = "2026-11-06 18:15:01") {
  return `<a data-keyword="${platform}" href="${href}"><dl><dd><p>${title}</p><span v-format-time>${date}</span></dd></dl></a>`;
}
function page(platforms: string[], cards: string) {
  return '<div class="deputyNavTab"><ul class="second-tab-ul">'
    + platforms.map(name => `<li data-keyword="${name}">${name}</li>`).join("")
    + '</ul><div class="second-tab-content"><section><div class="feed-list">' + cards + '</div></section></div></div>';
}

test("match onsite tabs and article IDs while retaining the source date and precision", () => {
  const html = page(["抖音", "京东"], [
    card("京东", "/41.html?utm_source=card", "平台变更"),
    card("京东", "https://www.ebrun.com/20261106/41.shtml", "另一入口"),
    card("京东", "https://m.ebrun.com.evil.example/41.html", "外站"),
    card("京东", "/42.html", "仅有日期", "2026-11-05"),
    card("抖音", "/41.html", "平台变更"), card("美团", "/43.html", "站内其他栏目"),
  ].join(""));
  const parsed = parseEbrunRetail(html);
  assert.deepEqual([...parsed.keys()].sort(), ["京东", "抖音"].sort());
  assert.deepEqual(parsed.get("京东"), [
    {title: "平台变更", url: "https://m.ebrun.com/41.html", publishedAt: "2026-11-06T18:15:01.000+08:00", excerpt: null},
    {title: "仅有日期", url: "https://m.ebrun.com/42.html", publishedAt: null, publicationDay: "2026-11-05", excerpt: null},
  ]);
  assert.equal(parsed.get("抖音")?.length, 1);
  const broken = page(["抖音", "京东"], card("抖音", "/41.html", "完整")
    + card("抖音", "/ebrungo/zb/43.html", "缺日期", "") + card("京东", "/42.html", "完整"));
  assert.deepEqual([...parseEbrunRetail(broken).keys()], ["京东"]);
  assert.equal(ebrunArticleId("https://m.ebrun.com/ebrungo/zb/43.html"), "43");
  assert.equal(ebrunArticleId("https://www.ebrun.com/20261106/41.shtml?from=rss"), "41");
  assert.equal(ebrunArticleId("http://www.ebrun.com/ebrungo/zb/710190.shtml"), "710190");
  assert.equal(ebrunArticleId("https://example.com/20261106/41.shtml"), null);
});

test("desktop retail desks keep their own dated cards and visible summaries, including cross-listed articles", () => {
  function desktopCard(platform: string, feed: string, date: string) {
    return `<div class="news-item"><div class="info"><p class="title"><a data-acpos="${feed}" data-keyword="${platform}"
      href="http://www.ebrun.com/20261106/41.shtml?from=desk">一项调整</a></p><p class="desc">已公布的经营变更</p>
      <div class="foot"><p class="date" v-format-time>${date}</p></div></div></div>`;
  }
  const html = names.map(name => `<li data-acpos="web_homepage_tab2" data-keyword="${name}">${name}</li>`).join("")
    + desktopCard("抖音", "web_homepage_feed_retail", "2026-11-06 16:00:00")
    + desktopCard("京东", "web_homepage_feed_retail", "2026-11-06 16:00:00")
    + desktopCard("快手", "web_homepage_feed_recommend", "2026-11-06 16:00:00")
    + desktopCard("美团", "web_homepage_feed_retail", "");
  const desks = parseEbrunRetail(html);
  assert.deepEqual([...desks.keys()], ["抖音", "京东"]);
  assert.deepEqual(desks.get("抖音"), [{url:"https://www.ebrun.com/20261106/41.shtml", title:"一项调整",
    excerpt:"已公布的经营变更", publishedAt:"2026-11-06T16:00:00.000+08:00"}]);
  assert.deepEqual(desks.get("京东"), desks.get("抖音"));
});

test("read the eight tabs once, preserve missing sections and report a blocked listing", async () => {
  const first = new Date("2026-11-06T00:00:00Z");
  let requests = 0;
  async function fixture(platforms: string[]) {
    requests++;
    return page(platforms, platforms.map((p, i) => card(p, "/" + (i + 1) + ".html", p + "更新")).join(""));
  }
  const all = await readEbrunRetail([], first, () => fixture(names));
  assert.equal(requests, 1);
  assert.equal(all.filter(row => row.status === "ok").length, 8);
  assert.deepEqual(await readEbrunRetail(all, first, () => fixture([])), all);
  assert.equal(requests, 1);
  const partial = await readEbrunRetail(all, new Date("2026-11-07T00:00:00Z"), () => fixture(names.slice(1)));
  assert.equal(requests, 2);
  assert.equal(partial[0]!.status, "error");
  assert.equal(partial[0]!.lastSuccessAt, all[0]!.lastSuccessAt);
  assert.deepEqual(partial[0]!.items, all[0]!.items);
  assert.equal(partial.filter(row => row.status === "ok").length, 7);
  const blocked = await readEbrunRetail(partial, new Date("2026-11-08T00:00:00Z"), async () => "<script></script>");
  assert.ok(blocked.every((row, i) => row.status === "error" && row.lastSuccessAt === partial[i]!.lastSuccessAt));
});

test("fresh browser observation fills only a failing tab, and old evidence cannot renew a failed refresh", async () => {
  const observed = new Date("2026-11-07T01:00:00Z");
  const now = new Date("2026-11-07T01:05:00Z");
  const full = page(names, names.map((p, i) => card(p, "/" + (i + 501) + ".html", p + "新规")).join(""));
  const channels = await readEbrunRetail([], observed, async () => full);
  for (const row of channels) row.sourcePage = "https://m.ebrun.com/";
  for (const row of channels) Object.assign(row.items[0]!, {excerpt: "不可沿用", modelInput: "不可信"});
  const data = {sourcePage: "https://m.ebrun.com/", method: "browser-visible-list", observedAt: observed.toISOString(), channels};
  const partial = await readEbrunRetail([], now, async () => page(["抖音"], card("抖音", "/789.html", "本次直读")), data);
  const other = partial[0]!;
  assert.equal(partial[1]!.items[0]!.title, "本次直读");
  assert.equal(partial[1]!.browserObservedAt, undefined);
  assert.equal(other.status, "ok");
  assert.equal(Date.parse(other.lastSuccessAt!), observed.getTime());
  assert.equal(Date.parse(other.lastAttemptAt), now.getTime());
  assert.equal(other.browserObservedAt, other.lastSuccessAt);
  assert.match(other.error!, /采用本机浏览器核对/);
  assert.deepEqual(other.items[0], {url:"https://m.ebrun.com/501.html", title:"淘宝天猫新规",
    excerpt:null, publishedAt:"2026-11-06T18:15:01.000+08:00"});
  const later = new Date("2026-11-08T01:05:00Z");
  const expired = await readEbrunRetail(partial, later, async () => "", data);
  assert.equal(expired[0]!.status, "error");
  assert.equal(expired[0]!.lastSuccessAt, other.lastSuccessAt);
  const recovered = await readEbrunRetail(expired, new Date("2026-11-09T01:06:00Z"), async () => full, data);
  assert.equal(recovered[0]!.error, undefined);
  assert.equal(recovered[0]!.browserObservedAt, undefined);
  const cachedFailure = await readEbrunRetail([], observed, async () => "");
  const lateObservation = await readEbrunRetail(cachedFailure, now, async () => {throw Error("不应再次访问")}, data);
  assert.equal(lateObservation[0]!.status, "ok");
  assert.equal(lateObservation[0]!.lastAttemptAt, cachedFailure[0]!.lastAttemptAt);
  assert.deepEqual(await readEbrunRetail(lateObservation, now, async () => {throw Error("不应再次访问")}, data), lateObservation);
});

test("reject future, unregistered, mislabeled and incomplete browser evidence", async () => {
  const now = new Date("2026-11-07T01:00:00Z");
  const full = page(names, names.map((p,i)=>card(p,"/"+(1+i)+".html",p+"新规")).join(""));
  const channels = await readEbrunRetail([], now, async () => full);
  for (const row of channels) row.sourcePage = "https://m.ebrun.com/";
  const data = {sourcePage:"https://m.ebrun.com/",method:"browser-visible-list",observedAt:now.toISOString(),channels};
  const failed = async (snapshot: unknown) => readEbrunRetail([], now, async () => "", snapshot);
  assert.ok((await failed({...data, observedAt:"2026-11-08T01:00:00.000Z"})).every(r=>r.status==="error"));
  assert.ok((await failed({...data, channels:channels.slice(1)})).every(r=>r.status==="error"));
  for (const invalid of [{url:"https://unrelated.example/1.html"}, {publishedAt:"2026-11-08T01:00:00.000Z"}, {title:"  "}]) {
    const malformed = structuredClone(data);
    Object.assign(malformed.channels[2]!.items[0]!, invalid);
    assert.equal((await failed(malformed))[2]!.status, "error");
  }
  const swapped = structuredClone(data);
  swapped.channels[0]!.name = swapped.channels[1]!.name;
  assert.ok((await failed(swapped)).every(r=>r.status==="error"));
});


test("a temporary homepage failure retries once after thirty minutes and retains the last list in between", async () => {
  const now = new Date("2026-11-07T01:00:00Z");
  const html = page(names, names.map((p, i) => card(p, "/" + (1 + i) + ".html", p + "新规")).join(""));
  const previous = await readEbrunRetail([], new Date(+now - 86_400_000), async () => html);
  let calls = 0;
  const failure = await readEbrunRetail(previous, now, async () => { calls++; throw Error("temporary failure"); });
  assert.equal(calls, 1);
  assert.ok(failure.every((row, i) => row.status === "error" && row.items.length === previous[i]!.items.length));
  assert.deepEqual(await readEbrunRetail(failure, new Date(+now + 29 * 60_000), async () => { calls++; return html; }), failure);
  assert.equal(calls, 1);
  const recovered = await readEbrunRetail(failure, new Date(+now + 30 * 60_000), async () => { calls++; return html; });
  assert.equal(calls, 2);
  assert.ok(recovered.every(row => row.status === "ok"));
  assert.deepEqual(await readEbrunRetail(recovered, new Date(+now + 60 * 60_000), async () => { calls++; return html; }), recovered);
  assert.equal(calls, 2);
});
