import assert from "node:assert/strict";
import { test } from "node:test";
import { isPublishedNews, isRecentPublishedNews } from "../publication.ts";
import { articleCategory, articleTags } from "../article.ts";
import type { LocalArticle } from "../types.ts";
import { ruleReview } from "../rule-review.ts";

const now = new Date("2026-11-07T14:00:00+08:00");
const announced: LocalArticle = {
  url: "https://example.test/merchant/20261107", title: "平台已公布新费率，将于下月实施",
  source: "平台公告", channels: ["费用"], excerpt: "平台已公布新费率，将于下月实施。",
  publishedAt: "2026-11-07T05:59:00Z", updatedAt: null, publicationDay: null, publicationMonth: null,
  confirmedOccurrence: true, feedActive: true, tier: "T1", firstScore: 77, secondScore: 80, score: 78,
  threshold: 60, status: "selected", reason: "新费率已公布。", evidence: "平台已公布新费率",
};

const pddRule: LocalArticle = { ...announced,
  url: "https://www.ebrun.com/20261109/718632.shtml",
  title: "拼多多化妆品新规：儿童产品须标注‘应在成人监护下使用’", source: "亿邦动力",
  excerpt: "平台将新增《化妆品行业管理规范》。该规范将于11月21日正式生效。",
  publishedAt: "2026-11-09T16:16:45.000+08:00", status: "historical", score: null,
};

test("an old report's explicit effective date is an admin lead, never a new publication", () => {
  const today = new Date("2026-11-21T00:01:00+08:00");
  const before = structuredClone(pddRule);
  assert.equal(ruleReview([pddRule], new Date(+today - 120_000)).candidates.length, 0);
  const review = ruleReview([pddRule, { ...pddRule, url: pddRule.url + "?utm_source=another" }], today);
  assert.equal(review.day, "2026-11-21");
  assert.equal(review.candidates.length, 1);
  assert.equal(review.candidates[0]!.publishedAt, pddRule.publishedAt);
  assert.equal(review.candidates[0]!.quote, "该规范将于11月21日正式生效");
  assert.equal(review.candidates[0]!.inferredYear, true);
  assert.equal(isRecentPublishedNews(pddRule, today), false);
  assert.deepEqual(pddRule, before);
  assert.equal(ruleReview([pddRule], new Date("2026-11-22T00:00:00+08:00")).candidates.length, 0);
});

test("rule leads require definite effective wording and never guess a cross-year date", () => {
  const today = new Date("2026-11-21T10:00:00+08:00");
  for (const excerpt of [
    "该规范公示期至11月21日。", "规则培训报名截止11月21日。", "该规范预计于11月21日正式生效。",
    "该规范拟于11月21日正式生效。", "该规范可能11月21日实施。", "该规范不会在11月21日正式生效。",
    "该规范11月21日前正式生效。", "该规范将于11月31日正式生效。", "该规范明年11月21日正式生效。",
    "2027年新规则将于11月21日正式生效。", "官方否认该规范11月21日正式生效。",
    "平台已取消原定于11月21日正式生效的规范。",
    "该规范11月21日正式生效，另一规则11月22日正式生效。", "该规范11月21日正式生效，现已延期。",
  ]) assert.equal(ruleReview([{ ...pddRule, excerpt }], today).candidates.length, 0, excerpt);
  assert.equal(ruleReview([{ ...pddRule, publishedAt: null }], today).candidates.length, 0);
  assert.equal(ruleReview([{ ...pddRule, market: "cross_border" }], today).candidates.length, 0);
  const december = { ...pddRule, publishedAt: "2026-12-20T12:00:00+08:00", excerpt: "该规范1月1日正式生效。" };
  const january = new Date("2027-01-01T00:01:00+08:00");
  assert.equal(ruleReview([december], january).candidates.length, 0);
  assert.equal(ruleReview([{ ...december, excerpt: "该规范2027年1月1日正式生效。" }], january).candidates.length, 1);
  assert.equal(ruleReview([{ ...pddRule, publicationDay: "2026-11-09", publishedAt: null }], today).candidates.length, 1);
});

test("only an actual official URL association removes an effective-rule lead", () => {
  const today = new Date("2026-11-21T10:00:00+08:00");
  const official = { ...pddRule, url: "https://example.test/official/pdd-rule", officialEvent: {
    phase: "effective" as const, eventDay: "2026-11-21", effectiveDay: "2026-11-21",
    checkedAt: "2026-11-21T09:00:00+08:00", summary: "已核对原文", relatedUrls: [] as string[],
  } };
  assert.equal(ruleReview([pddRule, official], today).candidates.length, 1, "Same title is not proof of association");
  official.officialEvent.relatedUrls = [pddRule.url + "?utm_source=official-check"];
  assert.equal(ruleReview([pddRule, official], today).candidates.length, 0);
  const separate = { ...pddRule, url: "https://example.test/rules#/detail/second" };
  official.officialEvent.relatedUrls = ["https://example.test/rules#/detail/first"];
  assert.equal(ruleReview([separate, official], today).candidates.length, 1, "Different rule routes are not the same original");
  official.officialEvent.relatedUrls = [pddRule.url];
  official.officialEvent.checkedAt = "2026-11-22T09:00:00+08:00";
  assert.equal(ruleReview([pddRule, official], today).candidates.length, 2, "A future check is not completed evidence");
});

test("commerce AI applications are discoverable within broader merchant publications", () => {
  const update = { ...announced, columnCategory: "digital-commerce" as const };
  for (const title of ["Sidekick compares storefront drafts", "商家启用数字人直播", "商戶用 AI 助理處理營運報告"]) {
    assert.equal(articleCategory({ ...update, title }), "ai-commerce");
  }
  assert.equal(articleCategory({ ...update, title: "平台发布全新通用 AI 模型" }), "digital-commerce");
  assert.deepEqual(articleTags({ ...announced, title: "微信小店调整体验分" }), ["微信小店"]);
  assert.ok(!articleTags({ ...announced, title: "微信支付接口更新" }).includes("微信小店"));
});

test("a verified announcement can be reported before its effective date; a forecast or old decision cannot", () => {
  assert.equal(isPublishedNews(announced, now), true);
  const held: Partial<LocalArticle>[] = [
    { confirmedOccurrence: false }, { confirmedOccurrence: undefined }, { status: "below_threshold" },
    { publicationDay: "2026-11-07" }, { publicationMonth: "2026-11" }, { publishedAt: null },
    { publishedAt: "2026-11-07T16:00:00+08:00" }, { publishedAt: "2026-11-07" },
    { updatedAt: "2026-11-07T19:00:00+08:00" }, { feedActive: false }, { feedActive: undefined },
    { reviewedAt: "2026-11-07T06:00:00Z" }, { secondScore: null }, { score: 80 }, { threshold: 79 },
    { evidence: "  " }, { evidence: "新费率已全面实施" },
    { correction: { source: "勘误公告", evidenceUrl: announced.url, checkedOn: "2026-11-07", note: "已撤回", held: true } },
  ];
  for (const update of held) assert.equal(isPublishedNews({ ...announced, ...update }, now), false, JSON.stringify(update));
});

test("operating periods use their original market date; proposals never turn into confirmed rules", async () => {
  const { merchantAgenda } = await import("@aihot/backend/publication/merchant-agenda");
  const note = { platform:"测试", from:"2026-11-03", to:"2026-11-07", zone:"America/New_York" as const,
    kind:"报名" as const, title:"注册", action:"查看资格", sourceUrl:"https://example.com/terms", checkedAt:"2026-11-02T12:00:00Z" };
  const proposal = { ...note, kind:"预计生效" as const, from:"2026-11-09", to:"2026-11-09", zone:"Asia/Shanghai" as const };
  const futureCheck = {...note, checkedAt:"2026-11-12T01:00:00Z"};
  const agenda = merchantAgenda([note, proposal, futureCheck], new Date("2026-11-08T01:00:00Z"));
  assert.equal(agenda.active.length, 1);
  assert.deepEqual(agenda.upcoming.map(d=>d.kind),["预计生效"]);
  assert.deepEqual(merchantAgenda([note], new Date("2026-11-08T05:00:00Z")).active, []);
  assert.deepEqual(merchantAgenda([proposal], new Date("2026-11-09T01:00:00Z")).active.map(d=>d.kind),["预计生效"]);
});

test("the Guangdong and Zhejiang consultations remain listed on the last Beijing calendar day", async () => {
  const { merchantAgenda } = await import("@aihot/backend/publication/merchant-agenda");
  const { operatingDates } = await import("@aihot/industry/operating-dates");
  const consultations = operatingDates.filter(row => /[?&]id=4875&|\/art_23178_662417\.html$/.test(row.sourceUrl));
  assert.equal(consultations.length, 2);
  for (const date of consultations) {
    assert.equal(date.kind, "意见征集");
    assert.equal(date.from, "2026-11-20");
    assert.equal(date.to, "2026-12-20");
    assert.equal(date.zone, "Asia/Shanghai");
  }
  assert.deepEqual(merchantAgenda(consultations, new Date("2026-11-23T06:15:00Z")).upcoming, []);
  assert.equal(merchantAgenda(consultations, new Date("2026-11-23T06:15:00Z")).active.length, 2);
  assert.equal(merchantAgenda(consultations, new Date("2026-12-20T15:59:59.999Z")).active.length, 2);
  assert.deepEqual(merchantAgenda(consultations, new Date("2026-12-20T16:00:00Z")).active, []);
});

test("Beijing applications and both industrial product and food rules use their own Beijing calendar dates", async () => {
  const { merchantAgenda } = await import("@aihot/backend/publication/merchant-agenda");
  const { operatingDates } = await import("@aihot/industry/operating-dates");
  const matches = operatingDates.filter(row => /t20260330_4569435|art_ed09580528e343ebb9a294a752ab97d0|art_d285e36b03ce4ce68832a098be50782f/.test(row.sourceUrl));
  const upcoming = merchantAgenda(matches, new Date("2026-11-23T10:00:00Z")).upcoming;
  assert.deepEqual(upcoming.map(({ from, to, kind }) => [from, to, kind]), [
    ["2026-11-27", "2026-11-27", "申报截止"],
    ["2026-12-01", "2026-12-01", "生效"],
    ["2026-12-01", "2026-12-01", "生效"],
  ]);
  assert.match(upcoming[0]!.action, /数字化转型.*年内.*政策兑现.*纸质.*2027 年 3 月 1 日/);
  assert.equal(merchantAgenda(matches, new Date("2026-11-26T16:00:00Z")).active.length, 1);
  assert.equal(merchantAgenda(matches, new Date("2026-11-27T16:00:00Z")).active.length, 0);
  assert.equal(merchantAgenda(matches, new Date("2026-11-30T15:59:59Z")).active.length, 0);
  assert.equal(merchantAgenda(matches, new Date("2026-11-30T16:00:00Z")).active.length, 2);
});

test("JD Global Buy distinguishes the effective merchant rule from the fee proposal deadline", async () => {
  const { merchantAgenda } = await import("@aihot/backend/publication/merchant-agenda");
  const { operatingDates } = await import("@aihot/industry/operating-dates");
  const matches = operatingDates.filter(row => row.platform === "京东全球购");
  const onNov23 = merchantAgenda(matches, new Date("2026-11-23T10:00:00Z"));
  assert.deepEqual(onNov23.active.map(({ from, to, kind }) => [from, to, kind]), [["2026-11-23", "2026-11-23", "生效"]]);
  assert.deepEqual(onNov23.upcoming.map(({ from, to, kind }) => [from, to, kind]), [["2026-11-30", "2026-11-30", "公示截止"]]);
  assert.match(onNov23.active[0]!.action, /11 月 16 日修订.*7 日内.*审核时间除外/);
  assert.match(onNov23.upcoming[0]!.action, /11 月 23 日.*预计 12 月 1 日.*另发正式规则/);
  assert.deepEqual(merchantAgenda(matches, new Date("2026-11-30T16:00:00Z")).active, []);
});

test("Xiaohongshu's announced score rule enters the Beijing calendar on its effective date", async () => {
  const { merchantAgenda } = await import("@aihot/backend/publication/merchant-agenda");
  const { operatingDates } = await import("@aihot/industry/operating-dates");
  const matches = operatingDates.filter(row => row.sourceUrl === "https://school.xiaohongshu.com/rule/detail/17/119988");
  const before = merchantAgenda(matches, new Date("2026-11-23T15:59:59Z"));
  assert.deepEqual(before.active, []);
  assert.deepEqual(before.upcoming.map(({ from, to, kind }) => [from, to, kind]), [["2026-11-24", "2026-11-24", "生效"]]);
  assert.match(before.upcoming[0]!.action, /11 月 17 日公示.*户外服务.*线下生活服务.*千帆.*分批.*现货和预售.*客服和售后/);
  assert.equal(merchantAgenda(matches, new Date("2026-11-23T16:00:00Z")).active.length, 1);
});

test("Xiaohongshu official direct delivery switches on December 1 for the affected logistics product", async () => {
  const { merchantAgenda } = await import("@aihot/backend/publication/merchant-agenda");
  const { operatingDates } = await import("@aihot/industry/operating-dates");
  const notes = operatingDates.filter(row => row.sourceUrl === "https://school.xiaohongshu.com/rule/detail/18/119992");
  const before = merchantAgenda(notes, new Date("2026-11-30T15:59:59Z"));
  assert.deepEqual(before.active, []);
  assert.deepEqual(before.upcoming.map(row => [row.from, row.kind]), [["2026-12-01", "生效"]]);
  const onDate = merchantAgenda(notes, new Date("2026-11-30T16:00:00Z"));
  assert.equal(onDate.active.length, 1);
  assert.match(onDate.active[0]!.action, /11 月 24 日公示.*官方直送.*电商特惠.*12000.*6000.*单个发货地点.*300 单.*2 元/);
});

test("domestic after-sales, fee consultation and industrial product rules show their respective deadlines", async () => {
  const { merchantAgenda } = await import("@aihot/backend/publication/merchant-agenda");
  const { operatingDates } = await import("@aihot/industry/operating-dates");
  const afterSales = "https://learn-jdm.jd.com/knowledge/rule/detail?ruleId=2595";
  const feeConsultation = "https://learn-jdm.jd.com/knowledge/rule/detail?ruleId=1441960588794118144";
  const productRule = "https://mms.pinduoduo.com/other/rule?listId=&id=2529";
  const now = merchantAgenda(operatingDates, new Date("2026-11-23T10:00:00Z"));
  const afterSale = now.active.find(row => row.sourceUrl === afterSales);
  assert.equal(afterSale?.kind, "生效");
  assert.match(afterSale!.action, /48 小时.*7 个自然日/);
  assert.equal(now.upcoming.find(row => row.sourceUrl === feeConsultation)?.kind, "公示截止");
  const decFirst = merchantAgenda(operatingDates, new Date("2026-11-30T16:00:00Z"));
  assert.equal(decFirst.active.some(row => row.sourceUrl === feeConsultation), false);
  assert.equal(decFirst.active.some(row => row.platform === "市场监管总局" && row.title.includes("重点工业产品")), true);
  assert.equal(decFirst.upcoming.find(row => row.sourceUrl === productRule)?.from, "2026-12-09");
  assert.equal(merchantAgenda(operatingDates, new Date("2026-12-08T16:00:00Z")).active.find(row => row.sourceUrl === productRule)?.kind, "生效");
});

test("Tmall renewal keeps the planned start, Beijing deadline and applicability visible", async () => {
  const { merchantAgenda } = await import("@aihot/backend/publication/merchant-agenda");
  const { operatingDates } = await import("@aihot/industry/operating-dates");
  const renewal = operatingDates.filter(row => new URL(row.sourceUrl).searchParams.get("ruleId") === "20011172");
  const { active } = merchantAgenda(renewal, new Date("2026-11-23T16:00:00Z"));
  assert.deepEqual(active.map(({ from, to, kind }) => [from, to, kind]), [["2026-11-23", "2026-12-30", "申报截止"]]);
  assert.match(active[0]!.action, /预计 11 月 23 日 10 时.*12 月 30 日 18 时.*主账号.*续签服务专区.*完成协议签署.*2027 年 12 月 31 日.*无需续签/);
  assert.equal(merchantAgenda(renewal, new Date("2026-12-30T09:59:59Z")).active.length, 1);
  assert.deepEqual(merchantAgenda(renewal, new Date("2026-12-30T10:00:00Z")).active, []);
});

test("Tmall fresh food proof and jewelry payment changes become effective together but apply separately", async () => {
  const { merchantAgenda } = await import("@aihot/backend/publication/merchant-agenda");
  const { operatingDates } = await import("@aihot/industry/operating-dates");
  const ids = new Set(["20011185", "20011182"]);
  const notes = operatingDates.filter(row => ids.has(new URL(row.sourceUrl).searchParams.get("ruleId") ?? ""));
  const before = merchantAgenda(notes, new Date("2026-11-25T15:59:59Z"));
  assert.deepEqual(before.active, []);
  assert.equal(before.upcoming.length, 2);
  const effective = merchantAgenda(notes, new Date("2026-11-25T16:00:00Z")).active;
  assert.equal(effective.length, 2);
  assert.ok(effective.every(row => row.kind === "生效" && row.zone === "Asia/Shanghai"));
  assert.match(effective.find(row => row.title.includes("生鲜"))!.action, /食用农产品.*承诺达标合格证/);
  assert.match(effective.find(row => row.title.includes("首饰"))!.action, /黄金镶嵌首饰.*二级类目.*常规.*大型活动.*30 分钟/);
  assert.deepEqual(merchantAgenda(notes, new Date("2026-11-26T16:00:00Z")).active, []);
});

test("JD default star change and consultation close stay separate from the estimated full rollout", async () => {
  const { merchantAgenda } = await import("@aihot/backend/publication/merchant-agenda");
  const { operatingDates } = await import("@aihot/industry/operating-dates");
  const star = operatingDates.filter(row => new URL(row.sourceUrl).searchParams.get("ruleId") === "1439919229509545984");
  const before = merchantAgenda(star, new Date("2026-11-24T15:59:59Z"));
  assert.deepEqual(before.upcoming.map(({ from, to, kind }) => [from, to, kind]), [["2026-11-25", "2026-11-25", "生效"]]);
  const change = merchantAgenda(star, new Date("2026-11-24T16:00:00Z")).active;
  assert.deepEqual(change.map(row => row.title), ["京东店铺默认赋星调整生效"]);
  assert.match(change[0]!.action, /默认赋星阶段.*京麦.*降星.*12 月 17 日.*预计 12 月 18 日生效.*另行发布正式规则/);
  assert.deepEqual(merchantAgenda(star, new Date("2026-12-17T16:00:00Z")).active, []);
});

test("WeChat Store's category change keeps rollout and existing orders separate", async () => {
  const { merchantAgenda } = await import("@aihot/backend/publication/merchant-agenda");
  const { operatingDates } = await import("@aihot/industry/operating-dates");
  const matches = operatingDates.filter(row => new URL(row.sourceUrl).searchParams.get("docid") === "10152");
  const before = merchantAgenda(matches, new Date("2026-11-25T15:59:59Z"));
  assert.deepEqual(before.upcoming.map(({ from, kind }) => [from, kind]), [["2026-11-26", "生效"]]);
  const onDate = merchantAgenda(matches, new Date("2026-11-25T16:00:00Z"));
  assert.match(onDate.active[0]!.action, /11 月 12 日公告.*生鲜面点烘焙.*分批迁移.*已售未完成.*履约/);
});

test("the crab proposal stays expected and the Pinduoduo tool deadline ends before December 1", async () => {
  const { merchantAgenda } = await import("@aihot/backend/publication/merchant-agenda");
  const { operatingDates } = await import("@aihot/industry/operating-dates");
  const notes = operatingDates.filter(row => /docid=10375&|announcement\?id=480$/.test(row.sourceUrl));
  const beforeCrab = merchantAgenda(notes, new Date("2026-11-26T15:59:59Z"));
  assert.deepEqual(beforeCrab.active, []);
  assert.deepEqual(beforeCrab.upcoming.map(row => row.kind), ["预计生效", "适配截止"]);
  const expected = merchantAgenda(notes, new Date("2026-11-26T16:00:00Z")).active[0]!;
  assert.equal(expected.kind, "预计生效");
  assert.match(expected.action, /公示至 11 月 26 日.*留存称重和包装凭证.*正式规则待平台另行发布/);
  const deadline = merchantAgenda(notes, new Date("2026-11-30T15:59:59Z")).active[0]!;
  assert.equal(deadline.kind, "适配截止");
  assert.match(deadline.action, /商品发布和编辑工具.*12 月 1 日前.*3 类新增资质.*类目规则接口.*必填/);
  assert.deepEqual(merchantAgenda(notes, new Date("2026-11-30T16:00:00Z")).active, []);
});

test("a fresh check cannot restart an effective rule or day-only announcement's original news window", () => {
  const checkedAt = now.toISOString();
  const officialEvent = { phase: "announced" as const, effectiveDay: "2026-12-01", eventDay: "2026-11-02",
    checkedAt, summary: "已宣布调整", relatedUrls: [] };
  for (const phase of ["announced", "effective"] as const) {
    const event = { ...officialEvent, phase, effectiveDay: phase === "effective" ? officialEvent.eventDay : officialEvent.effectiveDay };
    const row = { ...announced, publishedAt: null, officialEvent: event };
    assert(isPublishedNews(row, now));
    assert(!isRecentPublishedNews(row, now));
    assert(isRecentPublishedNews({ ...row, officialEvent: { ...event, eventDay: "2026-11-05",
      effectiveDay: phase === "effective" ? "2026-11-05" : event.effectiveDay } }, now));
  }
  const exact = { ...announced, officialEvent: { ...officialEvent, eventDay: "2026-11-05" },
    publishedAt: "2026-11-05T06:00:00Z" };
  assert(isRecentPublishedNews(exact, now));
  assert(!isRecentPublishedNews(exact, new Date(+now + 1)));
});
