import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { load } from "cheerio";
import type { ReportCitation } from "@aihot/contracts/site";
import type { MerchantDate } from "@aihot/contracts/merchant-agenda";
import { addDays, beijingDate } from "@aihot/contracts/time";
import { applications } from "../../../modules/commerce-desk/applications.ts";
import { fakeApi, feedItem, itemDetail, startWebServer, visit } from "./web-server.ts";

test("the homepage highlights a domestic case and opens the recent practice guide on phones", async () => {
  const day = beijingDate(Date.now());
  const fresh = { ...applications.find(item => item.slug === "china-ai-support-handoff-check")!, publishedOn: day };
  const sameDayInternational = { ...applications.find(item => item.slug === "adobe-vip-marketplace-churn-followup")!, publishedOn: day };
  const yesterday = { ...applications.find(item => item.slug === "paypal-agentic-virtual-card-refunds")!, publishedOn: addDays(day, -1) };
  const older = (["商家案例", "平台已上线", "开源试做"] as const).map(kind => ({
    ...applications.find(item => item.evidenceKind === kind)!, publishedOn: addDays(day, -2),
  }));
  const api = fakeApi(url => url.pathname === "/api/site/commerce-ai" ? { items: [sameDayInternational, fresh, yesterday, ...older] }
    : url.pathname === "/api/site/timeline" ? { cards: [], filters: { channel: "all", category: null, tag: null }, nextCursor: null, hot: null, dayCounts: {} } : undefined);
  const web = await startWebServer(api);
  try {
    const browser = await chromium.launch({channel:"chromium"});
    try {
      const page = await browser.newPage({viewport:{width:390,height:844}});
      await visit(page, web.origin + "/");
      const cards = page.getByRole("complementary", { name: "电商 AI 应用档案" });
      await expect(cards.getByRole("heading", {level:3})).toHaveText([fresh.title]);
      await page.setViewportSize({width:1440,height:900});
      await expect(cards.getByRole("heading", {level:3})).toHaveCount(3);
      await expect(cards.getByRole("heading", {level:3}).first()).toHaveText(fresh.title);
      await page.setViewportSize({width:390,height:844});
      await cards.getByRole("link", {name:"近两日 3 项应用"}).click();
      await expect(page).toHaveURL(web.origin + "/commerce-ai#recent-ai-applications");
      const recent = page.getByRole("region", {name:"近两日 AI 应用"});
      await expect(recent.getByRole("heading", {level:3})).toHaveText([sameDayInternational.title, fresh.title, yesterday.title]);
      await expect(recent.getByRole("link", {name:yesterday.sourceName})).toHaveAttribute("href", yesterday.sourceUrl);
      await expect(page.getByRole("region", {name:"电商 AI 精选动态"})).toContainText("近期暂无通过评分");
      await recent.getByRole("link", {name:fresh.title}).click();
      await expect(page.getByRole("region", { name: fresh.title })).toContainText(fresh.evaluation);
      await expect(recent).toHaveCount(0);
    } finally { await browser.close(); }
  } finally { await web.stop(); }
});

test("the application guide only previews recently published selected news and keeps an archive link", async () => {
  const now = Date.now();
  const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
  const exact = feedItem({ id: "fresh-report", title: "已发布的 AI 运营更新", publishedAt: ago(47), timelineAt: ago(47) });
  const day = addDays(beijingDate(now), -1);
  const dayOnly = feedItem({ id: "dated-report", title: "仅公布日期的 AI 更新", publishedAt: null, timelineAt: day,
    readerDay: day, readerDate: day + "（原文日期）" });
  const older = feedItem({ id: "old-report", title: "刚重读的旧更新", publishedAt: ago(49), timelineAt: ago(1) });
  const undated = feedItem({ id: "undated-report", title: "无原刊日期的更新", publishedAt: null, timelineAt: ago(1) });
  const monthOnly = feedItem({ id: "month-report", title: "仅知原刊月份的更新", publishedAt: ago(1), timelineAt: ago(1), readerDay: day.slice(0, 7) });
  const future = feedItem({ id: "future-report", title: "尚未公布的更新", publishedAt: ago(-1), timelineAt: ago(1) });
  const unselected = feedItem({ id: "unselected-report", title: "未入选的更新", publishedAt: ago(2), timelineAt: ago(2), selected: false });
  const olderWithKnownUpdate = feedItem({ id: "older-updated", title: "刚标记更新的旧原文", publishedAt: ago(72), timelineAt: ago(1),
    readerDay: beijingDate(now), readerDate: `更新于 ${beijingDate(now)}` });
  const effectiveLabel = `规则生效于 ${beijingDate(now)}`;
  const milestone = feedItem({ id: "effective-today", title: "今天生效的 AI 运营规则", publishedAt: ago(96), timelineAt: ago(1),
    readerDay: beijingDate(now), readerDate: effectiveLabel });
  const items = [older, undated, monthOnly, future, unselected, olderWithKnownUpdate, exact, dayOnly, milestone];
  const api = fakeApi(url => {
    if (url.pathname === "/api/site/commerce-ai") return { items: applications };
    if (url.pathname === "/api/site/timeline" && url.searchParams.get("category") === "ai-commerce") {
      return {cards: items.slice(0, Number(url.searchParams.get("limit"))).map(item => ({ key: item.id, anchorAt: item.timelineAt, group: null, item }))};
    }
  });
  const web = await startWebServer(api);
  try {
    const response = await fetch(web.origin + "/commerce-ai");
    assert.equal(response.status, 200, web.logs());
    const $ = load(await response.text());
    const section = $('section[aria-label="电商 AI 精选动态"]');
    assert.equal(section.length, 1);
    assert.deepEqual(section.find('a[href^="/items/"]').map((_, row) => $(row).attr("href")).get(), ["/items/fresh-report", "/items/dated-report", "/items/effective-today"]);
    assert.deepEqual(section.find("time").map((_, row) => $(row).text()).get(), [beijingDate(exact.publishedAt!), day, effectiveLabel]);
    assert.equal(section.find('a[href="/all?category=ai-commerce"]').length, 1);
  } finally { await web.stop(); }
});

test("readers can filter and share a two-case comparison with the original dates and sources", async () => {
  const api = fakeApi(url => {
    if (url.pathname === "/api/site/commerce-ai") return { items: applications };
    if (url.pathname === "/api/site/timeline" && url.searchParams.get("category") === "ai-commerce") return { cards: [] };
  });
  const web = await startWebServer(api);
  try {
    const browser = await chromium.launch({ channel: "chromium" });
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await visit(page, web.origin + "/commerce-ai");
      const directory = page.getByRole("region", { name: "应用目录" });
      await expect(directory.getByRole("article")).toHaveCount(applications.length);
      await expect(page.getByText(/近期暂无通过评分的电商 AI 动态/)).toBeVisible();
      await page.getByRole("navigation", { name: "市场" }).getByRole("link", { name: "国内电商" }).click();
      const domestic = applications.filter(a => a.market === "国内电商");
      await expect(directory.getByRole("article")).toHaveCount(domestic.length);
      const choices = domestic.slice(0, 2);
      for (const item of choices) await directory.getByRole("link", { name: "加入对照：" + item.title }).click();
      await page.reload();
      const table = page.getByRole("table", { name: "两项电商 AI 应用的使用条件与资料来源" });
      for (const [index, item] of choices.entries()) {
        await expect(table.getByRole("columnheader", { name: item.title })).toBeVisible();
        const limitation = table.getByRole("row", { name: /^适用条件与限制/ }).getByRole("cell").nth(index);
        await expect(limitation).toHaveText(item.limitation);
        const source = table.getByRole("row", { name: /^官方原文/ }).getByRole("cell").nth(index);
        await expect(source.getByText(item.publishedOn, { exact: true })).toBeVisible();
        await expect(source.getByRole("link", { name: item.sourceName })).toHaveAttribute("href", item.sourceUrl);
      }
      const first = choices[0]!;
      await directory.getByRole("link", { name: "移出对照：" + first.title }).click();
      await expect(table).toHaveCount(0);
      await directory.getByRole("link", { name: first.title, exact: true }).click();
      const detail = page.getByRole("region", { name: first.title });
      await expect(detail.getByText(first.merchantAction, { exact: true })).toBeVisible();
      await expect(detail.getByRole("link", { name: first.sourceName })).toHaveAttribute("href", first.sourceUrl);
    } finally { await browser.close(); }
  } finally { await web.stop(); }
});

test("a comparison shows what each site trial found and opens the corresponding evidence", async () => {
  const api = fakeApi(url => url.pathname === "/api/site/commerce-ai" ? {items:applications} : url.pathname === "/api/site/timeline" ? {cards:[]} : undefined);
  const tested = ["wands-category-drafts", "wayfair-product-search"].map(slug => applications.find(item => item.slug === slug)!);
  const other = applications.find(item => item.slug === "china-ai-support-handoff-check")!;
  const web = await startWebServer(api);
  try {
    const browser = await chromium.launch({channel:"chromium"});
    try {
      const page = await browser.newPage({viewport:{width:390,height:844}});
      const compare = tested.map(item => item.slug).join(",");
      await visit(page, `${web.origin}/commerce-ai?tested=1&compare=${compare}#compare`);
      const comparison = page.getByRole("region", { name: "应用对照" });
      const evidence = comparison.getByRole("region", { name: "本站实测", exact: true });
      for (const item of tested) {
        const proof = evidence.getByRole("article", { name: item.title });
        const trial = item.editorialTrial!;
        await expect(proof.getByText(beijingDate(trial.reportedAt), { exact:true })).toBeVisible();
        await expect(proof.getByText(trial.sample, {exact:true})).toBeVisible();
        await expect(proof.getByText(trial.result, {exact:true})).toBeVisible();
        await expect(proof.getByText(trial.limitation, {exact:true})).toBeVisible();
      }
      await evidence.getByRole("link", {name:`查看「${tested[0]!.title}」的实测详情`}).click();
      await expect(page).toHaveURL(new RegExp(`app=${tested[0]!.slug}#field-test$`));
      await expect(page.getByRole("region", {name:tested[0]!.title}).getByRole("region", {name:"本站实测",exact:true})).toBeVisible();
      await expect(comparison).toBeVisible();

      await visit(page, `${web.origin}/commerce-ai?compare=${tested[0]!.slug},${other.slug}#compare`);
      const missing = evidence.getByRole("article", { name: other.title });
      await expect(missing.getByText("暂无本站实测", {exact:true})).toBeVisible();
      await expect(missing.getByRole("link")).toHaveCount(0);
    } finally { await browser.close(); }
  } finally { await web.stop(); }
});

test("a merchant can search for a practical use and check how to measure it", async () => {
  const api = fakeApi(url => url.pathname === "/api/site/commerce-ai" ? {items:applications} : url.pathname === "/api/site/timeline" ? {cards:[]} : undefined);
  const web = await startWebServer(api);
  try {
    const browser = await chromium.launch({channel:"chromium"});
    try {
      const page = await browser.newPage();
      await visit(page,web.origin+"/commerce-ai");
      await page.getByRole("combobox",{name:"平台或工具"}).selectOption("京东");
      await page.getByRole("searchbox",{name:"案例关键词"}).fill("京东数字人");
      await page.getByRole("button",{name:"搜索",exact:true}).click();
      const directory = page.getByRole("region",{name:"应用目录"});
      const item=applications.find(a => a.slug === "jd-digital-presenter")!;
      await directory.getByRole("link",{name:item.title,exact:true}).click();
      const active=page.getByRole("region",{name:item.title});
      await expect(active.getByText(item.evaluation,{exact:true})).toBeVisible();
      await expect(active.getByText(item.limitation,{exact:true})).toBeVisible();
      await active.getByRole("link",{name:/电商 AI 应用手册/}).click();
      await expect(page.getByRole("combobox",{name:"平台或工具"})).toHaveValue("京东");
      await expect(page.getByRole("searchbox",{name:"案例关键词"})).toHaveValue("京东数字人");
      await page.getByRole("searchbox",{name:"案例关键词"}).fill("OpenAPI");
      await directory.getByRole("button",{name:"搜索",exact:true}).click();
      await expect(directory.getByRole("article")).toHaveCount(0);
      await page.getByRole("combobox",{name:"平台或工具"}).selectOption("SHOPLINE");
      await directory.getByRole("button",{name:"搜索",exact:true}).click();
      await expect(directory.getByRole("heading",{name:/让 AI 查商品库存/})).toBeVisible();
    } finally { await browser.close(); }
  } finally { await web.stop(); }
});

test("an official article links to its verified practical guide without presenting a rule as a new feature", async () => {
  const application = applications.find(a => a.slug === "kuaishou-creative")!;
  let libraryAvailable = true;
  const api = fakeApi((url, res) => {
    if (url.pathname === "/api/site/commerce-ai") {
      if (!libraryAvailable) { res.statusCode = 503; return {code: "unavailable"}; }
      return {items: applications};
    }
    if (url.pathname === "/api/site/timeline") return {cards: []};
    if (url.pathname.startsWith("/api/site/items/")) {
      const id = url.pathname.split("/")[4]!;
      const original = id === "official-guide" ? application.guideUrl! : id === "official-feature" ? application.sourceUrl : "https://example.org/unrelated-kuaishou-news";
      return itemDetail({id, title: "快手内容公告", links: {original}, readingMode: "summary-only", body: null});
    }
  });
  const web = await startWebServer(api);
  try {
    const browser = await chromium.launch({channel: "chromium"});
    try {
      for (const viewport of [{width: 1366, height: 900}, {width: 390, height: 844}]) {
        const page = await browser.newPage({viewport});
        for (const id of ["official-guide", "official-feature", "official-feature/original"]) {
          await visit(page, web.origin + "/items/" + id);
          const related = page.getByRole("region", {name: "相关电商 AI 实践"});
          await expect(related.getByRole("link")).toHaveCount(1);
          await related.getByRole("link", {name: application.title}).click();
          const detail = page.getByRole("region", {name: application.title});
          await expect(detail.getByText(application.merchantAction, {exact: true})).toBeVisible();
          await expect(detail.getByText(application.limitation, {exact: true})).toBeVisible();
          await expect(detail.locator("time")).toHaveText("2026-08-19");
          await expect(detail.getByRole("link", {name: "操作说明 ↗"})).toHaveAttribute("href", application.guideUrl!);
          await expect(detail.getByRole("region", {name: "本站实测"})).toHaveCount(0);
        }
        await visit(page, web.origin + "/items/unrelated");
        await expect(page.getByRole("heading", {name: "快手内容公告", exact: true})).toBeVisible();
        await expect(page.getByRole("region", {name: "相关电商 AI 实践"})).toHaveCount(0);
        await page.close();
      }
      libraryAvailable = false;
      const page = await browser.newPage();
      await visit(page, web.origin + "/items/official-guide");
      await expect(page.getByRole("heading", {name: "快手内容公告", exact: true})).toBeVisible();
      await expect(page.getByRole("region", {name: "相关电商 AI 实践"})).toHaveCount(0);
    } finally { await browser.close(); }
  } finally { await web.stop(); }
});

test("platform topics and the guide match named platforms without crossing into adjacent businesses", async () => {
  const amazon = applications.filter(a => a.platform === "亚马逊");
  const temu = applications.find(a => a.platform === "easySales · Temu")!;
  const weixin = applications.find(a => a.platform === "微信小店 · 视频号")!;
  const genericWeChat = applications.find(a => a.slug === "langbot-wechat-service")!;
  const cloud = { ...amazon[0]!, slug: "aws-fixture", platform: "Amazon Web Services", title: "通用云服务操作" };
  const topics: Record<string, string> = { amazon: "Amazon", temu: "Temu", pinduoduo: "拼多多", "weixin-store": "微信小店" };
  const api = fakeApi(url => {
    if (url.pathname === "/api/site/commerce-ai") return { items: [...amazon, temu, weixin, genericWeChat, cloud] };
    if (url.pathname === "/api/site/timeline") return { cards: [] };
    const slug = url.pathname.split("/").at(-1)!;
    if (url.pathname.startsWith("/api/site/topics/") && topics[slug]) return {
      topic: { slug, name: topics[slug], group: "company", groupName: "平台与企业", definition: "平台经营档案",
        total: 0, recent: 0, poolTotal: 0, indexable: false, latest: null, brand: null },
      modules: {}, items: [], page: 1, pageCount: 1, pageSize: 20,
    };
  });
  const web = await startWebServer(api);
  try {
    const browser = await chromium.launch({ channel: "chromium" });
    try {
      const page = await browser.newPage({viewport:{width:390,height:844}});
      const related = page.getByRole("region", {name:"相关电商 AI 实践"});
      await visit(page, web.origin + "/topics/amazon");
      for (const item of amazon.slice(0, 4)) await expect(related.getByRole("link", {name:item.title, exact:true})).toBeVisible();
      await expect(related.getByRole("link", {name:cloud.title})).toHaveCount(0);
      await related.getByRole("link", {name:/查看全部/}).click();
      const directory = page.getByRole("region", {name:"应用目录"});
      await expect(directory.getByRole("article")).toHaveCount(amazon.length);
      await expect(page.getByRole("combobox", {name:"平台或工具"})).toHaveValue("Amazon");
      await expect(directory.getByRole("link", {name:cloud.title})).toHaveCount(0);
      await visit(page, web.origin + "/topics/temu");
      await expect(related.getByRole("link")).toHaveCount(1);
      await related.getByRole("link", {name:temu.title}).click();
      await expect(page.getByRole("region", {name:temu.title})).toContainText(temu.merchantAction);
      await visit(page, web.origin + "/topics/pinduoduo");
      await expect(related).toHaveCount(0);
      await visit(page, web.origin + "/topics/weixin-store");
      await expect(related.getByRole("link")).toHaveCount(1);
      await expect(related.getByRole("link", {name:weixin.title})).toBeVisible();
    } finally { await browser.close(); }
  } finally { await web.stop(); }
});

test("platform topics open an operating calendar filtered to relevant verified milestones", async () => {
  const date = (platform: string, title: string, kind: MerchantDate["kind"], from: string): MerchantDate => ({
    platform, title, kind, from, to: from, zone: "Asia/Shanghai", action: "商家可核对此公告的适用范围。",
    checkedAt: "2026-11-24T02:00:00Z", sourceUrl: "https://example.org/notices/" + encodeURIComponent(title),
  });
  const tmall = date("天猫", "天猫商家续签", "申报截止", "2026-11-24");
  const taobao = date("淘宝", "淘宝商品管理规则更新", "生效", "2026-11-26");
  const consultation = date("抖音", "抖音商家意见征集", "意见征集", "2026-11-24");
  const expected = date("微信小店", "微信小店预计调整大闸蟹售后", "预计生效", "2026-11-27");
  const genericWeChat = date("微信", "微信通用更新", "生效", "2026-11-25");
  const jd = date("京东", "京东店铺默认赋星调整", "生效", "2026-11-25");
  const jdGlobal = date("京东全球购", "京东全球购费用公示截止", "公示截止", "2026-11-30");
  const topics: Record<string, string> = { "taobao-tmall": "淘宝天猫", douyin: "抖音电商", jd: "京东", "weixin-store": "微信小店", "ai-commerce": "AI电商应用" };
  const api = fakeApi(url => {
    if (url.pathname === "/api/site/commerce-ai") return {items:[]};
    if (url.pathname === "/api/site/merchant-agenda") return {day:"2026-11-24", active:[tmall, consultation], upcoming:[taobao, expected, genericWeChat, jd, jdGlobal]};
    const slug = url.pathname.split("/").at(-1)!;
    if (url.pathname.startsWith("/api/site/topics/") && topics[slug]) return {
      topic: {slug, name:topics[slug], group:slug === "ai-commerce" ? "field" : "company", groupName:"主题",
        definition:"经营档案", total:0, recent:0, poolTotal:0, indexable:false, latest:null, brand:null},
      modules:{}, items:[], page:Number(url.searchParams.get("page") ?? 1), pageCount:2, pageSize:20,
    };
  });
  const web = await startWebServer(api);
  try {
    const browser = await chromium.launch({channel:"chromium"});
    try {
      const page = await browser.newPage({viewport:{width:390,height:844}});
      const preview = page.getByRole("region", {name:"经营日程", exact:true});
      await visit(page, web.origin + "/topics/taobao-tmall");
      await expect(preview.getByRole("heading", {name:tmall.title})).toBeVisible();
      await expect(preview.getByRole("heading", {name:taobao.title})).toBeVisible();
      await preview.getByRole("link", {name:"全部日期 →"}).click();
      const active = page.getByRole("region", {name:"当前日程"});
      const upcoming = page.getByRole("region", {name:"未来 30 天"});
      await expect(active).toContainText(tmall.title);
      await expect(upcoming).toContainText(taobao.title);
      await expect(upcoming).not.toContainText(jd.title);
      await expect(page.getByRole("navigation", {name:"按平台查看经营日期"}).getByRole("link", {name:"淘宝天猫"})).toHaveAttribute("aria-current","page");
      await visit(page, web.origin + "/topics/douyin");
      await expect(preview.getByRole("listitem")).toContainText("意见征集");
      await expect(preview.getByRole("link", {name:"查看原文 ↗"})).toHaveAttribute("href", consultation.sourceUrl);
      await visit(page, web.origin + "/topics/weixin-store");
      await expect(preview.getByRole("listitem")).toContainText("预计生效");
      await expect(preview).toContainText(expected.title);
      await expect(preview).not.toContainText(genericWeChat.title);
      await visit(page, web.origin + "/topics/jd");
      await expect(preview).toContainText(jd.title);
      await expect(preview).not.toContainText(jdGlobal.title);
      await preview.getByRole("link", {name:"全部日期 →"}).click();
      await expect(upcoming).toContainText(jd.title);
      await expect(upcoming).not.toContainText(jdGlobal.title);
      for (const path of ["/topics/jd/page/2", "/topics/ai-commerce"]) {
        await visit(page, web.origin + path);
        await expect(preview).toHaveCount(0);
      }
    } finally { await browser.close(); }
  } finally { await web.stop(); }
});

test("the category trial keeps actual mistakes, partial labels and the reproducible script visible on both screen sizes", async () => {
  const application = applications.find(a => a.slug === "wands-category-drafts")!;
  const api = fakeApi(url => url.pathname === "/api/site/commerce-ai" ? { items: applications }
    : url.pathname === "/api/site/timeline" ? { cards: [] } : undefined);
  const web = await startWebServer(api);
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
      const page = await browser.newPage({ viewport });
      await visit(page, web.origin + "/commerce-ai?tested=1");
      const directory = page.getByRole("region", { name: "应用目录" });
      await expect(directory.getByRole("article")).toHaveCount(applications.filter(a => a.editorialTrial).length);
      await directory.getByRole("link", { name: application.title, exact: true }).click();
      const detail = page.getByRole("region", { name: application.title });
      const trial = detail.getByRole("region", { name: "本站实测" });
      await expect(trial).toContainText("136 条错分或不完整（5.20%）");
      await expect(trial).toContainText("19 条分错类（0.73%）");
      await expect(trial).toContainText("117 条漏掉并列归属（4.47%）");
      await expect(trial).toContainText("略低于预设 95% 目标");
      await expect(trial).toContainText("未证明可以自动填类目");
      await expect(detail.locator("time").first()).toHaveText(application.publishedOn);
      await expect(trial.locator("time")).toHaveText("2026-11-22");
      const script = trial.getByRole("link", { name: "下载复现实验脚本" });
      await expect(script).toHaveAttribute("download", "product-category.py");
      const [download] = await Promise.all([page.waitForEvent("download"), script.click()]);
      expect(download.suggestedFilename()).toBe("product-category.py");
      const response = await page.request.get(new URL((await script.getAttribute("href"))!, web.origin).href);
      expect(response.status()).toBe(200);
      expect(await response.text()).toBe(await readFile(new URL("../../../modules/commerce-desk/trials/product-category.py", import.meta.url), "utf8"));
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      await page.close();
    }
  } finally { await browser.close(); await web.stop(); }
});

test("the receipt trial displays its validation result and downloads the complete local script", async () => {
  const application = applications.find(item => item.slug === "cord-receipt-total-review")!;
  const web = await startWebServer(fakeApi(url => url.pathname === "/api/site/commerce-ai" ? { items: applications }
    : url.pathname === "/api/site/timeline" ? { cards: [] } : undefined));
  try {
    const browser = await chromium.launch({ channel: "chromium" });
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await visit(page, web.origin + "/commerce-ai?tested=1#cases");
      await page.getByRole("region", { name: "应用目录" }).getByRole("link", { name: application.title, exact: true }).click();
      const detail = page.getByRole("region", { name: application.title });
      const trial = detail.getByRole("region", { name: "本站实测", exact: true });
      await expect(detail.getByText(application.publishedOn, { exact: true })).toBeVisible();
      await expect(trial.getByText(beijingDate(application.editorialTrial!.reportedAt))).toBeVisible();
      await expect(trial.getByText(/录对 59 张、录错 4 张、32 张转人工/)).toBeVisible();
      await expect(trial.getByText(/金额草稿应逐笔复核/)).toBeVisible();
      await expect(trial.getByRole("link", { name: /查看样本出处/ })).toHaveAttribute("href", application.editorialTrial!.dataUrl);
      const script = trial.getByRole("link", { name: "下载复现实验脚本" });
      const [download] = await Promise.all([page.waitForEvent("download"), script.click()]);
      expect(download.suggestedFilename()).toBe("receipt-total-vision.py");
      expect(await readFile((await download.path())!, "utf8")).toBe(await readFile(new URL("../../../modules/commerce-desk/trials/receipt-total-vision.py", import.meta.url), "utf8"));
    } finally { await browser.close(); }
  } finally { await web.stop(); }
});

for (const local of [false, true]) test(`${local ? "local" : "ordinary"} daily archive finds the printed report and finished trials`, async () => {
  const repeat = applications.find(item => item.slug === "uci-repeat-purchase")!;
  const category = applications.find(item => item.slug === "wands-category-drafts")!;
  const untested = applications.find(item => !item.editorialTrial)!;
  const library = [repeat, category, untested];
  const edition = {key:"2026-11-08",issueNumber:1,title:"商家经营动态",count:1};
  const editions = local ? [edition] : [];
  const deposit: ReportCitation = {itemId:"deposit",title:"平台核对通知",summary:"请核对保证金新金额。",sourceName:"平台官方",sourceUrl:"https://example.org/deposit",sourceIconUrl:null,firstParty:true,publishedAt:null,available:true};
  const flash: ReportCitation = {...deposit,itemId:"fee-flash",title:"新版账单已经开放",summary:"账单可查活动费用。",sourceUrl:"https://example.org/statement"};
  let searchAvailable = true;
  const token = "trial-archive-test";
  const api = fakeApi((url,res,req) => {
    if (url.pathname === "/api/site/commerce-ai") return {items:library};
    if (url.pathname === "/api/site/timeline") return {cards:[]};
    if (url.pathname.startsWith("/internal/local-front/") && req.headers["x-echo-local-front"] !== token) {res.statusCode=404;return {};}
    const path = url.pathname.replace("/internal/local-front/", "/api/site/");
    if (path === "/api/site/timeline") return {cards:[]};
    if (path === "/api/site/reports/daily") return {kind:"daily",items:editions};
    if (path === "/api/site/reports/daily/updates") return {today:"2026-11-22",unavailable:false,days:[]};
    if (path === "/api/site/reports/daily/search") {
      if (!searchAvailable) {res.statusCode=503;return {};}
      const query=url.searchParams.get("q") ?? "";
      const citation = query === "保证金" ? deposit : !local && query === "活动费用" ? flash : null;
      const items = citation && editions.length ? [{edition:edition.key,anchor:`r-${citation.itemId}`,title:citation.title,summary:citation.summary,source:citation.sourceName,url:citation.sourceUrl}] : [];
      return {query,page:1,pageCount:1,total:items.length,items};
    }
    if (path === "/api/site/reports/daily/navigation/2026-11-08") return {items:editions};
    if (editions.length && path === "/api/site/reports/daily/2026-11-08") return {
      kind:"daily",...edition,generatedAt:"2026-11-08T00:00:00Z",lead:null,leadItemId:"deposit",overview:null,highlights:[],
      sections:[{label:"经营规则",summary:null,items:[deposit]}],flashes:local ? [] : [deposit,flash],cover:null,metrics:{},readingMinutes:1,prev:null,next:null,
    };
  });
  const web = await startWebServer(api, local ? {AIHOT_ENVIRONMENT:"local-demo",WEB_HOST:"127.0.0.1",ECHO_LOCAL_FRONT_TOKEN:token} : {});
  const browser = await chromium.launch({channel:"chromium"});
  try {
    const page = await browser.newPage({viewport: local ? {width:1366,height:900} : {width:390,height:844}});
    await visit(page,web.origin+"/daily/archive");
    const trials=page.getByRole("region",{name:"本站实测索引"});
    await expect(trials.getByRole("listitem")).toHaveCount(2);
    await expect(trials).not.toContainText(untested.title);
    if (!local) {
      await expect(page.getByText("还没有已出刊日报，可先阅读上方的本站实测。")).toBeVisible();
      await expect(page.getByRole("link",{name:/该期日报/})).toHaveCount(0);
    }
    await page.getByRole("searchbox",{name:"日报关键词"}).fill("老客复购");
    await page.getByRole("button",{name:"搜索日报与实测"}).click();
    await expect(trials.getByRole("listitem")).toHaveCount(1);
    await expect(trials).toContainText(repeat.editorialTrial!.question);
    await expect(trials.locator("time")).toHaveText("实测完成 · 2026-11-07");
    await expect(trials).not.toContainText(repeat.publishedOn);
    await expect(page.getByText("已收录的日报里暂无匹配报道。")).toBeVisible();
    if (local) {
      await trials.getByRole("link",{name:"该期日报 · 2026-11-08 →"}).click();
      await expect(page).toHaveURL(web.origin+"/daily/2026-11-08#trial-uci-repeat-purchase");
      await expect(page.locator("#trial-uci-repeat-purchase")).toContainText(repeat.editorialTrial!.question);
    }
    await visit(page,web.origin+"/daily/archive?q=类目");
    await expect(trials.getByRole("listitem")).toHaveCount(1);
    await expect(trials.locator("time")).toHaveText("实测完成 · 2026-11-22");
    await expect(trials.getByRole("link",{name:/该期日报/})).toHaveCount(0);
    await trials.getByRole("link",{name:category.editorialTrial!.question}).click();
    await expect(page).toHaveURL(web.origin+"/commerce-ai?app=wands-category-drafts#field-test");
    await expect(page.getByRole("region",{name:"本站实测"})).toContainText(category.editorialTrial!.result);
    if (!local) editions.push(edition);
    const reports = page.getByRole("region",{name:"日报中的报道"});
    await visit(page,web.origin+"/daily/archive?q=保证金");
    await expect(trials).toContainText("本站实测里暂无匹配。");
    await expect(page.getByRole("heading",{name:"日报目录 0 期匹配"})).toBeVisible();
    await reports.getByRole("link",{name:deposit.title,exact:true}).click();
    await expect(page).toHaveURL(web.origin+"/daily/2026-11-08#r-deposit");
    await expect(page.locator("#r-deposit")).toHaveCount(1);
    await expect(page.locator("#r-deposit")).toContainText(deposit.title);
    if (!local) {
      await visit(page,web.origin+"/daily/archive?q=活动费用");
      await reports.getByRole("link",{name:flash.title,exact:true}).click();
      await expect(page).toHaveURL(web.origin+"/daily/2026-11-08#r-fee-flash");
      await expect(page.locator("#r-fee-flash")).toContainText(flash.title);
    }
    await visit(page,web.origin+"/daily/archive?q=不存在的案例关键词");
    await expect(trials).toContainText("本站实测里暂无匹配。");
    await expect(page.getByText("已收录的日报里暂无匹配报道。")).toBeVisible();
    searchAvailable = false;
    await visit(page,web.origin+"/daily/archive?q=2026-11-08");
    await expect(page.getByText("暂时无法搜索已出刊报道。")).toBeVisible();
    await expect(page.getByText("已收录的日报里暂无匹配报道。")).toHaveCount(0);
    await expect(page.getByRole("heading",{name:"日报目录 1 期匹配"})).toBeVisible();
    await expect(page.getByRole("region",{name:"2026 年 11 月",exact:true}).getByRole("link",{name:new RegExp(edition.title)})).toHaveAttribute("href","/daily/2026-11-08");
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  } finally {await browser.close();await web.stop();}
});
