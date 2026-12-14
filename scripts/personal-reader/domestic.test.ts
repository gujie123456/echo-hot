// Offline examples of the public monthly update index.
import assert from "node:assert/strict";
import test from "node:test";
import { kuaishouFeeds, kuaishouItem } from "./kuaishou.ts";
import { jdListedAmendments, jdNotice } from "./jd-notices.ts";
import { feeds, read } from "./read.ts";
import { readEbrunRetail } from "./ebrun-retail.ts";
import { domesticFeeds, parseDomestic } from "./domestic.ts";

const [wechat] = domesticFeeds;

test("automatic sources exclude Douyin Learning Center while retaining Ebrun's Douyin desk, Mabang and JD", async () => {
  const hosts = feeds.flatMap(feed => [new URL(feed.feedUrl).hostname, new URL(feed.sourcePage).hostname]);
  assert.ok(!hosts.includes("school.jinritemai.com"));
  assert.ok(feeds.some(feed => feed.source === "马帮 ERP" && feed.feedUrl === "https://www.mabangerp.com/article.htm"));
  assert.ok(feeds.some(feed => feed.source === "京东" && feed.feedUrl === "https://learn-jdm.jd.com/knowledge/rule"));
  const html = `<div class="deputyNavTab"><ul class="second-tab-ul"><li data-keyword="抖音">抖音</li></ul>
    <div class="second-tab-content"><div class="feed-list"><a data-keyword="抖音" href="/123.html"><dl><dd>
    <p>平台经营报道</p><span v-format-time>2026-11-21 10:00:00</span></dd></dl></a></div></div></div>`;
  const channels = await readEbrunRetail([], new Date("2026-11-22T00:00:00+08:00"), async () => html);
  const douyin = channels.find(channel => channel.name === "亿邦动力 · 未来零售 · 抖音");
  assert.equal(douyin?.status, "ok");
  assert.equal(douyin?.source, "亿邦动力");
  assert.equal(douyin?.items[0]?.url, "https://m.ebrun.com/123.html");
});

test("WeChat records link to existing monthly anchors and retain the first listed change", () => {
  const months = ["2026-10", "2026-11", "2026-12"].map(month =>
    `<div><h2 id="${month}">${month}</h2></div><p class="iwiki-p">当月第一条 <a href="/ignored">变更</a>。</p><p class="iwiki-p">当月第二条。</p>`);
  const html = `<p class="last-updated-date">更新时间：2026.11.05</p><div id="main-content">${months.join("")}</div>
    <a href="#2026-10">10月</a><a href="#2026-11">11月</a>`;
  const items = parseDomestic(wechat.feedUrl, html);
  assert.deepEqual(items.map(r => [r.url,r.publicationMonth,r.publishedAt,r.updatedAt]), [
    [wechat.feedUrl + "#2026-11","2026-11",null,undefined],
    [wechat.feedUrl + "#2026-10","2026-10",null,undefined],
  ]);
  assert.equal(items[0]!.excerpt, "当月第一条 变更。");
  assert.throws(() => parseDomestic(wechat.feedUrl, "<div id='main-content'>文档准备中</div>"));
});

test("Kuaishou uses the official detail time and preserves the stage in the source title and short preview", () => {
  const original = "https://edu.kwaixiaodian.com/rule/web/detail?id=abc_123";
  const title = "关于修订某项经营规则的意见征集";
  const detail = {title, stamp: "2026-11-06 15:03:55", excerpt: "本次征求意见，拟于下月生效。" + " 条款".repeat(170)};
  const item = kuaishouItem(title, original + "&from=list", detail);
  assert.equal(item.url, original);
  assert.equal(item.title, title);
  assert.equal(item.publishedAt, "2026-11-06T15:03:55.000+08:00");
  assert.ok(item.excerpt!.startsWith("本次征求意见") && [...item.excerpt!].length <= 320);
  assert.throws(() => kuaishouItem("关于实施该规则的公告", original, detail));
  assert.throws(() => kuaishouItem(title, original + "&id=other", detail));
  assert.throws(() => kuaishouItem(title, original + "&id=abc_123", detail));
  assert.throws(() => kuaishouItem(title, "https://other.example/rule/web/detail?id=abc_123", detail));
  assert.throws(() => kuaishouItem(title, original, {...detail, stamp: "2026-11-06"}));
  assert.equal(kuaishouItem(title, original, {...detail, excerpt: title}).excerpt, null);
});

test("the daily Kuaishou reader preserves the last successful section when the browser cannot start", async t => {
  const { chromium } = await import("@playwright/test");
  const launch = t.mock.method(chromium, "launch", async () => { throw new Error("测试：没有可用浏览器"); });
  const section = kuaishouFeeds[0]!;
  const lastSuccessAt = new Date().toISOString();
  const item = {title: "先前的公示", url: "https://edu.kwaixiaodian.com/rule/web/detail?id=prior",
    publishedAt: "1999-12-31T12:00:00.000+08:00", excerpt: "一段已读到的原文。"};
  const failed = await read(section, {...section, status: "ok", lastAttemptAt: lastSuccessAt, lastSuccessAt,
    excerptVersion: 1, items: [item]});
  assert.equal(failed.status, "error");
  assert.equal(failed.lastSuccessAt, lastSuccessAt);
  assert.deepEqual(failed.items, [item]);
  assert.match(failed.error ?? "", /没有可用浏览器/);
  assert.equal((await read(section, failed)).status, "error");
  assert.equal(launch.mock.callCount(), 1);
});

test("Kuaishou governance previews retain concrete original requirements after a long introduction", () => {
  // Public 2026-11-20 AIGC notice: the declaration instruction follows the opening definitions.
  const title = "关于快手电商AIGC内容创作规范及近期治理情况的公告";
  const context = "近期快手电商平台在巡查中发现，平台内AIGC带货短视频、图文、商品宣传图等涉及AI生成的素材存在违反内容创作规范的违规情况，此类行为严重侵犯消费者权益，干扰了平台正常经营秩序，给平台经营和消费者权益带来重大损害。";
  const definitions = "AIGC即人工智能生成内容，指利用AI技术自动生成的文本、图片、音频、视频、虚拟场景等信息。";
  const requirement = "平台已在发布页面提供AI声明功能操作，内容中零散“AI”文字无法替代合规声明，操作路径为：作品发布时→作者声明；";
  const body = context + definitions.repeat(8) + requirement;
  const detail = {title, stamp: "2026-11-20 14:39:06", excerpt: body};
  const item = kuaishouItem(title, "https://edu.kwaixiaodian.com/rule/web/detail?id=xsieusPHjc", detail);
  assert.equal(item.excerpt, context + "\n" + requirement);
  assert.ok([...item.excerpt!].length <= 320);
  assert.equal(item.publishedAt, "2026-11-20T14:39:06.000+08:00");
  assert.equal("officialEvent" in item, false);
  for (const line of item.excerpt!.split("\n")) assert.ok(body.includes(line));

  const draftTitle = "关于治理规范的意见征集公告";
  const draft = kuaishouItem(draftTitle, item.url, {...detail, title: draftTitle, excerpt: "本次征求意见，拟于下月生效。" + body});
  assert.ok(draft.excerpt!.startsWith("本次征求意见，拟于下月生效。"));
  const otherTitle = "关于虚假宣传专项治理的公告";
  const other = kuaishouItem(otherTitle, item.url, {...detail, title: otherTitle,
    excerpt: definitions.repeat(8) + "商家须核对商品实物与宣传内容。"});
  assert.equal(other.excerpt, "商家须核对商品实物与宣传内容。");
});

test("JD indexes the permanent edition once and requires its own explicit publication time", () => {
  const card = {href: "/rule/notice?ruleId=123", title: "京东规则动态一览（10月26日—11月1日）"};
  const permanent = "https://learn-jdm.jd.com/knowledge/rule/notice?ruleId=123";
  const detail = {title: card.title, stamp: "发布时间：2026-11-02 10:29:18", url: permanent + "&from=list",
    excerpt: "本期适用商家和规则摘要。".repeat(34)};
  const item = jdNotice(card, detail);
  assert.equal(item.url, permanent);
  assert.equal(item.publishedAt, "2026-11-02T10:29:18.000+08:00");
  assert.ok(item.excerpt && [...item.excerpt].length <= 320);
  for (const patch of [{title: "上一期周报"}, {url: permanent + "&ruleId=456"}, {url: permanent.replace("123", "12")},
    {url: permanent.replace("/notice?", "/detail?")}, {url: permanent.replace("learn-jdm.jd.com", "example.com")},
    {stamp: "生效时间：2026-11-02"}, {stamp: "公示期：2026-11-06至2026-11-12"}]) {
    assert.throws(() => jdNotice(card, {...detail,...patch}));
  }
  assert.throws(() => jdNotice({...card, href: "/rule/detail?ruleId=123"}, detail));
});

test("JD keeps the rule card's scheduled date and direct URL without inferring an original publication", () => {
  const title = "关于修订《商品经营规则》的公示通知";
  const entry = {href: "/rule/detail?ruleId=567", title, text: title + "\n生效时间：2026-11-30\n查看详情"};
  assert.deepEqual(jdListedAmendments([entry, {...entry, href: entry.href + "&from=home"}]), [
    {url:"https://learn-jdm.jd.com/knowledge/rule/detail?ruleId=567", title, effectiveDay:"2026-11-30"},
  ]);
  assert.deepEqual(jdListedAmendments([
    {...entry, text: "发布时间：2026-11-30"}, {...entry, text: "生效时间：2026-02-30"},
    {...entry, href: "https://outside.example/rule/detail?ruleId=567"},
    {...entry, href: entry.href + "&ruleId=890"}, {...entry, href: entry.href.replace("detail", "notice")},
  ]), []);
});

test("the local preview keeps a rule's specific amendment before its boilerplate and dates", () => {
  const title = "关于修订《推广者佣金率规则》的公示";
  const {excerpt} = kuaishouItem(title, "https://edu.kwaixiaodian.com/rule/web/detail?id=abc123", {
    title, stamp: "2026-11-23 10:44:02",
    excerpt: ["原文引言。".repeat(100), "本规则于2026年11月30日正式生效。", "修订要点：",
      "只适用于团长相关计划，非S1、S2品牌最低佣金由10%下调至5%，佣金加服务费之和不低于10%。",
      "编号", "计划类型"].join("\n"),
  });
  assert.match(excerpt!, /只适用于团长相关计划/);
  assert.match(excerpt!, /10%下调至5%/);
  assert.match(excerpt!, /11月30日正式生效/);
  assert.doesNotMatch(excerpt!, /原文引言|编号/);
});
