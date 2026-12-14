// A source refresh may finish before its scores. Exercise both states using the same admin page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { get as httpGet } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import type { LocalReaderView } from "../../../modules/local-reader/types.ts";
import type { ReaderUpdateHistory, UpdateObservation } from "../../../modules/local-reader/update-history.ts";
import { platformOriginals } from "../../../modules/local-reader/platform-originals.ts";
import { retailDesks } from "../../../modules/local-reader/retail-desks.ts";
import { nativeTimeline } from "../../../modules/local-reader/front.ts";
import { applications } from "../../../modules/commerce-desk/applications.ts";
import type { TimelineResponse } from "@aihot/contracts/site";
import type { LocalPublicationEditions } from "@aihot/contracts/admin";
import type { LocalPublicationCycle, LocalPublicationCycleResponse } from "@aihot/contracts/admin";
import { fakeApi, feedItem, itemDetail, startWebServer, visit } from "./web-server.ts";

test("the local admin can filter a scored article and see its original when new scores are pending", async () => {
  const name = "本地样例 · 公告";
  const url = "https://example.org/merchant/notice";
  const view: LocalReaderView = {
    checkedAt: "2026-11-07T09:00:00+08:00", scoredAt: "2026-11-07T09:04:00+08:00", modelId: "本机样例模型",
    scoreState: "complete", notice: null, toolReviewCount: 0, ruleReview: { day: "2026-11-07", candidates: [] },
    channels: [{ name, source: "本地样例", sourcePage: null, tier: "T1", status: "ok", lastAttemptAt: null, lastSuccessAt: null, latestPublicationDay: "2026-03-04", count: 1 }],
    totals: { sources: 1, channels: 1, articles: 1, scored: 1, selected: 1 },
    statusCounts: { selected: 1 }, page: 1, pageSize: 25, filteredCount: 1,
    rows: [{ url, title: "商家费率更新", excerpt: "", source: "本地样例", channels: [name], publishedAt: null,
      publicationMonth: null, publicationDay: null, updatedAt: "2026-11-06T11:00:00+08:00", tier: "T1",
      threshold: 60, firstScore: 85, secondScore: 82, score: 83, status: "selected", reason: "费用变化有明确出处", evidence: "费率下调" }],
  };
  const api = fakeApi((reqUrl, res, req) => {
    if (!reqUrl.pathname.startsWith("/api/admin/")) return;
    if (req.headers.cookie !== "local_admin=fixture") { res.statusCode = 401; return {}; }
    if (reqUrl.pathname === "/api/admin/me") return { name: "管理员", csrf: "fixture", dev: false };
    if (reqUrl.pathname === "/api/admin/nav-counts") return {};
    if (reqUrl.pathname === "/api/admin/local-reader") {
      if (reqUrl.searchParams.get("status") === "historical") return { ...view, rows: [], filteredCount: 0 };
      return view;
    }
  });
  const web = await startWebServer(api, { AIHOT_ENVIRONMENT: "local-demo", WEB_HOST: "127.0.0.1",
    ECHO_LOCAL_FRONT_TOKEN: "admin-read-fixture" });
  try {
    const browser = await chromium.launch({ channel: "chromium" });
    try {
      const page = await browser.newPage();
      await page.context().addCookies([{ name: "local_admin", value: "fixture", url: web.origin }]);
      const admin = web.origin + "/admin/local-reader";
      await visit(page, admin);
      const article = page.locator("article");
      await expect(article.getByRole("link", { name: "商家费率更新" })).toHaveAttribute("href", url);
      await expect(article).toContainText("第一轮 85");
      await expect(article).toContainText("第二轮 82");
      await expect(article).toContainText("更新于");
      await page.getByText("栏目与同步情况", {exact:false}).click();
      const sources = page.locator("details").filter({has:page.getByText("栏目与同步情况", {exact:false})});
      await expect(sources).toContainText("最新原刊 2026-03-04");
      await expect(sources).toContainText("正常");
      view.channels[0] = {...view.channels[0]!, status:"error", lastSuccessAt:view.checkedAt};
      await visit(page,admin);
      await page.getByText("栏目与同步情况", {exact:false}).click();
      await expect(sources).toContainText("本次读取失败");
      await expect(sources).toContainText("上次成功");
      await expect(sources).toContainText("最新原刊 2026-03-04");
      view.channels[0] = {...view.channels[0]!, status:"ok", latestPublicationDay:null};
      await visit(page,admin);
      await page.getByText("栏目与同步情况", {exact:false}).click();
      await expect(sources).toContainText("原刊日期缺失或无有效日期");
      await expect(sources).not.toContainText("最新原刊 2026-11-07");
      view.channels[0] = {...view.channels[0]!, count:0};
      await visit(page,admin);
      await page.getByText("栏目与同步情况", {exact:false}).click();
      await expect(sources).toContainText("最新原刊：尚无条目");
      view.toolReviewCount = 1;
      view.rows[0] = {...view.rows[0]!, status: "no_new_value", modelReviewReason: "模型判断为预告",
        toolReviewQuote: "Merchants can now draft rules."};
      await page.getByRole("link", {name: /商家功能复核/}).click();
      await expect(page).toHaveURL(/status=tool-review/);
      await expect(article).toContainText("Merchants can now draft rules.");
      await expect(article).toContainText("模型判断为预告");
      await expect(article.getByRole("link", {name: "商家费率更新"})).toHaveAttribute("href", url);
      await page.getByLabel("筛选评分状态").selectOption("historical");
      await page.getByRole("button", { name: "筛选" }).click();
      await expect(page.getByText("没有符合这些条件的文章")).toBeVisible();

      view.toolReviewCount = 0;
      view.rows[0] = { ...view.rows[0]!, firstScore: null, secondScore: null, score: null, status: "unscored", reason: "", evidence: "", toolReviewQuote: undefined };
      Object.assign(view, { scoreState: "pending", modelId: null, scoredAt: null, notice: "本批订阅尚无完成的评分结果。", statusCounts: { unscored: 1 } });
      Object.assign(view.totals, { scored: 0, selected: 0 });
      await page.getByRole("link", { name: "清除筛选" }).click();
      await expect(page.getByRole("status").filter({ hasText: view.notice! })).toBeVisible();
      await expect(article.getByRole("link", { name: "商家费率更新" })).toBeVisible();
      await expect(article).not.toContainText("第一轮");
    } finally { await browser.close(); }
  } finally { await web.stop(); }
});

test("the local site's root and all-news page show the actual local feed to readers, including navigation data", async () => {
  const token = "private-server-test-value";
  const row = feedItem({ id: "lr-" + "3".repeat(64), title: "样例商家费用说明已更新", score: 83, firstScore: 82, secondScore: 85, threshold: 76 });
  const original = "https://example.org/fees";
  const filters = { category: null, tag: null, channel: "all" };
  const queries: string[] = [];
  let incomplete = false;
  let retail: NonNullable<TimelineResponse["coverage"]>["retail"];
  const api = fakeApi((url, res, req) => {
    if (url.pathname === "/api/auth/password" && req.method === "POST") {
      res.writeHead(303, { Location: "/admin/local-reader" });
      res.end();
      return;
    }
    if (!url.pathname.startsWith("/internal/local-front/")) return;
    if (req.headers["x-echo-local-front"] !== token) { res.statusCode = 404; return {}; }
    queries.push(url.searchParams.get("q") ?? "");
    res.setHeader("Cache-Control", "private, no-store");
    if (url.pathname.endsWith("/timeline")) return {
      cards: incomplete ? [] : [{ item: row, anchorAt: row.timelineAt, key: row.id, group: null }], filters, hot: null, nextCursor: null, dayCounts: {},
      coverage: incomplete || retail ? { checkedAt: row.timelineAt, subscriptions: 3, checked: 2, unique: 10, scored: 0, pending: incomplete, retail } : undefined,
    };
    if (url.pathname.endsWith("/reports/daily/search") && url.searchParams.get("q") === "unreadable") {res.statusCode=503;return {};}
    if (url.pathname.endsWith("/reports/daily/search")) return {query:"fee", page:1, pageCount:1, total:1,
      items:[{edition:"2026-10-15", anchor:"r-archived", title:"往期费用调整", summary:"十月公布的变化", source:"商家中心", url:"https://shop.example/old-fee"}]};
    if (url.pathname.endsWith("/pool")) return { items: [row], filters: { ...filters, q: url.searchParams.get("q"), tab: "time" }, page: 1, pageCount: 1, total: 1, todayCount: 0, freshness: row.timelineAt };
    if (url.pathname.endsWith("/items/" + row.id)) return itemDetail({ ...row, x: null, links: { original }, readingMode: "summary-only", body: null, indexable: false, markdownAvailable: false });
    res.statusCode = 404;
    return {};
  });
  const web = await startWebServer(api, { AIHOT_ENVIRONMENT: "local-demo", WEB_HOST: "127.0.0.1", ECHO_LOCAL_FRONT_TOKEN: token });
  try {
    const incompleteSearch = await fetch(web.origin + "/all?q=unreadable");
    assert.equal(incompleteSearch.status, 200);
    const searchBody = await incompleteSearch.text();
    assert.ok(searchBody.includes(row.title) && searchBody.includes("往期日报暂时无法读取"));
    for (const path of ["/", "/all?q=fee", "/_.data", "/all.data?q=fee"]) {
      const response = await fetch(web.origin + path);
      assert.equal(response.status, 200, path);
      assert.match(response.headers.get("cache-control")!, /private, no-store/);
      assert.match(response.headers.get("x-robots-tag")!, /noindex/);
      const body = await response.text();
      assert.ok(body.includes(row.title) && body.includes(row.id), path);
      if (path === "/all?q=fee") assert.ok(body.includes("/daily/2026-10-15#r-archived") && body.includes("往期费用调整"));
      if (path === "/") assert.ok(body.includes("只看未读") && body.includes("主导航"), path);
      assert.ok(!body.includes(token) && !body.includes("【演练】"), path);
    }
    assert.ok(queries.includes("fee"));
    const item = await fetch(web.origin + "/items/" + row.id);
    assert.equal(item.status, 200);
    assert.ok((await item.text()).includes(original));
    const head = await fetch(web.origin + "/api/site/timeline");
    assert.equal((await head.json()).cards[0].item.id, row.id);
    // A browser may submit a local form with Origin: null under a no-referrer policy.
    const signIn = await fetch(web.origin + "/api/auth/password", { method: "POST",
      headers: { origin: "null", "content-type": "application/x-www-form-urlencoded" },
      body: "password=fixture", redirect: "manual" });
    assert.equal(signIn.status, 303);
    assert.equal(signIn.headers.get("location"), "/admin/local-reader");
    for (const headers of [{ host: "elsewhere.example" }, { "sec-fetch-site": "cross-site" }, { origin: "https://elsewhere.example" }]) {
      const status = await new Promise(resolve => httpGet(web.origin + "/all.data", { headers }, res => { res.resume(); resolve(res.statusCode); }));
      assert.equal(status, 404);
    }
    assert.equal((await fetch(web.origin + "/internal/local-front/timeline")).status, 404);
    incomplete = true;
    const awaiting = await (await fetch(web.origin + "/")).text();
    assert.ok(awaiting.includes("本轮资讯筛选尚未完成"));
    assert.match(awaiting.replace(/<!--.*?-->/g, ""), /有 1 个栏目最近一次读取失败/);
    assert.ok(!awaiting.includes("暂无符合条件的电商资讯"));
    retail = {unique:10,today:0,platforms:["京东"]};
    const legacy = (await (await fetch(web.origin+"/")).text()).replace(/<!--.*?-->/g, "");
    assert.match(legacy,/今天刊发 0 篇/);
    assert.ok(!legacy.includes("近 7 天刊发") && !legacy.includes("undefined 篇"));
    retail = {...retail,week:4,ok:true,checkedToday:false,flash:{count:2,today:0,ok:true,checkedToday:false}};
    const priorDay = (await (await fetch(web.origin+"/")).text()).replace(/<!--.*?-->/g,"");
    assert.match(priorDay,/今天的栏目尚待核对/);
    assert.match(priorDay,/今天的快讯尚待核对/);
    assert.match(priorDay,/近 7 天已收录 4 篇/);
    assert.ok(!priorDay.includes("今天刊发 0 篇"));
    retail = {...retail,week:4,ok:false,flash:undefined};
    const failed = (await (await fetch(web.origin+"/")).text()).replace(/<!--.*?-->/g, "");
    assert.match(failed,/本次读取未完成/);
    assert.ok(!failed.includes("今天刊发") && !failed.includes("近 7 天刊发"));
    retail = undefined;
    assert.ok(!(await (await fetch(web.origin+"/")).text()).includes('aria-label="亿邦未来零售平台原文"'));
  } finally { await web.stop(); }
});

test("a reader can search unselected Ebrun originals separately and keep the query across platform, date and flash filters", async t => {
  const dir = await mkdtemp(join(tmpdir(),"echo-retail-web-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const checkedAt = "2026-11-21T10:00:00+08:00", now = new Date(checkedAt);
  const old = {url:"https://www.ebrun.com/20261105/718343.shtml",title:"海澜之家一周动向：线上销售增长",excerpt:"门店净增216家。",publishedAt:"2026-11-05T10:00:00+08:00"};
  const items = Array.from({length:26},(_,i)=>({url:`https://news.example/retail/${i}`,title:`巨量引擎取消返点改激励 ${i}`,excerpt:"广告主可核对激励条件。",publishedAt:"2026-11-20T10:00:00+08:00"}));
  const related = {url:"https://news.example/retail/related",title:"京东发布批量改价工具",publishedAt:"2026-11-20T11:00:00+08:00"};
  const source = {source:"亿邦动力",status:"ok",tier:"T2",lastAttemptAt:checkedAt,lastSuccessAt:checkedAt};
  await writeFile(join(dir,"subscriptions.json"),JSON.stringify({checkedAt,channels:[
    {...source,name:"亿邦动力 · 未来零售 · 抖音",items:[old,...items]},
    {...source,name:"亿邦动力 · 未来零售 · 京东",items:[old]},
    {...source,name:"亿邦动力 · 电商快讯",items:[items[0]]},
    {...source,name:"亿邦动力 · 未来零售总栏",items:[related]},
    {name:"京东规则中心 · 最新公告",source:"京东",sourcePage:"https://learn-jdm.jd.com/knowledge/rule",tier:"T1",status:"ok",lastSuccessAt:checkedAt,
      items:[],jdAmendments:{checkedAt,items:[{title:"店铺资费规则修订公示",url:"https://learn-jdm.jd.com/knowledge/rule/detail?ruleId=902",effectiveDay:"2026-11-30"}]}},
    {name:"生活服务规则快照",source:"抖音生活服务",sourcePage:"https://www.lifexue.com/",tier:"T1",status:"ok",refreshMode:"reviewed",lastSuccessAt:checkedAt,
      items:[{title:"生活服务历史公告",url:"https://www.lifexue.com/old-rule",publicationDay:"2026-11-02"}]},
  ]}));
  const token = "local-retail-search-fixture";
  const videoGuide = applications.find(a => a.platform === "微信小店 · 视频号")!;
  const api = fakeApi((url,res,req)=>{
    if (url.pathname === "/api/site/commerce-ai") return {items:[
      {...videoGuide,slug:"exact-guide",platform:"抖音电商",title:"公告中的操作",sourceUrl:"https://www.lifexue.com/old-guide",guideUrl:"https://www.lifexue.com/old-rule"},
      {...videoGuide,slug:"other-guide",platform:"企业微信",title:"另一本操作指南",sourceUrl:"https://www.lifexue.com/other-guide",guideUrl:"https://www.lifexue.com/other-rule"},
      videoGuide,
    ]};
    if (!url.pathname.startsWith("/internal/local-front/")) return;
    if (req.headers["x-echo-local-front"]!==token) {res.statusCode=404;return {};}
    const q = url.searchParams;
    if (url.pathname.endsWith("/timeline")) return nativeTimeline(dir,{},now);
    if (url.pathname.endsWith("/platform-originals")) return platformOriginals(dir,Object.fromEntries(q),now);
    if (url.pathname.endsWith("/retail-desks")) return retailDesks(dir,q.get("platform")??"",q.get("page")??"1",now,q.get("range")??"all",q.get("section")??"retail",q.get("q")??"");
    if (url.pathname.endsWith("/pool")) return {items:[],filters:{category:null,tag:null,channel:"all",q:q.get("q"),tab:"time"},page:1,pageCount:1,total:0,todayCount:0,freshness:checkedAt};
    if (url.pathname.endsWith("/reports/daily/search")) return {query:q.get("q"),page:1,pageCount:1,total:0,items:[]};
    if (url.pathname.endsWith("/reports/daily/latest-page")) return {index:[],report:null,pendingSelections:null};
  });
  const web = await startWebServer(api,{AIHOT_ENVIRONMENT:"local-demo",WEB_HOST:"127.0.0.1",ECHO_LOCAL_FRONT_TOKEN:token});
  const browser = await chromium.launch({channel:"chromium"});
  try {
    for (const viewport of [{width:1366,height:900},{width:390,height:844}]) {
      const page = await browser.newPage({viewport});
      await visit(page,web.origin+"/daily");
      const originals = page.getByRole("region",{name:"其他平台原文"});
      await expect(originals).toContainText("不计入本期日报");
      await expect(originals.getByRole("link",{name:"国内平台官方公告",exact:true})).toHaveAttribute("href","/platform-originals");
      await originals.getByRole("link",{name:"近 7 天刊发的原文",exact:true}).click();
      await expect(page.getByRole("heading",{level:2,name:/全部原文 26 篇/})).toBeVisible();
      await expect(page.getByRole("link",{name:old.title+" ↗",exact:true})).toHaveCount(0);
      await visit(page,web.origin+"/daily");
      await originals.getByRole("link",{name:"按平台查看原文",exact:true}).click();
      await expect(page.getByRole("heading",{level:2,name:/全部原文 27 篇/})).toBeVisible();
      await visit(page,web.origin+"/");
      const coverage = page.getByRole("region",{name:"亿邦未来零售平台原文"});
      await expect(coverage).toContainText("今天刊发 0 篇");
      const weekly = coverage.getByRole("link",{name:"近 7 天刊发 26 篇"});
      await expect(weekly).toHaveAttribute("href","/retail-desks?range=week");
      await weekly.click();
      await expect(page.getByRole("heading",{level:2,name:/全部原文 26 篇/})).toBeVisible();
      await expect(page.getByRole("navigation",{name:"亿邦平台栏目"}).getByRole("link",{name:"京东 · 0",exact:true})).toBeVisible();
      await visit(page,web.origin+"/");
      await coverage.getByRole("link",{name:"京东 0 篇",exact:true}).click();
      await expect(page.getByRole("heading",{level:2,name:/京东 · 亿邦原文 0 篇/})).toBeVisible();
      await page.getByRole("navigation",{name:"亿邦来源"}).getByRole("link",{name:"其他栏目提及",exact:true}).click();
      await expect(page.getByRole("heading",{level:2,name:/京东 · 其他栏目提及 1 篇/})).toBeVisible();
      await expect(page.getByRole("link",{name:related.title+" ↗",exact:true})).toHaveAttribute("href",related.url);
      await visit(page,web.origin+"/all?q="+encodeURIComponent("海澜之家"));
      await expect(page.getByText("暂无符合条件的已发布资讯",{exact:true})).toBeVisible();
      await expect(page.getByRole("link",{name:old.title+" ↗",exact:true})).toHaveCount(0);
      await page.getByRole("link",{name:"去亿邦原文库搜“海澜之家” →"}).click();
      await expect(page.getByRole("heading",{level:2,name:/匹配 1 篇/})).toBeVisible();
      await expect(page.getByRole("link",{name:old.title+" ↗",exact:true})).toHaveAttribute("href",old.url);
      await page.getByRole("navigation",{name:"按亿邦原文发布日期筛选"}).getByRole("link",{name:/今天/}).click();
      await expect(page.getByText("今天该栏暂无匹配原文。",{exact:false})).toBeVisible();
      await expect(page.getByRole("link",{name:/查看近 7 天已收录的/})).toHaveCount(0);
      await page.getByRole("link",{name:"查看全部日期的 1 篇匹配原文"}).click();
      await expect(page.getByRole("searchbox",{name:"亿邦原文关键词"})).toHaveValue("海澜之家");
      await page.getByRole("searchbox",{name:"亿邦原文关键词"}).fill("巨量引擎 返点");
      await page.getByRole("button",{name:"搜索原文",exact:true}).click();
      await page.getByRole("navigation",{name:"亿邦平台栏目"}).getByRole("link",{name:/^抖音/}).click();
      const publisherDesk = page.getByRole("link",{name:"去亿邦看更多抖音报道 ↗"});
      await expect(publisherDesk).toHaveAttribute("href","https://www.ebrun.com/information/retail-douyin");
      await page.getByRole("navigation",{name:"按亿邦原文发布日期筛选"}).getByRole("link",{name:/近 7 天/}).click();
      await expect(page.getByRole("heading",{level:2,name:/匹配 26 篇/})).toBeVisible();
      await page.getByRole("navigation",{name:"原文分页"}).getByRole("link",{name:"下一页"}).click();
      await expect(page).toHaveURL(/page=2/);
      const paged = new URL(page.url()).searchParams;
      assert.equal(paged.get("q"),"巨量引擎 返点");
      assert.equal(paged.get("platform"),"抖音");
      assert.equal(paged.get("range"),"week");
      assert.equal(paged.get("page"),"2");
      await expect(page.getByRole("link",{name:/巨量引擎取消返点改激励 \d+ ↗/})).toHaveCount(1);
      await page.getByRole("navigation",{name:"亿邦来源"}).getByRole("link",{name:"电商快讯",exact:true}).click();
      await expect(page.getByRole("heading",{level:2,name:/匹配 1 篇/})).toBeVisible();
      await expect(publisherDesk).toHaveCount(0);
      await page.getByRole("navigation",{name:"按亿邦原文发布日期筛选"}).getByRole("link",{name:/今天/}).click();
      const shortcut=page.getByRole("link",{name:"查看近 7 天已收录的 1 篇匹配原文"});
      await shortcut.click();
      await expect(page).toHaveURL(/range=week/);
      const recent = new URL(page.url()).searchParams;
      assert.equal(recent.get("section"),"flash");
      assert.equal(recent.get("platform"),"抖音");
      assert.equal(recent.get("range"),"week");
      assert.equal(recent.get("q"),"巨量引擎 返点");
      assert.equal(recent.get("page"),null);
      await expect(page.getByRole("heading",{level:2,name:/匹配 1 篇/})).toBeVisible();
      await page.getByRole("searchbox",{name:"亿邦原文关键词"}).fill("没有这个标题");
      await page.getByRole("button",{name:"搜索原文",exact:true}).click();
      const empty = new URL(page.url()).searchParams;
      assert.equal(empty.get("section"),"flash");
      assert.equal(empty.get("platform"),"抖音");
      assert.equal(empty.get("range"),"week");
      assert.equal(empty.get("page"),null);
      await expect(page.getByText(/当前范围没有找到与“没有这个标题”匹配的已收录原文/)).toBeVisible();
      await page.getByRole("link",{name:"清除关键词",exact:true}).click();
      await expect(page.getByRole("searchbox",{name:"亿邦原文关键词"})).toHaveValue("");
      await expect(page.getByRole("link",{name:items[0]!.title+" ↗",exact:true})).toBeVisible();
      const practice = page.getByRole("link",{name:"抖音电商 AI 实践 · 1 份 →"});
      const practiceUrl = "/commerce-ai?" + new URLSearchParams({platform:"抖音电商"}) + "#cases";
      await expect(practice).toHaveAttribute("href",practiceUrl);
      await page.getByRole("link",{name:"抖音官方原文 →"}).click();
      await expect(page.getByRole("heading",{name:"国内平台官方原文"})).toBeVisible();
      await expect(practice).toHaveAttribute("href",practiceUrl);
      await expect(page.getByText(/自动订阅 0 个，逐次核对 1 个/)).toBeVisible();
      await page.getByRole("navigation",{name:"官方原文日期"}).getByRole("link",{name:"全部日期 · 1"}).click();
      await expect(page.getByRole("link",{name:"到抖音电商官网查看规则公示 ↗"})).toHaveAttribute("href","https://school.jinritemai.com/doudian/web/rules/11691");
      await expect(page.getByRole("link",{name:"生活服务历史公告 ↗"})).toHaveAttribute("href","https://www.lifexue.com/old-rule");
      await expect(page.getByRole("link",{name:/相关实操 · 公告中的操作/})).toHaveAttribute("href","/commerce-ai?app=exact-guide");
      await expect(page.getByRole("link",{name:/另一本操作指南/})).toHaveCount(0);
      await page.getByRole("navigation",{name:"官方原文平台"}).getByRole("link",{name:"京东",exact:true}).click();
      await expect(page.getByText("京东规则更新公示 · 1 条待核对",{exact:true})).toBeVisible();
      await expect(page.getByText("公示所列生效日 2026-11-30",{exact:true})).toBeVisible();
      await expect(page.getByRole("link",{name:"店铺资费规则修订公示 ↗"}))
        .toHaveAttribute("href","https://learn-jdm.jd.com/knowledge/rule/detail?ruleId=902");
      await expect(page.getByRole("link",{name:"阅读入选报道 →"})).toHaveCount(0);
      await page.getByRole("navigation",{name:"官方原文平台"}).getByRole("link",{name:"视频号",exact:true}).click();
      await page.getByRole("link",{name:"视频号 AI 实践 · 1 份 →",exact:true}).click();
      const guide = page.getByRole("region",{name:"应用目录"});
      await expect(guide.getByRole("article")).toHaveCount(1);
      await expect(guide.getByRole("link",{name:videoGuide.title,exact:true})).toBeVisible();
      await expect(guide.getByRole("link",{name:"另一本操作指南",exact:true})).toHaveCount(0);
      await page.close();
    }
  } finally {await browser.close();await web.stop();}
});

test("local reader sections and their drilldowns stay on the same subscription data after navigation", async () => {
  const token = "local-section-fixture";
  const calls: string[] = [];
  const api = fakeApi((url, res, req) => {
    if (!url.pathname.startsWith("/internal/local-front/")) return;
    if (req.headers["x-echo-local-front"] !== token) { res.statusCode = 404; return {}; }
    const route = url.pathname.slice("/internal/local-front/".length);
    calls.push(route);
    res.setHeader("Cache-Control", "private, no-store");
    if (route === "hot") return { computedAt: null, windowHours: 48, entries: [] };
    if (route === "topics") return { groups: [], topics: [] };
    if (route === "timeline") return { cards:[], nextCursor:null, dayCounts:{}, hot:null,
      filters:{ category:url.searchParams.get("category"), tag:null, channel:"all" } };
    if (route === "merchant-agenda") return {day:"2026-11-07", active:[], upcoming:[{
      platform:"商家中心", title:"新费率开始执行", action:"按适用类目核算成本", kind:"生效", zone:"Asia/Shanghai",
      from:"2026-12-01", to:"2026-12-01", sourceUrl:"https://shop.example/fees", checkedAt:"2026-11-07T01:00:00Z",
    }]};

    if (route === "reports/daily/latest-page") return { index: [], report: null, pendingSelections: {
      cutoffAt: "2026-11-08T00:00:00Z", items: [{ itemId: "lr-" + "a".repeat(64), title: "平台费用变更已公布",
        summary: "公布的费用将于下月生效。", sourceName: "商家中心", sourceUrl: "https://shop.example/fees" }],
    } };
    if (route === "reports/daily") return { kind: "daily", items: [] };
    if (route === "reports/daily/updates") return {today:"2026-11-07",unavailable:false,days:[]};
    return { route };
  });
  const web = await startWebServer(api, {
    AIHOT_ENVIRONMENT: "local-demo", WEB_HOST: "127.0.0.1", ECHO_LOCAL_FRONT_TOKEN: token,
  });
  try {
    for (const [page, expectedRead] of [["/hot", "hot"], ["/topics", "topics"], ["/daily", "reports/daily/latest-page"], ["/daily/archive", "reports/daily"]] as const) {
      for (const suffix of ["", ".data"]) {
        calls.length = 0;
        const result = await fetch(web.origin + page + suffix);
        assert.equal(result.status, 200, page);
        assert.match(result.headers.get("cache-control") ?? "", /private, no-store/);
        assert.match(result.headers.get("x-robots-tag") ?? "", /noindex/);
        assert.ok(!(await result.text()).includes(token) && calls.includes(expectedRead), page);
      }
    }
    const html = await (await fetch(web.origin + "/daily")).text();
    const page = html.match(/<section aria-label="本期已入选"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";
    assert.match(page, /本期已入选 · 待截稿/);
    assert.match(page, /平台费用变更已公布/);
    assert.match(html, /新费率开始执行/);
    assert.match(html, /其他平台原文/);
    assert.ok(!page.includes('href="/retail-desks"'), "unselected originals remain outside the selected stories");
    assert.ok(page.includes('href="/items/lr-' + "a".repeat(64) + '"') && page.includes('href="https://shop.example/fees"'));
    assert.doesNotMatch(page, /href="\/daily\/2026-11-08"/);
    const home = await (await fetch(web.origin)).text();
    const agenda = home.match(/<section aria-label="经营日程"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";
    assert.match(agenda, /新费率开始执行/);
    assert.match(agenda, /href="https:\/\/shop\.example\/fees"/);
    assert.match(home, /暂无符合条件的电商资讯/);
    calls.length = 0;
    const filtered = await (await fetch(web.origin + "/?category=ai-commerce")).text();
    assert.doesNotMatch(filtered, /aria-label="经营日程"/);
    assert.ok(!calls.includes("merchant-agenda"));
    const story = "stories/lh-" + "3".repeat(64);
    for (const route of [story, story + "/followups", "topics/jd", "reports/daily/2026-11-07",
      "reports/daily/navigation/2026-11-07", "reports/daily/months/2026-11", "reports/weekly/latest-page", "reports/monthly/latest-page"]) {
      const result = await fetch(web.origin + "/api/site/" + route);
      assert.deepEqual(await result.json(), { route });
    }
    assert.equal((await fetch(web.origin + "/internal/local-front/topics")).status, 404);
  } finally { await web.stop(); }
});

test("the local daily explains an empty issue without treating unfinished work as a quiet period", async () => {
  const cases = [
    ["waiting", "本机还没有可核对的订阅批次。"],
    ["source_incomplete", "最近一轮信源读取未完成，当前资讯覆盖不完整。"],
    ["scoring_incomplete", "最近一轮资讯筛选尚未完成。"],
    ["complete", "最近一次可核对的订阅批次已完成筛选，目前还没有可阅读的本机日报。"],
  ] as const;
  let state: string = cases[0][0];
  const api = fakeApi(url => {
    if (url.pathname === "/internal/local-front/reports/daily/latest-page") {
      return { index: [], report: null, localDailyState: state };
    }
  });
  const web = await startWebServer(api, { AIHOT_ENVIRONMENT: "local-demo", WEB_HOST: "127.0.0.1", ECHO_LOCAL_FRONT_TOKEN: "daily-state-fixture" });
  try {
    for (const [dailyState, message] of cases) {
      state = dailyState;
      const response = await fetch(web.origin + "/daily");
      assert.equal(response.status, 200, web.logs());
      const html = await response.text();
      assert.ok(html.includes(message), dailyState);
      assert.doesNotMatch(html, /已截稿的时段内还没有符合精选标准/);
    }
  } finally { await web.stop(); }
});

test("the local daily archive separates publication from observed updates and keeps a success visible after a failure", async () => {
  const complete: UpdateObservation = {observedAt:"2026-11-21T09:05:00+08:00",batchCheckedAt:"2026-11-21T09:00:00+08:00",
    scoredAt:"2026-11-21T09:04:00+08:00",state:"complete",scoringComplete:true,channels:55,readChannels:1,
    failedChannels:0,pendingScores:0,selected:0,interrupted:null};
  const failed: UpdateObservation = {...complete, observedAt:"2026-11-21T13:05:00+08:00", scoredAt:null,
    state:"source_interrupted",scoringComplete:false,failedChannels:2,pendingScores:4,selected:null};
  const recovered = {...complete,observedAt:"2026-11-20T15:00:00+08:00"};
  const earlierFailure = {...failed,observedAt:"2026-11-20T10:00:00+08:00"};
  const history: ReaderUpdateHistory = {today:"2026-11-21",unavailable:false,days:[
    {day:"2026-11-21",latest:failed,lastComplete:complete,lastIssue:failed},
    {day:"2026-11-20",latest:recovered,lastComplete:recovered,lastIssue:earlierFailure},
    {day:"2026-11-19",latest:null,lastComplete:null,lastIssue:null},
  ]};
  const token = "local-history-fixture";
  let historyAvailable = true;
  const api = fakeApi((url,res,req) => {
    if (!url.pathname.startsWith("/internal/local-front/")) return;
    if (req.headers["x-echo-local-front"] !== token) {res.statusCode=404;return {};}
    res.setHeader("Cache-Control","private, no-store");
    if (url.pathname.endsWith("/updates")) {
      if (!historyAvailable) {res.statusCode=503;return {code:"unavailable"};}
      return history;
    }
    if (url.pathname.endsWith("/reports/daily")) return {kind:"daily",items:[{key:"2026-11-19",issueNumber:1,title:"已存档的日报",count:1}]};
  });
  const web = await startWebServer(api, {AIHOT_ENVIRONMENT:"local-demo",WEB_HOST:"127.0.0.1",ECHO_LOCAL_FRONT_TOKEN:token});
  const browser = await chromium.launch({channel:"chromium"});
  try {
    for (const viewport of [{width:1366,height:900},{width:390,height:844}]) {
      const page = await browser.newPage({viewport});
      await visit(page,web.origin+"/daily/archive");
      const section = page.getByRole("region",{name:"每日更新记录"});
      await section.locator("summary").click();
      const today = section.getByRole("listitem").filter({hasText:"2026-11-21"});
      await expect(today).toContainText("13:05 · 有栏目中断");
      await expect(today).toContainText("当天最近一次成功完整评分：09:05");
      await expect(today).toContainText("实际检查 1/55 个栏目，沿用 54 个");
      await expect(today).toContainText("暂无已出刊日报");
      const recovery = section.getByRole("listitem").filter({hasText:"2026-11-20"});
      await expect(recovery).toContainText("15:00 · 已完成评分");
      await expect(recovery).toContainText("当天也曾异常：10:00");
      const unknown = section.getByRole("listitem").filter({hasText:"2026-11-19"});
      await expect(unknown).toContainText("无可核对记录");
      await expect(unknown.getByRole("link",{name:"已出刊 →"})).toHaveAttribute("href","/daily/2026-11-19");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),false);
      await page.close();
    }
    historyAvailable = false;
    const page = await browser.newPage();
    await visit(page,web.origin+"/daily/archive");
    await expect(page.getByRole("link",{name:/已存档的日报 1 条精选/})).toBeVisible();
    await expect(page.getByRole("status")).toContainText("更新记录暂时无法读取");
    await page.close();
  } finally {await browser.close();await web.stop();}
});

test("the local admin shows old effective-rule leads with original dates and keeps them separate from selection", async () => {
  const view: LocalReaderView = {
    checkedAt: "2026-11-21T10:00:00+08:00", scoredAt: null, modelId: null, scoreState: "pending", notice: null,
    channels: [], totals: { sources: 1, channels: 1, articles: 1, scored: 0, selected: 0 }, statusCounts: {},
    toolReviewCount: 0, rows: [], page: 1, pageSize: 25, filteredCount: 0,
    ruleReview: { day: "2026-11-21", candidates: [{
      title: "拼多多化妆品新规：儿童产品须标注‘应在成人监护下使用’", source: "亿邦动力",
      url: "https://www.ebrun.com/20261109/718632.shtml", publishedAt: "2026-11-09T16:16:45+08:00", publicationDay: null,
      quote: "该规范将于11月21日正式生效", inferredYear: true,
    }] },
  };
  const api = fakeApi((url, res, req) => {
    if (!url.pathname.startsWith("/api/admin/")) return;
    if (req.headers.cookie !== "local_admin=fixture") { res.statusCode = 401; return {}; }
    if (url.pathname === "/api/admin/me") return { name: "管理员", csrf: "fixture", dev: false };
    if (url.pathname === "/api/admin/nav-counts") return {};
    if (url.pathname === "/api/admin/local-reader") return view;
  });
  const web = await startWebServer(api, { AIHOT_ENVIRONMENT: "local-demo", WEB_HOST: "127.0.0.1", ECHO_LOCAL_FRONT_TOKEN: "rule-review-fixture" });
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
      const page = await browser.newPage({ viewport });
      await page.context().addCookies([{ name: "local_admin", value: "fixture", url: web.origin }]);
      await visit(page, web.origin + "/admin/local-reader");
      const section = page.locator("details").filter({ has: page.getByText("今天生效的国内规则线索 · 待核对（1）", { exact: true }) });
      await expect(section.getByRole("link", { name: view.ruleReview.candidates[0]!.title })).toHaveAttribute("href", view.ruleReview.candidates[0]!.url);
      await expect(section).toContainText("原文发布于 2026-11-09 16:16");
      await expect(section).toContainText("该规范将于11月21日正式生效");
      await expect(section).toContainText("原句未写年份");
      await expect(section).toContainText("不影响评分和首页");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.close();
    }
    view.ruleReview.candidates = [];
    const page = await browser.newPage();
    await page.context().addCookies([{ name: "local_admin", value: "fixture", url: web.origin }]);
    await visit(page, web.origin + "/admin/local-reader");
    await page.getByText("今天生效的国内规则线索 · 待核对（0）", { exact: true }).click();
    await expect(page.getByText(/这不表示今天没有规则生效/)).toBeVisible();
    await page.close();
  } finally { await browser.close(); await web.stop(); }
});

test("the runs page shows verified local checks separately from collection failures and the web worker", async () => {
  const startedAt = "2026-11-24T06:35:00Z";
  const finishedAt = "2026-11-24T06:35:04Z";
  const checks = {
    daily: { due: "2026-11-24", issued: [], waiting: [], quiet: [], refused: [] },
    weekly: { due: "2026-W47", issued: [], waiting: [], quiet: [], refused: [] },
    monthly: { due: "2026-10", issued: [], waiting: [], quiet: [], refused: [] },
  };
  const cycle: LocalPublicationCycle = {
    startedAt, finishedAt, collections: [], unresolvedSources: [], errors: [], planned: 0, remaining: 0, model: "idle", ...checks,
  };
  let cycleResponse: LocalPublicationCycleResponse | undefined = { cycle };
  let cycleStatus = 200;
  const api = fakeApi((url, res, req) => {
    if (!url.pathname.startsWith("/api/admin/")) return;
    if (req.headers.cookie !== "local_admin=fixture") { res.statusCode = 401; return {}; }
    if (url.pathname === "/api/admin/me") return { name: "管理员", csrf: "fixture", dev: false };
    if (url.pathname === "/api/admin/nav-counts") return {};
    if (url.pathname === "/api/admin/local-publication/cycle") {
      if (cycleStatus !== 200) {
        res.statusCode = cycleStatus;
        return { detail: "本机运行记录暂时无法读取" };
      }
      return cycleResponse;
    }
    if (url.pathname === "/api/admin/runs") return {
      checkedAt: finishedAt, processes: [], jobs: [], timeline: [], queues: [], failedJobs: [],
      grouping: { waiting: 0, needsAttention: 0, items: [] }, lagging: [], receipts: { counts: {}, issues: [] },
      deliveries: [], errors: [], retrying: { count: 0, next: null }, ingest: [],
    };
  });
  const web = await startWebServer(api);
  const renderedRuns = async () => {
    const response = await fetch(web.origin + "/admin/runs", { headers: { cookie: "local_admin=fixture" } });
    assert.equal(response.status, 200);
    return (await response.text()).replace(/<script\b[^>]*>[\s\S]*?<\/script>|<!--[\s\S]*?-->/g, "");
  };
  try {
    let html = await renderedRuns();
    assert.match(html, /本机正式版定时更新/);
    assert.match(html, /本轮没有到期信源/);
    assert.match(html, /没有待恢复信源/);
    assert.match(html, /2026-11-24 14:35/);
    assert.match(html, /本机定时任务独立运行/);

    cycleResponse = { cycle: {
      ...cycle, model: "reader_busy", remaining: 2, planned: 2,
      collections: [
        { sourceId: "failed-rules", status: "failed", found: 0, created: 0 },
        { sourceId: "unchanged-rules", status: "ok", found: 5, created: 0 },
        { sourceId: "paused-rules", status: "skipped", found: 0, created: 0 },
      ],
      errors: [{ phase: "collect", sourceId: "failed-rules" }],
      unresolvedSources: [{ sourceId: "failed-rules", failCount: 2, lastAttemptAt: startedAt, lastOkAt: null, nextFetchAt: null }],
      daily: { ...checks.daily, waiting: ["2026-11-24"], refused: [{ key: "2026-11-23", reason: "缺少原文依据" }] },
      weekly: { ...checks.weekly, quiet: ["2026-W47"] },
      monthly: { ...checks.monthly, issued: ["2026-10"] },
    } };
    html = await renderedRuns();
    assert.match(html, /href="\/admin\/sources\/failed-rules"/);
    assert.match(html, /读取失败/);
    assert.match(html, /读到 5 条 · 新增 0 条/);
    assert.match(html, />跳过</);
    assert.match(html, /连续失败 2 次/);
    assert.match(html, /个人版正在使用模型/);
    assert.doesNotMatch(html, /本轮没有到期信源/);
    assert.match(html, /等待 2026-11-24/);
    assert.match(html, /缺少原文依据/);
    assert.match(html, /无入选 2026-W47/);
    assert.match(html, /已出刊 2026-10/);
    assert.match(html, /href="\/admin\/editions"[^>]*>查看刊期</);

    cycleResponse = { cycle: {
      ...cycle, remaining: null, unresolvedSources: null, errors: [{ phase: "startup" }],
      daily: null, weekly: null, monthly: null,
    } };
    html = await renderedRuns();
    assert.match(html, /本轮没有完成信源采集/);
    assert.match(html, /本轮未能核对待恢复信源/);
    assert.match(html, /待处理数量未确认/);
    assert.match(html, /本轮没有刊期检查结果/);
    assert.doesNotMatch(html, /本轮没有到期信源|没有待恢复信源/);

    cycleResponse = { cycle: null };
    assert.match(await renderedRuns(), /还没有本机定时运行记录/);
    cycleResponse = undefined;
    html = await renderedRuns();
    assert.doesNotMatch(html, /本机正式版定时更新/);
    assert.match(html, />运行<\/h1>/);

    cycleStatus = 503;
    const broken = await fetch(web.origin + "/admin/runs", { headers: { cookie: "local_admin=fixture" } });
    assert.equal(broken.status, 503);
    assert.doesNotMatch(await broken.text(), /本轮没有到期信源/);
  } finally { await web.stop(); }
});

test("the local admin can preflight a chosen date and restore a held issue with a recorded reason", async () => {
  const date = "2026-11-24";
  const checkedAt = "2026-11-24T07:35:04.000Z";
  const holdVersion = "12ab".repeat(8);
  let available = true;
  let allowRepair = false;
  let held: LocalPublicationEditions["held"] = [{ kind: "daily", key: date, revision: 3, holdVersion, checkedAt,
    failedReasons: ["seller-rules: factual_correction_requires_regeneration"] }];
  const writes: { body: unknown; csrf: string | undefined }[] = [];
  const api = fakeApi(async (url, res, req) => {
    if (!url.pathname.startsWith("/api/admin/")) return;
    if (req.headers.cookie !== "local_admin=fixture") { res.statusCode = 401; return {}; }
    if (url.pathname === "/api/admin/me") return { name: "管理员", csrf: "fixture", dev: false };
    if (url.pathname === "/api/admin/nav-counts") return {};
    if (!available) return;
    if (url.pathname === "/api/admin/local-publication/availability") return { available: true };
    if (url.pathname === "/api/admin/local-publication/editions") {
      const key = url.searchParams.get("day") ?? "2026-11-25";
      const preflight: LocalPublicationEditions["preflight"] = { key, checkedAt, cutoffAt: `${key}T00:00:00.000Z`, entries: 0, judged: 0, quality: null };
      if (key === date) Object.assign(preflight, { entries: 1, judged: 2, quality: { status: "failed", failedReasons: ["seller-rules: date_without_original_evidence"] } });
      return { held, preflight } satisfies LocalPublicationEditions;
    }
    if (url.pathname === "/api/admin/local-publication/editions/repair" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      writes.push({ body: JSON.parse(Buffer.concat(chunks).toString()), csrf: req.headers["x-csrf-token"] as string | undefined });
      if (!allowRepair) { res.statusCode = 409; return { detail: "恢复未通过原文与日期核对，请先更正相关稿件。" }; }
      held = [];
      return { kind: "daily", key: date, entries: 1 };
    }
  });
  const web = await startWebServer(api);
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.context().addCookies([{ name: "local_admin", value: "fixture", url: web.origin }]);
    await visit(page, web.origin + "/admin/editions");
    await expect(page.getByRole("link", { name: "出刊管理", exact: true })).toBeVisible();
    await expect(page.getByText("暂无材料可核验")).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

    await page.getByLabel("日报刊期").fill(date);
    await page.getByRole("button", { name: "检查刊期" }).click();
    await expect(page).toHaveURL(new RegExp(`\\?day=${date}$`));
    await expect(page.getByText("核验未通过", { exact: true })).toBeVisible();
    await expect(page.getByText("原文未能支持所写日期")).toBeVisible();

    const list = page.locator("section").filter({ has: page.getByRole("heading", { name: "待恢复的刊物" }) });
    await expect(list.getByRole("link", { name: "查看引用稿件" })).toHaveAttribute("href", "/admin/content/seller-rules");
    await list.getByRole("button", { name: "复核并恢复" }).click();
    const dialog = page.getByRole("dialog");
    const submit = dialog.getByRole("button", { name: "确认恢复" });
    const reason = dialog.getByRole("textbox");
    await expect(submit).toBeDisabled();
    const explanation = "逐条对照官方原文，确认适用日期";
    await reason.fill(explanation);
    await submit.click();
    await expect(page.getByText("恢复未通过原文与日期核对，请先更正相关稿件。")).toBeVisible();
    await expect(reason).toHaveValue(explanation);
    await expect(list.getByRole("heading", { name: `日报 ${date}` })).toBeVisible();

    allowRepair = true;
    await submit.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("当前没有因勘误暂停展示的刊物。")).toBeVisible();
    await expect(page.getByRole("link", { name: "查看刊物" })).toHaveAttribute("href", `/daily/${date}`);
    assert.deepEqual(writes, Array.from({ length: 2 }, () => ({
      body: { kind: "daily", key: date, revision: 3, holdVersion, reason: explanation }, csrf: "fixture",
    })));

    await page.setViewportSize({ width: 1366, height: 900 });
    await expect(page.getByRole("link", { name: "出刊管理", exact: true })).toBeVisible();
    available = false;
    const unavailable = await page.goto(web.origin + "/admin/editions");
    assert.equal(unavailable?.status(), 404);
    await expect(page.getByRole("link", { name: "出刊管理", exact: true })).toHaveCount(0);
    await page.close();
  } finally { await browser.close(); await web.stop(); }
});
