// Private reader integration: all listing requests in this test stay on loopback.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readPlatformReviews } from "./platform-reviews.ts";
import type { Feed } from "./read.ts";

process.env.PRIVATE_FEED_HOSTS = "127.0.0.1";
const {prepare, read} = await import("./read.ts");
const {bigcommerceChanges, bigcommerceUpdates, meridianReleases, mabangUpdates, mabangCards, mabangArticle, readMabangUpdates} = await import("./merchant-feeds.ts");
const expired = new Date(Date.now() - 25 * 3600_000).toISOString();

test("a dated page and today's confirmed event supply separate evidence to both model calls", () => {
  const url = "https://example.org/official/rule";
  const checkedAt = "2026-11-07T14:00:00+08:00";
  const officialEvent = { phase: "effective" as const, eventDay: "2026-11-07", effectiveDay: "2026-11-07",
    checkedAt, summary: "编辑给读者的中文说明。", relatedUrls: [] };
  const excerpt = "本规范于十一月七日首次生效。";
  const {channels} = prepare([{source: "规则发布方", name: "已核原文", tier: "T1", kind: "html", sourcePage: url,
    feedUrl: url, refreshMode: "verified", excerptVersion: 1, status: "ok", lastAttemptAt: checkedAt, lastSuccessAt: checkedAt,
    items: [{ title: "交易规范生效", url, excerpt, publishedAt: null, publicationDay: "2026-10-31", officialEvent }] }]);
  const entry = channels[0].items[0];
  assert.equal(entry.publishedAt, null);
  assert.ok("modelInput" in entry && entry.modelInput);
  for (const input of [entry.modelInput.prefilter, entry.modelInput.score]) {
    assert.ok(input.includes(excerpt));
    assert.ok(input.includes("2026-10-31") && input.includes("2026-11-07"));
    assert.ok(!input.includes(officialEvent.summary));
  }
  assert.match(entry.modelInput.score, /【原文节选[^】]*】/u);
});

test("an ordinary listing or subscription tells both editorial steps they only received a summary", () => {
  const checkedAt = "2026-11-07T14:00:00+08:00";
  const url = "https://example.org/retail/update";
  for (const kind of ["rss", "html"] as const) {
    const {channels} = prepare([{source: "电商媒体", name: "经营动态", tier: "T2", kind,
      sourcePage: url, feedUrl: url, excerptVersion: 1, status: "ok", lastAttemptAt: checkedAt, lastSuccessAt: checkedAt,
      items: [{title: "商家发货规则调整", url, excerpt: "指定品类发货时限改为48小时。", publishedAt: checkedAt}]}]);
    const entry = channels[0]!.items[0]!;
    assert.ok("modelInput" in entry && entry.modelInput);
    assert.match(JSON.parse(entry.modelInput.prefilter), /仅摘要/u);
    assert.match(entry.modelInput.score, /【仅摘要（未提供完整原文）】\n指定品类发货时限改为48小时。/u);
    assert.doesNotMatch(entry.modelInput.score, /【完整正文】/u);
  }
});

test("a checked rule keeps its original check time and does not acquire a publication date on refresh", async t => {
  const dir = await mkdtemp(join(tmpdir(), "merchant-rules-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sourcePage = "https://learn-jdm.jd.com/knowledge/rule";
  const item = { title: "保证金公示", url: sourcePage + "/detail?ruleId=1", excerpt: "预计周五生效。", publishedAt: null };
  const save = (url: string) => writeFile(join(dir, "jd.json"), JSON.stringify({
    source: "京东", sourcePage, checkedAt: "2020-05-10T12:00:00+08:00", items: [{ ...item, url }],
  }));
  assert.deepEqual(readPlatformReviews(dir), []);
  await save(item.url);
  const result = readPlatformReviews(dir);
  assert.equal(result.length, 1);
  assert.equal(result[0].refreshMode, "reviewed");
  assert.equal(result[0].lastSuccessAt, "2020-05-10T12:00:00.000+08:00");
  assert.equal(result[0].items[0]?.publishedAt, null);
  assert.deepEqual(readPlatformReviews(dir, result), result);
  await save("https://example.invalid/detail?ruleId=1");
  const [cached] = readPlatformReviews(dir, result);
  assert.equal(cached.status, "error");
  assert.equal(cached.lastSuccessAt, result[0].lastSuccessAt);
  assert.deepEqual(cached.items, [item]);
});

test("a scoped RSS retains off-list originals, removes retitled notices, and restarts when its scope changes", async t => {
  const delivery = ["delivery", "邮递服务恢复"];
  const weather = ["weather", "天气预报"];
  let entries = [delivery, weather];
  let revision = 1;
  const server = createServer((req, res) => {
    const tag = '"' + revision + '"';
    if (req.headers["if-none-match"] === tag) return res.writeHead(304).end();
    const items = entries.map(([id, title]) =>
      `<item><title>${title}</title><link>https://example.invalid/${id}</link></item>`);
    res.writeHead(200, { "content-type": "application/rss+xml", etag: tag });
    res.end('<rss version="2.0"><channel><title>公告</title>' + items.join("") + "</channel></rss>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port + "/general";
  const feed: Feed = { kind: "rss", tier: "T1", source: "官方", name: "邮递公告", sourcePage: url, feedUrl: url, titleIncludes: ["邮递"] };
  const first = await read(feed);
  assert.equal(first.status, "ok");
  assert.deepEqual(first.items.map(i => i.title), [delivery[1]]);

  async function refresh(prior: typeof first, list: string[][]) {
    entries = list;
    revision++;
    return read(feed, { ...prior, lastAttemptAt: expired });
  }
  const quiet = await refresh(first, [weather]);
  assert.equal(quiet.status, "ok");
  assert.deepEqual(quiet.items, first.items);
  const blank = await refresh(quiet, []);
  assert.equal(blank.status, "error");
  assert.equal(blank.lastSuccessAt, quiet.lastSuccessAt);
  assert.deepEqual(blank.items, first.items);
  const next = ["post", "邮递服务暂停"];
  const updated = await refresh(blank, [next, weather, [delivery[0], "交通提示"]]);
  assert.equal(updated.status, "ok");
  assert.deepEqual(updated.items.map(i => i.title), [next[1]]);
  // The HTTP object has not changed. Its old validator and cached list must
  // not suppress reevaluation when this URL is repurposed for a different column.
  const changed = await read({ ...feed, titleIncludes: ["天气"] }, updated);
  assert.equal(changed.status, "ok");
  assert.deepEqual(changed.items.map(i => i.title), [weather[1]]);
});

test("a merchant AI release retains rollout and review limits from its official subscription", async t => {
  const title = "Create rules with AI Assist";
  const note = "Merchandisers can draft ranking changes by describing a new product placement rule. ".repeat(4)
    + "An operator must approve the proposed rule before publication.";
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/rss+xml" });
    res.end(`<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><item>
      <title>${title}</title><link>https://example.invalid/official-note</link><pubDate>Fri, 06 Nov 2026 00:39:08 GMT</pubDate>
      <description>Short preview...</description><category>Beta</category><category>Merchandising</category>
      <content:encoded><![CDATA[<p>${note}</p>]]></content:encoded></item></channel></rss>`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port;
  const feed: Feed = { kind: "rss", tier: "T1", source: "Algolia", name: "产品更新", feedUrl: url,
    sourcePage: url, category: "ai-commerce", titleIncludes: ["AI Assist"] };
  const first = await read(feed);
  const item = first.items[0];
  assert.equal(item?.publishedAt, "2026-11-06T08:39:08.000+08:00");
  assert.match(item?.excerpt || "", /Beta/);
  assert.match(item?.excerpt || "", /must approve/);
  assert.deepEqual(await read(feed, first), first);
});

test("BigCommerce keeps individual original links, printed days and merchant controls from a weekly issue", () => {
  const lead = "Store Management MCP is now in early access for all stores";
  const cart = "Brand Agent can change quantities";
  const leadId = "2026-11-19-store-management-mcp";
  const cartId = "2026-11-19-brand-agent-cart-editing";
  const issue = (day: number, byline: string, body: string) =>
    `<article class="fern-changelog-content"><a href="/developer/changelog/2026/11/${day}">${byline}</a>
    <div class="fern-prose">${body}</div></article>`;
  const html = issue(19,"November 19, 2026",`
    <h2 id="${leadId}">${lead}</h2><p>The feature is in early access.</p><ul>
    <li>Turn it on in the control panel: the store owner accepts terms.</li>
    <li>Grant access per user: each user starts with no access.</li></ul>
    <h2>Improvements</h2>
    <details class="fern-accordion-item" id="${cartId}"><summary>${cart}</summary><div role="region">
    <p>Shoppers can now edit a quantity or remove one item.</p>
    <ul><li>Store-level control: a merchant can disable the Edit Cart skill.</li></ul></div></details>
    <details class="fern-accordion-item" id="2026-11-19-tax"><summary>Maintenance note</summary><div role="region">
    <p>Routine changes</p></div></details>`)
    + issue(20,"November 18, 2026",`<h2 id="2026-11-20-title">Shopping Agent renamed</h2><p>Conflicting date.</p>`)
    + issue(26,"November 26, 2026",`<h2 id="2026-11-26-title">Shopping Agent planned</h2><p>Future day.</p>`);
  const checked = "2026-11-20T10:00:00+08:00";
  const rows = bigcommerceChanges(html,new Date(checked));
  assert.deepEqual(rows.map(r=>r.title),[lead,cart]);
  assert.deepEqual(rows.map(r=>r.url),[leadId,cartId].map(id=>bigcommerceUpdates.sourcePage+"/2026/11/19#"+id));
  assert.ok(rows.every(r=>r.publicationDay==="2026-11-19"));
  assert.match(rows[0].excerpt!,/store owner accepts terms.*no access/);
  assert.match(rows[1].excerpt!,/can disable the Edit Cart skill/);
  const material = prepare([{...bigcommerceUpdates, excerptVersion:1, status:"ok", lastAttemptAt:checked, lastSuccessAt:checked, items:rows}]);
  const item = material.channels[0].items[0];
  assert.ok("modelInput" in item && item.modelInput?.score.includes("原文节选"));
  assert.equal((material.channels[0].items[1] as {merchantToolQuote?:string}).merchantToolQuote,
    "Shoppers can now edit a quantity or remove one item.");
  const invitation = {...rows[1], excerpt:"Merchants can now sign up to be notified."};
  assert.ok(!("merchantToolQuote" in prepare([{...bigcommerceUpdates, excerptVersion:1, status:"ok",
    lastAttemptAt:checked, lastSuccessAt:checked, items:[invitation]}]).channels[0].items[0]));
  assert.throws(()=>bigcommerceChanges(issue(20,"November 18, 2026","")),/原刊日期/);
  assert.deepEqual(bigcommerceChanges(issue(19,"November 19, 2026","<p>No relevant change.</p>")),[]);
});

test("a daily refresh handles unchanged RSS, a directory redesign and recovery without losing the last good data", async () => {
  const requests: string[] = [];
  let changedMarkup = false;
  const server = createServer((req, res) => {
    requests.push(req.url!);
    if (req.url === "/rss") {
      if (req.headers["if-none-match"] === '"v1"') return res.writeHead(304).end();
      res.writeHead(200, {"content-type": "application/rss+xml", etag: '"v1"'});
      res.end('<rss version="2.0"><channel><title>试验订阅</title><item><title>报名时间公告</title><link>https://example.invalid/a</link><pubDate>Thu, 05 Nov 2026 12:00:00 +0800</pubDate><description>开放商家报名，截止时间见公告。</description></item></channel></rss>');
    } else if (req.url === "/directory") {
      res.writeHead(200, {"content-type": "text/html;charset=utf-8"});
      res.end(changedMarkup ? "<main>目录暂不可用</main>" : '<ul><li><a href="https://example.invalid/a">商家报名公告</a><span>2026-11-05</span></li></ul>');
    } else res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = "http://127.0.0.1:" + address.port;
    const rss: Feed = {source: "测试媒体", name: "试验订阅", kind: "rss", tier: "T2", sourcePage: origin, feedUrl: origin + "/rss"};
    const first = await read(rss);
    assert.equal(first.status, "ok");
    assert.equal(first.items.length, 1);
    assert.equal(first.items[0]!.excerpt, "开放商家报名，截止时间见公告。");
    assert.deepEqual(await read(rss, first), first);
    assert.deepEqual(requests, ["/rss"]);
    const again = await read(rss, {...first, lastAttemptAt: expired});
    assert.equal(again.status, "ok");
    assert.deepEqual(again.items, first.items);

    const dir: Feed = {...rss, kind: "html", tier: "T1", feedUrl: origin + "/directory",
      listConfig: {itemSelector: "li", titleSelector: "a", publishedAtSelector: "span"}};
    const before = await read(dir);
    assert.equal(before.status, "ok");
    assert.equal(before.items[0]?.publicationDay, "2026-11-05");
    assert.equal(before.items[0]?.excerpt, null);
    changedMarkup = true;
    const failure = await read(dir, {...before, lastAttemptAt: expired});
    assert.equal(failure.status, "error");
    assert.equal(failure.lastSuccessAt, before.lastSuccessAt);
    assert.deepEqual(failure.items, before.items);
    const attempts = requests.length;
    assert.deepEqual(await read(dir, failure), failure);
    assert.equal(requests.length, attempts);
    changedMarkup = false;
    const recovered = await read(dir, {...failure, lastAttemptAt: new Date(Date.now() - 31 * 60_000).toISOString()});
    assert.equal(recovered.status, "ok");
    assert.deepEqual(recovered.items, before.items);
    assert.deepEqual(requests, ["/rss", "/rss", "/directory", "/directory", "/directory"]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("edits between source checks start one new score batch and preserve the original event dates", () => {
  const url = "https://example.com/merchant";
  const checkedAt = "2026-11-07T19:43:04.170+08:00";
  const publishedAt = "2026-11-06T18:00:00+08:00";
  const channel: Feed = {source: "示例平台", name: "规则", tier: "T1", kind: "html", sourcePage: url, feedUrl: url};
  const reading = {...channel, excerptVersion: 1 as const, status: "ok" as const,
    lastAttemptAt: checkedAt, lastSuccessAt: checkedAt,
    items: [{title: "费用说明", url, excerpt: "原文公告发布于昨日", publishedAt}]};
  const original = JSON.parse(JSON.stringify(prepare([reading])));
  const edited = {...reading, items: [{...reading.items[0]!, title: "运费说明"}]};
  const now = new Date("2026-11-07T20:01:02+08:00");
  const revised = prepare([edited], original, now);
  assert.equal(Date.parse(revised.checkedAt), +now);
  assert.equal(revised.channels[0]!.lastAttemptAt, checkedAt);
  assert.equal(revised.channels[0]!.items[0]!.publishedAt, publishedAt);
  // Another refresh rehydrates JSON from disk, including model inputs, in a different key order.
  const saved = JSON.parse(JSON.stringify(revised));
  saved.channels[0] = Object.fromEntries(Object.entries(saved.channels[0]).reverse());
  assert.equal(prepare([edited], saved, new Date(+now + 60_000)).checkedAt, revised.checkedAt);
  assert.equal(Date.parse(prepare([], saved, new Date(+now + 60_000)).checkedAt), +now + 60_000);
});

test("a package's availability and first-party budget change must describe the same stable version", async () => {
  const row = {title: "2.2.0", url: "https://pypi.org/project/google-meridian/2.2.0/",
    publishedAt: "2026-11-06T06:08:39+08:00", excerpt: "Common package description"};
  const notes = "## [2.2.0] - 2026-11-05\n*   Fix budget optimization stopping early.\n## [2.1.0] - 2026-09-25\n*   Add a marketing budget widget.\n";
  const [entry] = await meridianReleases([row], [], async () => notes);
  assert.equal(entry?.publishedAt, row.publishedAt);
  assert.equal(entry?.excerpt, "Fix budget optimization stopping early.");
  assert.match(entry!.url, /v2\.2\.0\/CHANGELOG/);
  assert.deepEqual(await meridianReleases([row], [entry!], async () => {throw Error("unneeded");}), [entry]);
  await assert.rejects(meridianReleases([row], [], async () => notes.slice(notes.indexOf("## [2.1.0]"))), /不一致/);
  await assert.rejects(meridianReleases([{...row, url: "https://example.org/2.2.0/"}], [], async () => notes), /正式版本/);
  assert.deepEqual(await meridianReleases([row], [], async () => notes.replace("Fix budget optimization stopping early.", "Refactor a private module.")), []);
});

test("Mabang's current directory isolates dated first-party AI product notes and merges repeated cards", async () => {
  const url = (id: number) => `https://www.mabangerp.com/article/main_contentDetails_${id}.htm`;
  const card = (id: number, title: string) => `<div class="ctt_article"><a class="article_text" href="${url(id)}"><h2>${title}</h2></a><div class="article_time">2026-11-20</div></div>`;
  const title = "Kitt.Plus 马帮企业级AI Agent重磅发布！";
  let listing = `<div class="center-left"><div class="swiper-container"><a href="${url(1)}"><h1>${title}</h1></a></div></div>
    <div id="runAll">${card(1, title)}${card(2, "马帮 ERP 在跨交会演示 AI 业务")}${card(3, "AI ERP 排行榜")}</div>
    <a href="${url(4)}"><h2>马帮 AI 新闻发布</h2></a>`;
  assert.deepEqual(mabangCards(listing), [{title, url: url(1)}]);
  assert.deepEqual(mabangCards(`<div id="runAll">${card(1, title).replace(url(1), "https://example.invalid/article/main_contentDetails_1.htm")}</div>`), []);
  assert.deepEqual(mabangCards(`<div id="runAll">${card(1, title).replace(url(1), url(1) + "?id=2")}</div>`), []);
  const article = (title: string, day = "2026-11-11") => `<div class="left_content"><div class="left-title">${title}</div>
    <div class="left-share"><div><span>${day}</span></div></div><div class="news_desc"><p>种子用户已使用，数据仅在授权范围内读取。</p><img src="/private.png"><script>doNotInclude()</script></div></div>`;
  let calls: string[] = [];
  const page = async (input: string) => { calls.push(input); return input === mabangUpdates.feedUrl ? listing : article(input === url(1) ? title : "马帮 AI 库存查询指南"); };
  const now = new Date("2026-11-21T01:00:00+08:00");
  const first = await readMabangUpdates(page, now);
  assert.equal(first.length, 1);
  assert.equal(first[0]!.publicationDay, "2026-11-11");
  assert.equal(first[0]!.publishedAt, "2026-11-11T00:00:00.000+08:00");
  assert.equal(first[0]!.excerpt, "种子用户已使用，数据仅在授权范围内读取。");
  assert.deepEqual(calls, [mabangUpdates.feedUrl, url(1)]);
  calls = [];
  assert.deepEqual(await readMabangUpdates(page, now), first);
  listing = `<div id="runAll">${card(1, title)}${card(5, "马帮 AI 库存查询指南")}</div>`;
  const next = await readMabangUpdates(page, now);
  assert.deepEqual(next.filter(row => !first.some(old => old.url === row.url)).map(row => row.url), [url(5)]);
  listing = `<div id="runAll">${card(2, "本月行业活动回顾")}</div>`;
  assert.deepEqual(await readMabangUpdates(page, now), []);
  listing = "<main>请登录后继续</main>";
  await assert.rejects(readMabangUpdates(page, now), /未返回内容卡片/);
  listing = `<div id="runAll">${card(1, title)}</div>`;
  await assert.rejects(readMabangUpdates(async input => {
    if (input === mabangUpdates.feedUrl) return listing;
    throw Error("HTTP 403");
  }, now), /HTTP 403/);
  const item = {title, url: url(1)};
  assert.throws(() => mabangArticle(item, article("另一个标题"), now), /无法核对/);
  assert.throws(() => mabangArticle(item, article(title, "2026-02-30"), now), /无法核对/);
  assert.throws(() => mabangArticle(item, article(title, "") + "<footer>2026-11-21</footer>", now), /无法核对/);
  assert.equal(mabangArticle(item, article(title, "2026-11-22"), now), null);
  assert.ok(mabangArticle(item, article(title).replace("种子用户已使用", "原文预览".repeat(200)), now)!.excerpt!.length <= 600);
  const long = article(title).replace("<p>种子用户", "<p>" + "产品介绍。".repeat(180) + "</p><p>种子用户");
  const preview = mabangArticle(item, long, now)!.excerpt!;
  assert.ok(preview.length <= 600 && preview.includes("种子用户已使用，数据仅在授权范围内读取。"));
  // Old first-discovery material remains a reference; a new check is not a new publication.
  const channel = {...mabangUpdates, excerptVersion: 1 as const, status: "ok" as const, lastAttemptAt: now.toISOString(),
    lastSuccessAt: now.toISOString(), items: first};
  assert.ok(!prepare([channel], undefined, now).channels[0]!.items[0]!.modelInput);
});


test("the hourly Ebrun bulletin retains only recent rollover, drops withdrawals and preserves more than fifty originals", async t => {
  const now = Date.parse("2026-11-21T19:00:00+08:00");
  t.mock.timers.enable({apis: ["Date"], now});
  const url = "https://www.ebrun.com/newest/";
  const feed: Feed = {source: "亿邦动力", name: "亿邦动力 · 电商快讯", tier: "T2", kind: "html", sourcePage: url, feedUrl: url};
  const item = (id: number, time: number) => ({title: "公告 " + id, url: `https://www.ebrun.com/20261121/${id}.shtml`,
    publishedAt: new Date(time).toISOString(), excerpt: "原文简述 " + id});
  const rolledOff = Array.from({length: 60}, (_, i) => item(1000 + i, now - (5 * 60 + i * 5) * 60_000));
  const withdrawn = item(2000, now - 30 * 60_000);
  const existing = item(2001, now - 60 * 60_000);
  const expiredItem = item(2002, now - 49 * 3600_000);
  let entries = [...rolledOff, withdrawn, existing, expiredItem];
  let calls = 0;
  let fail = false;
  const fetch = async () => {calls++; if (fail) throw new Error("暂不可用"); return entries;};
  const first = await read(feed, undefined, fetch);
  assert.equal(first.status, "ok");
  assert.equal(first.items.length, 63);
  t.mock.timers.setTime(now + 59 * 60_000);
  assert.deepEqual(await read(feed, first, fetch), first);
  assert.equal(calls, 1);
  const newest = item(2003, now + 60 * 60_000);
  const corrected = {...existing, excerpt: "来源修订后的简述"};
  entries = [newest, corrected, corrected];
  t.mock.timers.setTime(now + 60 * 60_000);
  const next = await read(feed, first, fetch);
  assert.equal(calls, 2);
  assert.equal(next.items.length, 62);
  assert.equal(next.items.find(i => i.url === existing.url)?.excerpt, corrected.excerpt);
  assert.ok(!next.items.some(i => i.url === withdrawn.url || i.url === expiredItem.url));
  assert.deepEqual(next.items.find(i => i.url === rolledOff[0]!.url), rolledOff[0]);
  fail = true;
  t.mock.timers.setTime(now + 2 * 60 * 60_000);
  const error = await read(feed, next, fetch);
  assert.equal(error.status, "error");
  assert.deepEqual(error.items, next.items);
  t.mock.timers.setTime(now + 2 * 60 * 60_000 + 29 * 60_000);
  assert.deepEqual(await read(feed, error, fetch), error);
  assert.equal(calls, 3);
  fail = false;
  t.mock.timers.setTime(now + 2 * 60 * 60_000 + 30 * 60_000);
  assert.equal((await read(feed, error, fetch)).status, "ok");
  assert.equal(calls, 4);
  // Other public directories retain their daily interval.
  const other = {...feed, feedUrl: "https://www.ebrun.com/label/365126"};
  const daily = await read(other, undefined, fetch);
  t.mock.timers.setTime(now + 4 * 60 * 60_000);
  assert.deepEqual(await read(other, daily, fetch), daily);
  assert.equal(calls, 5);
});
