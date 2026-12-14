import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify from "fastify";
import { isApiOwned } from "@aihot/contracts/http-policy";
import createLocalReader from "../server.ts";
import { localArticleId } from "../article.ts";
import { nativeAvailability, nativeDetail, nativePool, nativeTimeline } from "../front.ts";
import { nativeHot, nativeStory } from "../hot.ts";
import { nativeTopics, nativeTopic, articleTopics } from "../topics.ts";
import { localReportResponse, retainLocalEditions, searchEditions } from "../reports.ts";
import type { ReportDetail, ReportLatestPage, ReportIndexResponse } from "@aihot/contracts/site";
import { localReaderView } from "../snapshot.ts";
import { platformOriginals } from "../platform-originals.ts";
import { retailDesks } from "../retail-desks.ts";
import { readerUpdateHistory } from "../update-history.ts";

const module = createLocalReader(() => ["easySales · Temu"]);
const checkedAt = "2026-11-07T10:00:00+08:00";
const original = { url: "https://news.example/1", title: "商家费用更新", excerpt: "今天公布了费用说明。", publishedAt: checkedAt, updatedAt: checkedAt };
const monthly = { url: "https://pay.example/updates#2026-11", title: "十一月更新", publicationMonth: "2026-11" };
const channel = { name: "行业新闻", source: "新闻社", status: "ok", tier: "T2" };
const score = { ...original, source: channel.source, status: "selected", feedActive: true, confirmedOccurrence: true, firstScore: 82, secondScore: 85, score: 83,
  tier: "T2", threshold: 76, reason: "已达到门槛", evidence: "今天公布了费用说明" };
const unavailable = { ...monthly, source: channel.source, status: "insufficient", tier: "T2", firstScore: null, secondScore: null,
  score: null, threshold: 76, reason: "缺少日期" };
const report = { checkedAt, modelId: "local-model", stage: "complete", scoredAt: checkedAt, results: [score, unavailable] };

async function fixture(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), "echo-reader-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const save = (name: string, value: unknown) => writeFile(join(path, name + ".json"), JSON.stringify(value));
  const channels = [
    { ...channel, items: [{ ...original, modelInput: "PRIVATE_PROMPT" }, monthly, { url: "javascript:alert(1)", title: "危险链接" }] },
    { ...channel, name: "费用", status: "error", lastSuccessAt: checkedAt, sourcePage: "https://user:password@news.example", items: [original] },
  ];
  await save("subscriptions", { checkedAt, channels });
  await save("scores", report);
  return { path, save, channels };
}

test("channel freshness uses original publication dates independently of checks, cache failures and duplicate URLs", async t => {
  const {path, save} = await fixture(t);
  const stamp = "2026-11-23T00:00:00+08:00", now = new Date(stamp);
  const old = {...original, publishedAt:"2026-03-04T12:00:00Z", updatedAt:stamp};
  const emptyDate = {...original, publishedAt:null, updatedAt:stamp};
  const source = {...channel, lastAttemptAt:stamp, lastSuccessAt:stamp};
  await save("subscriptions", {checkedAt:stamp, channels:[
    {...source, name:"成功但原文陈旧", items:[old]},
    {...source, name:"北京时间跨日", items:[{...original, publishedAt:"2026-11-22T16:00:00Z"}]},
    {...source, name:"原文仅有日期", items:[{...original, publishedAt:null, publicationDay:"2026-11-23"}]},
    {...source, name:"原文字段仅有日期", items:[{...original, publishedAt:"2026-11-23"}]},
    {...source, name:"未来条目不覆盖原刊", items:[old,
      {...original, url:original.url+"/future-day", publishedAt:null, publicationDay:"2026-11-24"},
      {...original, url:original.url+"/future-time", publishedAt:"2026-11-23T00:00:01+08:00"}]},
    {...source, name:"只有未来日期", items:[{...original, publishedAt:"2026-11-23T00:00:01+08:00"}]},
    {...source, name:"核对不是原刊", refreshMode:"reviewed", browserObservedAt:stamp, items:[emptyDate,monthly]},
    {...source, name:"生效不是原刊", tier:"T1", refreshMode:"verified", items:[{...emptyDate, publicationDay:"2026-11-01",
      officialEvent:{phase:"effective",eventDay:"2026-11-23",effectiveDay:"2026-11-23",checkedAt:stamp,summary:"今日正式生效",relatedUrls:[]}}]},
    {...source, name:"失败时保留旧原刊", status:"error", lastSuccessAt:checkedAt, items:[old]},
    {...source, name:"没有原文", items:[]},
    {...source, name:"无效日期", items:[{...original,publishedAt:"2026-02-30T12:00:00Z"}]},
    {...source, name:"没有时区按北京时间", items:[{...original,publishedAt:"2026-11-22 23:59:59"}]},
  ]});
  const view = await localReaderView(path, {}, now);
  assert.deepEqual(view.channels.map(c=>[c.name,c.latestPublicationDay]), [
    ["成功但原文陈旧","2026-03-04"], ["北京时间跨日","2026-11-23"],
    ["原文仅有日期","2026-11-23"], ["原文字段仅有日期","2026-11-23"],
    ["未来条目不覆盖原刊","2026-03-04"], ["只有未来日期",null], ["核对不是原刊",null],
    ["生效不是原刊","2026-11-01"], ["失败时保留旧原刊","2026-03-04"],
    ["没有原文",null], ["无效日期",null], ["没有时区按北京时间","2026-11-22"],
  ]);
  const failed = view.channels.find(c=>c.name==="失败时保留旧原刊")!;
  assert.equal(failed.status,"error");
  assert.equal(failed.lastSuccessAt,checkedAt);
  assert.equal(view.channels.find(c=>c.name==="核对不是原刊")!.count,2);
  const beforeMidnight = await localReaderView(path, {}, new Date("2026-11-22T15:59:59Z"));
  assert.equal(beforeMidnight.channels.find(c=>c.name==="原文仅有日期")!.latestPublicationDay,null);
});

test("daily update observations preserve success and failure, and unknown days stay unknown across Beijing midnight", async t => {
  const {path, save} = await fixture(t);
  const midnight = new Date("2026-11-21T16:00:00Z");
  const empty = await readerUpdateHistory(path, midnight);
  assert.equal(empty.today, "2026-11-22");
  assert.equal(empty.days.length, 14);
  assert.ok(empty.days.every(row => row.latest === null && row.lastComplete === null && row.lastIssue === null));
  const complete = {observedAt:"2026-11-21T01:00:00Z",batchCheckedAt:"2026-11-21T00:55:00Z",scoredAt:"2026-11-21T01:00:00Z",
    state:"complete",scoringComplete:true,channels:2,readChannels:1,failedChannels:0,pendingScores:0,selected:0,interrupted:null};
  const failure = {...complete,observedAt:"2026-11-21T15:00:00Z",scoredAt:null,state:"scoring_incomplete",scoringComplete:false,selected:null};
  await save("update-history", {version:1,days:[{day:"2026-11-21",latest:failure,lastComplete:complete,lastIssue:failure}]});
  const result = await readerUpdateHistory(path, midnight);
  assert.equal(result.days[0].latest, null);
  assert.equal(result.days[1].latest?.state, "scoring_incomplete");
  assert.equal(result.days[1].lastComplete?.observedAt, complete.observedAt);
  assert.equal(result.days[1].lastIssue?.observedAt, failure.observedAt);
  assert.equal((await readerUpdateHistory(path, new Date("2026-11-21T14:00:00Z"))).days[0].latest?.state, "complete");
  assert.deepEqual(await readerUpdateHistory(path, midnight), result, "reading never changes the historical record");
  await save("update-history", {version:1,days:[{day:"2026-11-20",latest:failure,lastComplete:null,lastIssue:failure}]});
  assert.equal((await readerUpdateHistory(path, midnight)).unavailable, true, "a mismatched date cannot become evidence for another day");
});

test("an empty local daily distinguishes uncollected, interrupted and fully judged updates", async t => {
  const { path, save } = await fixture(t);
  const now = new Date("2026-11-07T10:10:00+08:00");
  const latest = () => localReportResponse(path, "daily", "latest-page", now);
  const subscription = (status: "ok" | "error", items: unknown[] = []) =>
    save("subscriptions", { checkedAt, channels: [{ ...channel, status, items }] });
  const assertDailyState = async (localDailyState: string) =>
    assert.deepEqual(await latest(), { index: [], report: null, localDailyState });

  await rm(join(path, "subscriptions.json"));
  await assertDailyState("waiting");
  await subscription("ok");
  await rm(join(path, "scores.json"));
  await assertDailyState("scoring_incomplete");
  await subscription("error");
  await assertDailyState("source_incomplete");
  await subscription("ok", [original]);
  await save("scores", { ...report, results: [{ ...score, status: "failed", firstScore: null, secondScore: null, score: null }] });
  await assertDailyState("scoring_incomplete");
  await save("scores", { ...report, results: [{ ...score, status: "unscored", firstScore: null, secondScore: null, score: null }] });
  await assertDailyState("scoring_incomplete");
  const archived = { ...original, url: original.url + "/old", publishedAt: "2026-10-01T10:00:00+08:00" };
  await save("subscriptions", { checkedAt, channels: [
    { ...channel, items: [archived] },
    { ...channel, name: "人工核对", refreshMode: "reviewed", items: [monthly] },
    { ...channel, name: "仅供阅读", tier: null, items: [original] },
  ] });
  const withoutScore = { ...score, firstScore: null, secondScore: null, score: null };
  const complete = { ...report, results: [
    { ...withoutScore, ...archived, status: "historical" },
    { ...unavailable, reviewNote: true },
    { ...withoutScore, status: "unscored", tier: null, threshold: null },
  ] };
  await save("scores", complete);
  await assertDailyState("complete");

  const interrupted = { observedAt: "2026-11-07T10:03:00+08:00", batchCheckedAt: null, scoredAt: null,
    state: "source_interrupted", scoringComplete: false, channels: 0, readChannels: 0, failedChannels: 0,
    pendingScores: 0, selected: null, interrupted: "collection" };
  await save("update-history", { version: 1, days: [{ day: "2026-11-07", latest: interrupted, lastComplete: null, lastIssue: interrupted }] });
  await assertDailyState("source_incomplete");
  await save("scores", { ...complete, scoredAt: now.toISOString() });
  await assertDailyState("complete");
  assert.deepEqual(await localReportResponse(path, "weekly", "latest-page", now), { index: [], report: null });
});

test("platform desks keep overlapping and historical reports available only under their real source columns", async t => {
  const { path, save } = await fixture(t);
  const prefix = "亿邦动力 · 未来零售 · ";
  const channels = ["京东","抖音"].map(platform => ({ ...channel, source: "亿邦动力", name: prefix+platform, items:[original] }));
  await save("subscriptions", {checkedAt, channels:[...channels,{...channel, items:[monthly]}]});
  const page = await retailDesks(path, "抖音", "1");
  assert.equal(page?.total, 1);
  assert.equal(page?.filtered, 1);
  assert.equal(page?.items[0]?.excerpt, original.excerpt);
  assert.deepEqual(page?.byStatus, {unscored: 1});
  assert.deepEqual(page?.items[0]?.platforms, ["京东", "抖音"]);
  assert.equal(await retailDesks(path, "无此栏目", "1"), null);
  assert.ok(!("modelInput" in page!.items[0]!));
});

test("retail date filters use the original Beijing date and distinguish publisher columns from flash headlines", async t => {
  const {path, save} = await fixture(t);
  const now = new Date(checkedAt);
  const today = {...original, title: "京东发布商家功能", publishedAt: "2026-11-06T16:00:00Z"};
  const previous = {...original, url: "https://news.example/2", title: "新门店", publishedAt: null, publicationDay: "2026-11-01"};
  const old = {...original, url: "https://news.example/3", publishedAt: "2026-10-31T15:59:59Z"};
  const future = {...original, url: "https://news.example/4", publishedAt: "2026-11-07T12:00:00+08:00"};
  const flash = {...original, url: "https://news.example/5", title: "海外商家调整备货"};
  const undated = {...original, url:"https://news.example/undated", publishedAt:null};
  const retail = (name: string) => ({...channel, lastSuccessAt:checkedAt, source:"亿邦动力", name:"亿邦动力 · 未来零售 · "+name, items:[today,previous,old,future,undated]});
  await save("subscriptions", {checkedAt, channels:[retail("抖音"),retail("京东"),{...channel, lastSuccessAt:checkedAt, source:"亿邦动力", name:"亿邦动力 · 电商快讯", items:[today,flash]}]});
  const news = await retailDesks(path,"","1",now,"today");
  assert.deepEqual(news?.periods, {all:5,today:1,week:2});
  const week = await retailDesks(path,"","1",now,"week");
  assert.deepEqual(week?.items.map(a=>a.url).sort(), [today.url,previous.url].sort());
  assert.deepEqual(week?.platforms.map(p=>p.count), [2,2]);
  assert.deepEqual(news?.platforms.map(p=>p.count), [1,1]);
  assert.deepEqual(news?.items.map(a=>a.url),[today.url]);
  assert.equal(news?.platforms[0]?.latestDay,"2026-11-07");
  const byName = await retailDesks(path,"京东","1",now,"today","flash");
  assert.deepEqual(byName?.items.map(a=>a.url),[today.url]);
  assert.deepEqual(byName?.items[0]?.platforms,["京东"]);
  assert.equal((await retailDesks(path,"抖音","1",now,"all","flash"))?.filtered,0);
  assert.deepEqual((await nativeTimeline(path,{},now)).coverage?.retail,
    {unique:5,today:1,week:2,ok:true,checkedToday:true,platforms:news!.platforms.map(p=>p.name),
      platformWeek:{"抖音":2,"京东":2},flash:{count:2,today:2,ok:true,checkedToday:true}});
  const tomorrow = new Date("2026-11-07T16:00:00Z");
  const cached = (await nativeTimeline(path,{},tomorrow)).coverage!;
  assert.equal(cached.checkedToday,0);
  assert.equal(cached.retail?.checkedToday,false);
  assert.equal(cached.retail?.flash?.checkedToday,false);
  assert.equal((await retailDesks(path,"京东","1",tomorrow,"week"))?.checkedToday,false);
  assert.equal((await retailDesks(path,"","1",tomorrow,"today","flash"))?.checkedToday,false);
  assert.deepEqual((await nativeTimeline(path,{},now)).cards,[]);
  await save("subscriptions", {checkedAt, channels:[retail("抖音"), {...retail("京东"),status:"error"}]});
  const interrupted = (await nativeTimeline(path,{},now)).coverage?.retail;
  assert.equal(interrupted?.ok,false);
  assert.equal(interrupted?.week,undefined);
  await save("subscriptions", {checkedAt, channels:[]});
  assert.equal((await nativeTimeline(path,{},now)).coverage?.retail,undefined);
  const reason = "两轮均达到本栏入选线。";
  await save("subscriptions", {checkedAt, channels:[{...retail("京东"), items:[today]},
    {...channel, source:"亿邦动力", name:"亿邦动力 · 电商快讯", items:[today]}]});
  await save("scores", {...report, results:[{...score,...today,source:"亿邦动力",reason}]});
  const scored = (await retailDesks(path,"京东","1",now,"today","flash"))!.items[0]!;
  assert.equal(scored.selectionNote, reason);
  assert.equal(scored.selectedItemId, localArticleId(today.url));
  assert.ok(await nativeDetail(path, scored.selectedItemId!, now));
  const video = {...today, title:"视频号和京东发布商家功能"};
  const videoFlash = {...flash, title:"视频号相关快讯"};
  const unknown = {...old, title:"没有平台名称的稿件"};
  await save("subscriptions", {checkedAt, channels:[
    {...retail("京东"), items:[video]}, {...retail("视频号"),items:[]},
    {...retail("其他来源"),source:"其他",items:[{...today,url:"https://news.example/other",title:"视频号工具"}]},
    {...retail("总栏"),name:"亿邦动力 · 未来零售总栏",items:[video,videoFlash,unknown]},
    {...retail("每日"),name:"亿邦动力 · 每日精选",items:[video]},
    {...retail("快讯"),name:"亿邦动力 · 电商快讯",items:[videoFlash]},
  ]});
  const related = await retailDesks(path,"视频号","1",now,"week","related","商家");
  assert.deepEqual(related?.items.map(a=>[a.url,a.platforms]), [[video.url,["视频号"]]]);
  assert.deepEqual(related?.platforms.map(p=>p.count), [0,1]);
  assert.equal((await retailDesks(path,"京东","1",now,"week","related"))?.filtered,0);
});

test("retail keyword searches include historical and unselected titles and excerpts without publishing them", async t => {
  const {path, save} = await fixture(t);
  const now = new Date(checkedAt);
  const older = {...original, title:"海澜之家一周动向", publishedAt:"2026-11-05T10:00:00+08:00", excerpt:"线上销售增长，门店净增216家。"};
  const rebates = Array.from({length:26}, (_, index) => ({...original, url:`https://news.example/rebates/${index}`,
    title:`巨量引擎广告调整 ${index}`, excerpt:"取消代理商返点，商家可核对AI投放方案。"}));
  const retail = (platform: string, items: unknown[]) => ({...channel,source:"亿邦动力",name:"亿邦动力 · 未来零售 · "+platform,items});
  await save("subscriptions", {checkedAt,channels:[retail("抖音",[older,...rebates]),retail("京东",[older]),
    {...channel,source:"亿邦动力",name:"亿邦动力 · 电商快讯",items:[rebates[0]]}]});
  const match = (await retailDesks(path,"抖音","1",now,"all","retail"," 海澜之家 门店 "))!;
  assert.equal(match.query,"海澜之家 门店");
  assert.deepEqual(match.items.map(row=>row.url),[older.url]);
  assert.equal(match.filtered,1);
  assert.deepEqual(match.periods,{all:1,today:0,week:1});
  const noneToday = (await retailDesks(path,"抖音","1",now,"today","retail","海澜之家"))!;
  assert.equal(noneToday.filtered,0);
  assert.equal(noneToday.periods.all,1,"clearing only the date still finds the historical source");
  const second = (await retailDesks(path,"抖音","2",now,"today","retail"," 巨量引擎 返点 ＡＩ "))!;
  assert.equal(second.filtered,26);
  assert.equal(second.pages,2);
  assert.equal(second.page,2);
  assert.equal(second.items.length,1);
  assert.equal((await retailDesks(path,"京东","2",now,"all","retail","返点"))?.filtered,0);
  assert.equal((await retailDesks(path,"抖音","2",now,"all","flash","返点"))?.filtered,1);
  assert.equal((await retailDesks(path,"","1",now,"all","retail","！！！"))?.filtered,0);
  assert.equal((await retailDesks(path,"","1",now,"all","retail","未出现的词"))?.filtered,0);
  assert.equal((await retailDesks(path,"","1",now,"all","retail","   "))?.filtered,27);
  assert.ok(second.items.every(row=>row.selectedItemId===null));
  assert.deepEqual((await nativeTimeline(path,{},now)).cards,[]);
  assert.equal(await nativeDetail(path,localArticleId(older.url),now),null);
});

test("the private merchant-tool review lists matched official evidence without changing publication or duplicate decisions", async t => {
  const { path, save } = await fixture(t);
  const item = {...original, excerpt: "Merchants can now draft merchandising rules. Rules only publish after approval."};
  const duplicate = {...item, url: item.url + "/copy"};
  const waitlist = {...item, url: item.url + "/wait", excerpt: "Merchants can now sign up to be notified when the feature launches."};
  const insufficientScore = {...item, url: item.url + "/low"};
  const old = {...item, url: item.url + "/old", publishedAt: "2025-10-01T00:00:00+08:00"};
  const items = [item, duplicate, waitlist, insufficientScore, old];
  await save("subscriptions", {checkedAt, channels: [{...channel, tier: "T1", items}]});
  await save("scores", {...report, results: items.map(i => ({...score,...i, tier: "T1", threshold: 60,
    status: i === duplicate ? "duplicate" : "no_new_value", reviewReason: "模型判断为预告", evidence: "",
    ...(i === insufficientScore && {firstScore: 41, secondScore: 45, score: 43}),
  }))});
  const view = await localReaderView(path, {status: "tool-review"});
  assert.equal(view.toolReviewCount, 1);
  assert.deepEqual(view.rows.map(r => [r.url, r.modelReviewReason, r.toolReviewQuote]),
    [[item.url,"模型判断为预告","Merchants can now draft merchandising rules."]]);
  assert.equal(view.totals.selected, 0);
  assert.equal(await nativeDetail(path, localArticleId(item.url), new Date(checkedAt)), null);
  const changed = {...item, excerpt: "The publisher withdrew the notice."};
  await save("subscriptions", {checkedAt, channels: [{...channel, tier: "T1", items:[changed,...items.slice(1)]}]});
  assert.equal((await localReaderView(path, {status:"tool-review"})).filteredCount, 0);
});

test("a historical retail report links both ways to a separately verified effective rule without becoming news", async t => {
  const { path, save } = await fixture(t);
  const older = { ...original, url:"https://m.ebrun.com/1234.html", publishedAt:"2026-11-03T01:00:00Z", updatedAt:null };
  const rule = { ...original, url:"https://merchant.example/rule", publishedAt:null, updatedAt:null, publicationDay:"2026-10-31",
    officialEvent:{phase:"effective",eventDay:"2026-11-07",effectiveDay:"2026-11-07",checkedAt,summary:"新规已生效",relatedUrls:[older.url]} };
  await save("subscriptions",{checkedAt,channels:[
    {...channel,source:"拼多多",name:"官方",tier:"T1",refreshMode:"verified",items:[rule]},
    {...channel,source:"亿邦动力",name:"亿邦动力 · 未来零售 · 拼多多",items:[older]},
  ]});
  await save("scores",{...report,results:[
    {...score,...rule,source:"拼多多",tier:"T1",threshold:60},
    {...score,...older,source:"亿邦动力",status:"historical",firstScore:null,secondScore:null,score:null},
  ]});
  const now = new Date(checkedAt);
  const desk = await retailDesks(path, "拼多多", "1", now);
  assert.deepEqual(desk?.officialNews.map(r => r.id), [localArticleId(rule.url)]);
  assert.deepEqual((await retailDesks(path, "", "1", now))?.officialNews, []);
  assert.deepEqual(desk?.byStatus, {historical: 1});
  assert.equal(desk?.items[0]?.relatedItemId, localArticleId(rule.url));
  assert.deepEqual((await nativeDetail(path,localArticleId(rule.url),now))?.officialEvidence?.reports.map(r=>r.url),[older.url]);
  assert.deepEqual((await nativeTimeline(path,{},now)).cards.map(c=>c.item.id),[localArticleId(rule.url)]);

  await retainLocalEditions(path, now);
  const next = new Date("2026-11-07T10:30:00+08:00");
  const recent = {...original, url: "https://m.ebrun.com/latest.html", publishedAt: next.toISOString()};
  const deskChannel = {...channel, source:"亿邦动力", name:"亿邦动力 · 未来零售 · 拼多多", items:[older,recent]};
  const sourceChannel = {...channel, source:"拼多多", name:"官方", tier:"T1", refreshMode:"verified", items:[rule]};
  const update = (official: typeof sourceChannel) =>
    save("subscriptions", {checkedAt:next.toISOString(), channels:[official,deskChannel]});
  await update(sourceChannel);
  const pending = await retailDesks(path, "拼多多", "1", next);
  assert.equal(pending?.scoreState, "pending");
  assert.deepEqual(pending?.officialNews, desk?.officialNews);
  assert.deepEqual(pending?.byStatus, {historical:1, unscored:1});
  assert.equal(pending?.items.find(r => r.url === older.url)?.relatedItemId, localArticleId(rule.url));
  assert.equal((await localReaderView(path, {status:"unscored"})).filteredCount, 3);

  for (const unavailable of [
    {...sourceChannel, items:[{...rule, excerpt:"平台已修订这条规则。"}]},
    {...sourceChannel, items:[]},
    {...sourceChannel, status:"error"},
  ]) {
    await update(unavailable);
    const changed = await retailDesks(path, "拼多多", "1", next);
    assert.deepEqual(changed?.officialNews, []);
    assert.equal(changed?.items.find(r => r.url === older.url)?.relatedItemId, null);
  }
  await update(sourceChannel);
  const aged = await retailDesks(path, "拼多多", "1", new Date("2026-11-10T00:00:00+08:00"));
  assert.deepEqual(aged?.officialNews, []);
  assert.equal(aged?.items.find(r => r.url === older.url)?.relatedItemId, null);
  const withdrawnAt = "2026-11-07T10:15:00+08:00";
  await save("scores", {...report, checkedAt:withdrawnAt, scoredAt:withdrawnAt, results:[
    {...score, ...rule, source:"拼多多", tier:"T1", threshold:60, status:"needs_review", evidence:""},
  ]});
  const withdrawn = await retailDesks(path, "拼多多", "1", next);
  assert.deepEqual(withdrawn?.officialNews, []);
  assert.equal(withdrawn?.items.find(r => r.url === older.url)?.relatedItemId, null);
});

test("undated platform notes stay available in admin only", async t => {
  const { path, save } = await fixture(t);
  const note = { title: "保证金公示", url: "https://example.test/rule", excerpt: "预计月底生效。", dates: [
    { day: "2026-11-13", kind: "预计生效", action: "查看官网" }] };
  await save("subscriptions", { checkedAt, channels: [{ ...channel, source: "京东", refreshMode: "reviewed", items: [note] }] });
  assert.equal((await localReaderView(path, {})).rows[0]!.title, note.title);
  assert.deepEqual((await nativeTimeline(path, {})).cards, []);
  assert.equal((await nativePool(path, { category: "platform-rules", source: "京东" })).total, 0);
  assert.equal(await nativeDetail(path, localArticleId(note.url)), null);
});

test("a correction withdraws a cached selection and annotates immutable historical citations", async t => {
  const { path, save } = await fixture(t);
  const url = "https://www.chwang.com/news/211847717446";
  const roundUrl = "https://www.ebrun.com/20261106/718507.shtml";
  const unavailable = "https://edu.kwaixiaodian.com/rule/web/detail?id=ekzKQdMPKB";
  const held = { ...original, url, title: "财报观察", excerpt: "误读：商家费用接近商品售价。" };
  const roundup = { ...original, url: roundUrl, title: "行业早报", excerpt: "保留的另一项业务事实，亚马逊费用占自营96.6%。" };
  const missingRule = { ...original, url: unavailable, title: "一度可见的公告", excerpt: "保留在此前读取中的费率日期。" };
  const records = [held, roundup, missingRule];
  await save("subscriptions", { checkedAt, channels: [{ ...channel, items: records }] });
  await save("scores", { ...report, results: records.map(it => ({ ...score, ...it })) });
  const cite = (row: typeof held) => ({ url: row.url, title: row.title, summary: row.excerpt, source: channel.source,
    firstParty: false, publishedAt: null });
  const oldEdition = { key: "2026-11-06", recordedAt: checkedAt, selected: [cite(held), cite(missingRule)], reading: [cite(roundup)] };
  await mkdir(join(path, "daily-editions"));
  await save("daily-editions/2026-11-06", oldEdition);
  const persisted = await readFile(join(path, "daily-editions/2026-11-06.json"), "utf8");
  assert.equal(await nativeDetail(path, localArticleId(url)), null);
  const admin = (await localReaderView(path, {})).rows.find(row => row.url === url)!;
  assert.ok(admin.correction?.held);
  assert.doesNotMatch(admin.excerpt, /误读：/);
  assert.equal(await nativeDetail(path, localArticleId(unavailable)), null);
  const rule = (await localReaderView(path, {})).rows.find(row => row.url === unavailable)!;
  assert.match(rule.correction?.note ?? "", /地址显示规则不存在.*当前有效版本/);
  assert.equal(rule.status, "needs_review");
  assert.doesNotMatch(rule.excerpt, /此前读取中的费率日期/);
  assert.deepEqual((await nativeTimeline(path, {})).cards, []);
  assert.equal(await localReportResponse(path, "daily", "2026-11-06"), null);
  assert.equal(await readFile(join(path, "daily-editions/2026-11-06.json"), "utf8"), persisted);
});

test("one decision per original retains all columns, precision, both scores and filtered results", async t => {
  const { path } = await fixture(t);
  const view = await localReaderView(path, {});
  assert.deepEqual(view.totals, { sources: 1, channels: 2, articles: 2, scored: 1, selected: 1 });
  assert.deepEqual(view.channels.map(c => c.count), [2, 1]);
  assert.equal(view.channels[1].lastSuccessAt, checkedAt);
  assert.equal(view.channels[1].sourcePage, null);
  assert.equal(view.rows[0].firstScore, 82);
  assert.equal(view.rows[0].secondScore, 85);
  assert.equal(view.rows[0].score, 83);
  assert.equal(view.rows[0].evidence, score.evidence);
  assert.equal(view.rows[0].publishedAt, checkedAt);
  assert.equal(view.rows[0].updatedAt, checkedAt);
  assert.deepEqual(view.rows[0].channels, ["行业新闻", "费用"]);
  assert.equal(view.rows[1].publicationMonth, "2026-11");
  assert.equal(view.rows[1].publishedAt, null);
  assert.doesNotMatch(JSON.stringify(view), /javascript:|password|PRIVATE_PROMPT/);
  assert.deepEqual((await localReaderView(path, { channel: "费用", q: "费用", status: "scored" })).rows, [view.rows[0]]);
  assert.equal((await localReaderView(path, { channel: "费用", status: "historical" })).filteredCount, 0);
});

test("new, stale, partial and unreadable files never mix old scores with the current originals", async t => {
  const { path, save } = await fixture(t);
  for (const partial of [{ ...report, checkedAt: "yesterday" }, { ...report, stage: "scoring" }]) {
    await save("scores", partial);
    const view = await localReaderView(path, {});
    assert.equal(view.scoreState, "pending");
    assert.equal(view.totals.scored, 0);
    assert.equal(view.modelId, null);
    assert.equal(view.totals.articles, 2);
  }
  for (const broken of [{ ...report, results: [score, score] }, { ...report, results: [{ ...score, title: "旧标题" }, unavailable] }, { ...report, results: [{ ...score, excerpt: "" }, unavailable] }, { ...report, results: [score, { ...unavailable, publicationMonth: "2026-10" }] }, { ...report, results: [{ ...score, score: 0 }, unavailable] }, {}]) {
    await save("scores", broken);
    const view = await localReaderView(path, {});
    assert.equal(view.scoreState, "unavailable");
    assert.equal(view.totals.selected, 0);
  }
  await rm(join(path, "scores.json"));
  assert.equal((await localReaderView(path, {})).scoreState, "pending");
  await save("scores", report);
  assert.equal((await localReaderView(path, {})).totals.selected, 1);
  await writeFile(join(path, "subscriptions.json"), "invalid");
  assert.equal((await localReaderView(path, {})).totals.articles, 0);
  await rm(join(path, "subscriptions.json"));
  assert.match((await localReaderView(path, {})).notice!, /尚未生成/);
});

test("only the material chosen by the scorer can supply a decision across columns", async t => {
  const { path, save } = await fixture(t);
  const short = { ...original, excerpt: "短" };
  const long = { ...original, excerpt: "费用已调整" };
  const first = { ...channel, name: "栏目一", items: [short] };
  const second = { ...channel, name: "栏目二", items: [long] };
  const show = async (channels: typeof first[], result: typeof score) => {
    await save("subscriptions", { checkedAt, channels });
    await save("scores", { ...report, results: [result] });
    return localReaderView(path, {});
  };
  const shortScore = { ...score, excerpt: short.excerpt };
  const longScore = { ...score, excerpt: long.excerpt };
  assert.equal((await show([first, second], shortScore)).scoreState, "unavailable");
  assert.equal((await show([first, second], longScore)).scoreState, "complete");
  const offline = { ...second, status: "error" };
  assert.equal((await show([first, offline], longScore)).scoreState, "unavailable");
  assert.equal((await show([first, offline], shortScore)).scoreState, "complete");
  assert.equal((await show([first], { ...shortScore, feedActive: false })).scoreState, "unavailable");
  assert.equal((await show([{ ...first, tier: "T1" }, { ...first, name: "另一个栏目" }], shortScore)).scoreState, "unavailable");
  assert.equal((await show([{ ...first, tier: "T1" }], { ...shortScore, tier: "T1", threshold: 60 })).scoreState, "complete");
});

test("paging keeps ranked and unscored items reachable and respects all filters", async t => {
  const { path, save } = await fixture(t);
  const items = Array.from({ length: 27 }, (_, i) => ({ title: "更新 " + i, url: "https://news.example/" + i }));
  await save("subscriptions", { checkedAt, channels: [{ ...channel, items }] });
  await rm(join(path, "scores.json"));
  const first = await localReaderView(path, { page: "0" });
  const last = await localReaderView(path, { page: "99", status: "unscored" });
  assert.equal(first.page, 1);
  assert.equal(last.page, 2);
  assert.equal(first.rows.length, 25);
  assert.equal(last.rows.length, 2);
  assert.equal(new Set([...first.rows, ...last.rows].map(row => row.url)).size, 27);
});

test("native reader cards keep their selection, original, tags and precise source dates across lists and detail", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(checkedAt) });
  const { path, save } = await fixture(t);
  const real = { ...original, title: "亚马逊商家费用更新" };
  const market = { ...channel, name: "出海网 · 亚马逊卖家动态（跨境）", items: [real] };
  const other = { ...channel, name: "微信支付 · 商户文档月度更新", tier: "T1", items: [monthly] };
  await save("subscriptions", { checkedAt, channels: [market, other] });
  await save("scores", { ...report, results: [{ ...score, title: real.title }, { ...unavailable, tier: "T1" }] });
  const timeline = await nativeTimeline(path, { category: "cross-border", tag: "Amazon" });
  assert.equal(timeline.cards.length, 1);
  const { item } = timeline.cards[0];
  assert.equal(item.selected, true);
  assert.equal(item.firstScore, 82);
  assert.equal(item.score, 83);
  assert.equal(item.category, "cross-border");
  assert.equal(item.publishedAt, checkedAt);
  assert.equal(item.readerDate, "更新于 2026-11-07 10:00");
  assert.equal(item.readerDay, "2026-11-07");
  assert.equal((await nativeTimeline(path, { channel: "x" })).cards.length, 0);
  const detail = await nativeDetail(path, item.id);
  assert.equal(detail?.links.original, real.url);
  assert.equal(detail?.readingMode, "summary-only");
  assert.equal(detail?.body, null);
  assert.equal(await nativeDetail(path, "gone"), null);
  assert.equal((await nativePool(path, { q: "费用", tab: "relevance" })).items[0].id, item.id);
  assert.equal((await nativePool(path, { q: "亚马逊费用", tab: "relevance" })).items[0]?.id, item.id);
  assert.equal((await nativePool(path, { q: "亚马逊 月球" })).total, 0);
  assert.equal((await nativePool(path, { q: real.url })).items[0]?.id, item.id);
  assert.equal((await nativePool(path, { source: real.title, status: "selected" })).total, 0);
  assert.equal((await nativePool(path, { column: other.name, status: "selected" })).total, 0);
  assert.equal((await nativePool(path, { status: "scored", sort: "score" })).items[0].id, item.id);
  const docs = await nativePool(path, { channel: "firstParty" }, new Date(checkedAt));
  assert.equal(docs.total, 0);
  assert.equal(docs.todayCount, 0);
  assert.deepEqual(docs.items, []);
  assert.deepEqual(await nativeAvailability(path, [item.id, "lr-gone"]), {
    [item.id]: { status: "summary-only", sourceName: market.source, currentArticle: { title: item.title, summary: item.summary, publishedAt: item.publishedAt } }, "lr-gone": { status: "unavailable" },
  });
  await rm(join(path, "scores.json"));
  assert.equal((await nativeTimeline(path, {})).cards.length, 0);
  assert.equal((await nativePool(path, {})).total, 0);
});

test("native chronological paging and cursors neither duplicate cards nor blend changed selections", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(checkedAt) });
  const { path, save } = await fixture(t);
  const items = Array.from({ length: 43 }, (_, i) => ({ ...original, url: `https://news.example/a${i}` }));
  await save("subscriptions", { checkedAt, channels: [{ ...channel, items }] });
  await save("scores", { ...report, results: items.map(item => ({ ...score, url: item.url })) });
  const first = await nativeTimeline(path, {limit: "25"});
  const next = await nativeTimeline(path, {limit: "25", cursor: first.nextCursor!});
  assert.equal(next.nextCursor, null);
  assert.equal(new Set([...first.cards, ...next.cards].map(c => c.item.id)).size, 43);
  await assert.rejects(nativeTimeline(path, {channel: "x", cursor: first.nextCursor!}));
  const p1 = await nativePool(path, {}), p2 = await nativePool(path, {page:"2"});
  assert.equal(p1.pageCount, 2);
  assert.equal(new Set([...p1.items, ...p2.items].map(row => row.id)).size, 43);
  assert.equal((await nativeDetail(path, localArticleId(items[0].url)))?.links.original, items[0].url);
});

test("the server-only reader route rejects missing/wrong tokens and non-loopback peers without publishing an API path", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(checkedAt) });
  const { path } = await fixture(t);
  const env = { AIHOT_ENVIRONMENT: "local-demo", API_HOST: "127.0.0.1", ECHO_LOCAL_READER_DIR: path, ECHO_LOCAL_FRONT_TOKEN: "local-preview-secret" };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  assert.equal(isApiOwned("/internal/local-front/timeline"), false);
  try {
    for (const [change, header, peer, code] of [
      [{}, env.ECHO_LOCAL_FRONT_TOKEN, "127.0.0.1", 200],
      [{}, "wrong-token", "127.0.0.1", 404],
      [{}, "", "127.0.0.1", 404],
      [{}, env.ECHO_LOCAL_FRONT_TOKEN, "192.0.2.5", 404],
      [{ ECHO_LOCAL_FRONT_TOKEN: "" }, "", "127.0.0.1", 404],
      [{ AIHOT_ENVIRONMENT: "production" }, env.ECHO_LOCAL_FRONT_TOKEN, "127.0.0.1", 404],
      [{ API_HOST: "0.0.0.0" }, env.ECHO_LOCAL_FRONT_TOKEN, "127.0.0.1", 404],
      [{ ECHO_LOCAL_READER_DIR: "." }, env.ECHO_LOCAL_FRONT_TOKEN, "127.0.0.1", 404],
    ] as const) {
      Object.assign(process.env, env, change);
      const app = Fastify();
      try {
        module.http!(app);
        const headers = { ...(header ? { "x-echo-local-front": header } : {}), "x-forwarded-for": "127.0.0.1" };
        const res = await app.inject({ url: "/internal/local-front/pool", remoteAddress: peer, headers });
        const directory = await app.inject({ url: "/internal/local-front/topics", remoteAddress: peer, headers });
        assert.equal(res.statusCode, code);
        assert.equal(directory.statusCode, code);
        if (code === 200) {
          assert.ok(directory.json().topics.some((topic: {slug: string; total: number}) => topic.slug === "temu" && topic.total === 0));
          assert.equal(res.json().total, 1);
          assert.equal(res.headers["cache-control"], "private, no-store");
          assert.doesNotMatch(res.body, /local-preview-secret/);
        } else assert.doesNotMatch(res.body, /商家费用更新|local-preview-secret/);
        const history = await app.inject({url: "/internal/local-front/reports/daily/updates", remoteAddress: peer,
          headers: header ? {"x-echo-local-front": header} : {}});
        assert.equal(history.statusCode, code);
        if (code === 200) {
          assert.equal(history.json().days.length, 14);
          assert.equal(history.headers["cache-control"], "private, no-store");
        }
        const originals = await app.inject({url: "/internal/local-front/retail-desks?q="+encodeURIComponent("截图关键词"), remoteAddress: peer,
          headers: header ? {"x-echo-local-front": header} : {}});
        assert.equal(originals.statusCode, code);
        if (code === 200) assert.equal(originals.json().query,"截图关键词");
        const issuerIndex = await app.inject({url:"/internal/local-front/platform-originals?kind=rules", remoteAddress:peer,
          headers:header ? {"x-echo-local-front":header} : {}});
        assert.equal(issuerIndex.statusCode,code);
        if (code === 200) assert.equal(issuerIndex.headers["cache-control"],"private, no-store");
      } finally {
        await app.close();
      }
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("the API exists only in the private loopback demo and requires an admin session", async () => {
  const env = { AIHOT_ENVIRONMENT: "local-demo", API_HOST: "127.0.0.1", ECHO_LOCAL_READER_DIR: "/unused" };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  try {
    for (const [changes, expected] of [
      [{}, 401], [{ AIHOT_ENVIRONMENT: "production" }, 404], [{ API_HOST: "0.0.0.0" }, 404], [{ ECHO_LOCAL_READER_DIR: "" }, 404],
    ] as const) {
      Object.assign(process.env, env, changes);
      const app = Fastify();
      try {
        module.http!(app);
        const res = await app.inject("/api/admin/local-reader");
        assert.equal(res.statusCode, expected);
        if (expected === 401) assert.equal(res.headers["cache-control"], "no-store");
      } finally {
        await app.close();
      }
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("topic cards, counts and archives contain only verified selections", async t => {
  const { path, save } = await fixture(t);
  const one = { ...original, title: "亚马逊上调卖家费用", publishedAt: checkedAt };
  const old = { url: "https://archive.example/old", title: "Amazon 商家服务", publishedAt: "2025-11-01T00:00:00Z", excerpt: "有来源的旧资料。" };
  const incidental = { url: "https://archive.example/other", title: "阿里巴巴发布公告", excerpt: "提及京东、天猫与亚马逊。" };
  const future = { ...one, title: "亚马逊拟调整卖家费用", url: "https://archive.example/later", publishedAt: "2026-11-08T00:00:00+08:00" };
  const unverified = { ...one, url: "https://archive.example/unconfirmed" };
  const rows = [one, old, incidental, future, unverified];
  const now = new Date(checkedAt);
  await save("subscriptions", { checkedAt, channels: [{ ...channel, name: "京东、拼多多", items: rows }] });
  await save("scores", { ...report, results: [
    ...[one, future, unverified].map(it => ({ ...score, ...it, confirmedOccurrence: it !== unverified })),
    { ...unavailable, ...old, publicationMonth: null, status: "historical" },
    { ...unavailable, ...incidental, publicationMonth: null },
  ] });
  const directory = await nativeTopics(path, now);
  assert.deepEqual(directory.topics.filter(t => t.total > 0).map(t => t.slug), ["amazon", "platform-rules"]);
  const amazon = directory.topics.find(t => t.slug === "amazon")!;
  assert.equal(amazon.total, 1);
  assert.equal(amazon.latest?.title, one.title);
  const first = (await nativeTopic(path, amazon.slug, 1, now))!;
  assert.equal(first.topic.poolTotal, 1);
  assert.deepEqual(first.items.map(it => it.id), [localArticleId(one.url)]);
  assert.deepEqual(articleTopics((await localReaderView(path, { q: incidental.title })).rows[0]!, now), []);
  assert.equal(await nativeTopic(path, "amazon", 2, now), null);
  assert.equal(await nativeTopic(path, "unknown", 1, now), null);
  assert.equal((await nativeTopic(path, "temu", 1, now))!.items.length, 0);
  await save("scores", { ...report, stage: "pending" });
  assert.deepEqual((await nativeTopics(path, now)).topics.filter(t => t.total > 0), []);
  assert.equal((await nativeTopic(path, "amazon", 1, now))!.topic.poolTotal, 0);
});

test("the personal topic directory exposes verified milestones and practice even with no news selections", async t => {
  const { path } = await fixture(t);
  const now = new Date("2026-11-24T03:30:00Z");
  const { topics } = await nativeTopics(path, now, ["easySales · Temu"]);
  for (const slug of ["weixin-store", "taobao-tmall", "douyin", "jd", "temu", "ai-commerce"]) {
    const topic = topics.find(t => t.slug === slug);
    assert.ok(topic, `expected ${slug} in the directory`);
    assert.equal(topic.total, 0);
    assert.equal(topic.recent, 0);
    assert.equal(topic.latest, null);
    assert.equal((await nativeTopic(path, slug, 1, now))!.items.length, 0);
  }
  assert.ok(!topics.some(t => t.slug === "platform-rules"));
});

test("a rule verified later cannot move an earlier effective day ahead of today's news across pages", async t => {
  const { path, save } = await fixture(t);
  const items = ["2026-11-06", "2026-11-07"].map((day, i) => ({
    url: `https://shop.example/rule-${i}`, title: `平台规则 ${i}`, publishedAt: null, publicationDay: "2026-10-31", excerpt: "规则已正式生效。",
    officialEvent: { phase: "effective", eventDay: day, effectiveDay: day, summary: "规则已正式生效。", relatedUrls: [],
      checkedAt: i === 0 ? checkedAt : "2026-11-07T09:30:00+08:00" },
  }));
  await save("subscriptions", { checkedAt, channels: [{ ...channel, tier: "T1", refreshMode: "verified", items }] });
  await save("scores", { ...report, results: items.map(item => ({ ...score, ...item, tier: "T1", threshold: 60, evidence: item.excerpt })) });
  const now = new Date(checkedAt);
  const head = await nativeTimeline(path, { limit: "1" }, now);
  assert.equal(head.cards[0]?.item.readerDay, "2026-11-07");
  assert.ok(head.nextCursor);
  const tail = await nativeTimeline(path, { limit: "1", cursor: head.nextCursor }, now);
  assert.equal(tail.cards[0]?.item.readerDay, "2026-11-06");
});

test("an effective rule joins the open edition at verification, an announced fee keeps its source time, and linked copies have no separate card", async t => {
  const { path, save } = await fixture(t);
  const now = new Date(checkedAt);
  const related = { ...original, url: "https://news.example/fee-copy" };
  const effect = { title: "买手新规已生效", url: "https://shop.example/rule", publishedAt: null, publicationDay: "2026-10-31",
    excerpt: "New requirements take effect on November 7.", officialEvent: {
      phase: "effective", eventDay: "2026-11-07", effectiveDay: "2026-11-07", checkedAt, summary: "买手的新要求今天生效。", relatedUrls: [],
    } };
  const fee = { ...effect, title: "平台正式公布履约费调整", url: "https://shop.example/fees", publishedAt: "2026-11-05T17:00:00Z",
    publicationDay: undefined, excerpt: "Most changes will take effect on January 15.", officialEvent: {
      phase: "announced", eventDay: "2026-11-06", effectiveDay: "2027-01-15", checkedAt, summary: "平台已公布费用变更，主要调整在一月实施。", relatedUrls: [related.url],
    } };
  const official = { ...channel, tier: "T1", category: "platform-rules", refreshMode: "verified", items: [effect, fee] };
  await save("subscriptions", { checkedAt, channels: [
    { ...channel, tier: "T1", refreshMode: "reviewed", items: [{ ...effect, excerpt: "手动记录。".repeat(40) }] },
    official, { ...channel, name: "行业媒体", items: [related] },
  ] });
  await save("scores", { ...report, results: [
    ...official.items.map(r => ({ ...score, ...r, tier: "T1", threshold: 60, evidence: r.excerpt })),
    { ...score, ...related, status: "duplicate", duplicateOf: fee.url },
  ] });
  const home = await nativeTimeline(path, {}, now);
  assert.deepEqual(home.cards.map(c => c.item.title), [effect.title, fee.title]);
  assert.equal((await nativeTopic(path, "platform-rules", 1, now))?.topic.recent, 2);
  assert.equal(home.cards[0]!.item.publishedAt, null);
  assert.equal(home.cards[0]!.item.readerDay, effect.officialEvent.eventDay);
  assert.match(home.cards[0]!.item.readerDate!, /生效于 2026-11-07/);
  const detail = (await nativeDetail(path, localArticleId(fee.url), now))!;
  assert.equal(detail.summary, fee.officialEvent.summary);
  assert.equal(detail.officialEvidence!.quote, fee.excerpt);
  assert.deepEqual(detail.officialEvidence!.effectiveDate, { day: "2027-01-15", phase: "announced", checkedAt });
  assert.deepEqual(detail.officialEvidence!.reports.map(r => r.url), [related.url]);
  assert.equal(await nativeDetail(path, localArticleId(related.url), now), null);
  assert.equal(await nativeDetail(path, localArticleId(effect.url), new Date(now.getTime() - 1)), null);
  await retainLocalEditions(path, now);
  const latest = async (kind: string, at = now) => (await localReportResponse(path, kind, "latest-page", at)) as ReportLatestPage;
  const daily = await latest("daily");
  assert.equal(daily.report!.key, "2026-11-06");
  assert.equal(daily.report!.lead!.leadParagraph, fee.officialEvent.summary);
  assert.deepEqual(daily.pendingSelections?.items.map(r => r.sourceUrl), [effect.url]);
  assert.equal(daily.pendingSelections?.cutoffAt, "2026-11-08T00:00:00.000Z");
  assert.equal((await latest("weekly")).pendingSelections, undefined);
  assert.equal(await localReportResponse(path, "daily", "2026-11-08", now), null);
  const closed = await latest("daily", new Date("2026-11-08T00:00:00Z"));
  assert.equal(closed.pendingSelections, undefined);
  assert.equal(closed.report!.key, "2026-11-08");
  assert.deepEqual(closed.report!.sections[0]!.items.map(r => r.sourceUrl), [effect.url]);
  const proposal = {...fee, officialEvent: {...fee.officialEvent, effectiveExpected:true}};
  await save("subscriptions", {checkedAt, channels:[{...official, items:[proposal]}]});
  await save("scores", {...report, results:[{...score,...proposal,tier:"T1",threshold:60,evidence:proposal.excerpt}]});
  const proposed = await nativeDetail(path,localArticleId(fee.url),now);
  assert.equal(proposed?.officialEvidence?.effectiveDate?.expected,true);
  assert.match((await nativeTimeline(path,{},now)).cards[0]!.item.readerDate!, /预计生效于 2027-01-15/);
  // The verified quote and its translated summary survive a source rolling off the feed.
  await save("subscriptions", { checkedAt, channels: [{ ...official, items: [] }] });
  await save("scores", { ...report, results: [] });
  const archived = (await localReportResponse(path, "daily", "2026-11-08", new Date("2026-11-08T00:00:00Z"))) as ReportDetail;
  assert.equal(archived.lead!.leadParagraph, effect.officialEvent.summary);
});

test("edition search resolves a past decision to its original report without promoting it to recent news", async t => {
  const {path,save} = await fixture(t);
  const item = {...original, title:"亚马逊美国站履约费用变更", publishedAt:"2026-11-07T07:00:00+08:00"};
  const sources = [{...channel, items:[item]}];
  const selected = {...score,...item};
  await save("subscriptions", {checkedAt, channels:sources});
  await save("scores", {...report, results:[selected]});
  await retainLocalEditions(path,new Date(checkedAt));
  assert.equal((await searchEditions(path,"亚马逊费用","1",true,new Date(checkedAt))).total,0);
  const old = new Date("2026-11-13T10:00:00+08:00");
  await save("subscriptions", {checkedAt:old.toISOString(), channels:sources});
  const rescore = (decision: object) => save("scores",{...report,checkedAt:old.toISOString(),scoredAt:old.toISOString(),results:[{...selected,...decision}]});
  await rescore({status:"historical",score:null,firstScore:null,secondScore:null});
  const result = await searchEditions(path,"亚马逊 费用","99",true,old);
  assert.equal(result.total,1);
  assert.equal(result.page,1);
  const found = result.items[0]!;
  const issue = await localReportResponse(path,"daily",found.edition,old) as ReportDetail;
  assert.equal(found.url,item.url);
  assert.equal(found.anchor,issue.sections[0]!.items[0]!.sectionAnchor);
  assert.equal(found.edition,"2026-11-07");
  assert.deepEqual((await searchEditions(path,"亚马逊费用","1",true,old)).items,result.items);
  assert.equal((await nativeTimeline(path,{},old)).cards.length,0);
  assert.equal((await searchEditions(path,"费用","1",false,new Date("2026-11-07T07:30:00+08:00"))).total,0);
  await rescore({status:"duplicate",evidence:""});
  assert.equal((await searchEditions(path,"亚马逊","1",false,old)).total,0);
});

test("editions admit only verified news before the cutoff and remove withdrawn, low-scoring and speculative citations from every report", async t => {
  const { path, save } = await fixture(t);
  const date = new Date(checkedAt);
  const elected = { ...original, publishedAt: "2026-11-07T07:59:59+08:00" };
  const next = { ...elected, title: "京东已发布费用调整公告", url: "https://news.example/cutoff", publishedAt: "2026-11-07T08:00:00+08:00" };
  const low = { ...elected, title: "未入选的消息", url: "https://news.example/low" };
  const calendar = { ...elected, title: "未来报名安排", url: "https://news.example/plan" };
  const update = (articles: typeof elected[], stamp: string, demoted = false) => Promise.all([
    save("subscriptions", { checkedAt: stamp, channels: [{ ...channel, items: articles }] }),
    save("scores", { ...report, checkedAt: stamp, scoredAt: stamp, results: articles.map(a => ({ ...score, ...a,
      confirmedOccurrence: a.url !== calendar.url,
      ...((a.url === low.url || (a.url === next.url && demoted)) && { status: "below_threshold", firstScore: 64, secondScore: 62, score: 63 }) })) }),
  ]);
  const daily = (key: string, at = date) => localReportResponse(path, "daily", key, at);
  await update([elected, next, low, calendar], checkedAt);
  const legacy = (a: typeof elected) => ({ url: a.url, title: a.title, source: channel.source, publishedAt: a.publishedAt, summary: a.excerpt, firstParty: false });
  await mkdir(join(path, "daily-editions"));
  await save("daily-editions/2026-11-07", { key: "2026-11-07", recordedAt: checkedAt,
    selected: [legacy(elected), legacy(calendar)], reading: [legacy(low)] });
  // Even before migration, legacy secondary clippings and unverified selections are private.
  assert.deepEqual(((await daily("2026-11-07")) as ReportDetail).sections.map(s => s.items.map(c => c.sourceUrl)), [[elected.url]]);
  await retainLocalEditions(path, date);
  await retainLocalEditions(path, date);
  const latest = await daily("latest-page") as ReportLatestPage;
  assert.equal(latest.report?.key, "2026-11-07");
  assert.deepEqual(latest.report?.sections.map(s => s.items.map(c => c.sourceUrl)), [[elected.url]]);
  assert.equal(await daily("2026-11-08"), null);
  for (const endpoint of ["", "months/2026-11", "navigation/2026-11-07"]) {
    assert.deepEqual(((await daily(endpoint)) as ReportIndexResponse).items.map(i => i.key), ["2026-11-07"]);
  }
  for (const kind of ["weekly", "monthly"]) {
    const paper = (await localReportResponse(path, kind, "latest-page", date) as ReportLatestPage).report!;
    assert.deepEqual(paper.localEdition?.period, { dailyKeys: ["2026-11-07"], accumulating: true });
    assert.deepEqual(paper.sections.map(s => s.items.map(i => i.sourceUrl)), [[elected.url]]);
  }
  // After cutoff an original can roll out of a healthy feed; the archive retains its score and evidence.
  const later = "2026-11-08T10:00:00+08:00";
  await update([next], later);
  await retainLocalEditions(path, new Date(later));
  const weekly = (await localReportResponse(path, "weekly", "2026-W45", new Date(later))) as ReportDetail;
  assert.deepEqual(weekly.localEdition?.period, { dailyKeys: ["2026-11-08", "2026-11-07"], accumulating: true });
  assert.deepEqual(weekly.sections[0]!.items.map(c => c.itemId), [localArticleId(next.url), null]);
  await update([next], later, true);
  assert.equal(await daily("2026-11-08", new Date(later)), null);
  await retainLocalEditions(path, new Date(later));
  await update([], later);
  assert.equal(await daily("2026-11-08", new Date(later)), null);
  assert.deepEqual(((await daily("2026-11-07", new Date(later))) as ReportDetail).sections[0]!.items.map(c => c.sourceUrl), [elected.url]);
});

test("hot ranks distinct reporting publishers and links the matching part of a digest to its article", async t => {
  const { path, save } = await fixture(t);
  const title = "淘宝天猫上线“四川好货馆”";
  const item = { url: "https://a.example/one", title, excerpt: "首批有数百款川品入馆。", publishedAt: "2026-11-06T09:00:00+08:00" };
  const digest = { url: "https://b.example/all", title: "电商早报", excerpt: "另一条无关消息；淘宝天猫上线四川好货馆，首批有数百款川品入馆", publishedAt: checkedAt };
  const other = (source: string, items: typeof item[]) => ({ ...channel, name: source, source, items });
  const snapshot = { checkedAt, channels: [
    other("新闻社", [item, { ...item, url: "https://a.example/repeat" }]),
    other("独立媒体", [digest]),
    other("转载商", [{ ...item, url: "https://c.example/copy" }]),
    other("另一转载商", [{ ...item, url: "https://d.example/credit", excerpt: "转载自新闻社，详情请见公告。" }]),
    other("第三家媒体", [{ ...item, url: "https://e.example/old", publishedAt: "2026-11-05T09:00:00+08:00" }]),
  ] };
  await save("subscriptions", snapshot);
  const results = snapshot.channels.flatMap(c => c.items.map(it => ({ ...score, ...it, source: c.source,
    confirmedOccurrence: true, evidence: it.url === digest.url ? "淘宝天猫上线四川好货馆" : it.excerpt })));
  const now = Date.parse(checkedAt);
  const decisionBatch = { ...report, results };
  await save("scores", decisionBatch);
  const board = await nativeHot(path, now);
  assert.equal(board.entries.length, 1);
  const [entry] = board.entries;
  assert.equal(entry!.sourceCount, 2);
  assert.deepEqual(entry!.sourceNames, ["新闻社", "独立媒体"]);
  const story = await nativeStory(path, entry!.story.publicId, now);
  assert.equal(story!.publicId, entry!.story.publicId);
  assert.equal(story!.timeline.find(r => r.id === localArticleId(digest.url))!.summary, "淘宝天猫上线四川好货馆");
  assert.equal(story!.status, "watching");
  const later = Date.parse("2026-11-14T10:00:00+08:00");
  assert.equal((await nativeHot(path, later)).entries.length, 0);
  assert.equal((await nativeStory(path, entry!.story.publicId, later))!.status, "settled");
  // An otherwise-selected digest cannot corroborate a different, unverified clause.
  for (const change of [
    { evidence: "另一条无关消息" },
    { confirmedOccurrence: false },
    { status: "below_threshold", firstScore: 35, secondScore: 41, score: 38 },
  ]) {
    await save("scores", { ...decisionBatch, results: results.map(r => r.url === digest.url ? { ...r, ...change } : r) });
    assert.equal((await nativeHot(path, now)).entries.length, 0);
    assert.equal(await nativeStory(path, entry!.story.publicId, now), null);
  }
});

test("a common platform and number cannot make different or contradictory announcements one event", async t => {
  const { path, save } = await fixture(t);
  const title = "亚马逊 Alexa 在日本上线，非会员月费3000日元";
  const item = { url: "https://a.example/news", title, excerpt: title + "。平台已公布定价明细。", publishedAt: checkedAt };
  const variants = [
    { url: "https://b.example/different", title: "亚马逊 Alexa 在英国上线，非会员月费3000日元" },
    { url: "https://b.example/denial", title: "传闻不实：" + title },
    { url: "https://b.example/other-product", title: "亚马逊新品在日本上线，非会员月费3000日元" },
  ].map(it => ({ ...it, publishedAt: checkedAt, excerpt: it.title + "。报道给出了详细说明。" }));
  const channels = [{ ...channel, items: [item] }, { ...channel, name: "乙社", source: "乙社", items: variants }];
  await save("subscriptions", { checkedAt, channels });
  const results = channels.flatMap(c => c.items.map(it => ({ ...score, ...it, source: c.source, confirmedOccurrence: true, evidence: it.title })));
  await save("scores", { ...report, results });
  assert.equal((await nativeHot(path, Date.parse(checkedAt))).entries.length, 0);
});

test("while a real batch is being scored only matching, still eligible published material stays visible", async t => {
  const { path, save, channels } = await fixture(t);
  await retainLocalEditions(path, new Date(checkedAt));
  const later = "2026-11-07T10:30:00+08:00";
  await save("subscriptions", {checkedAt:later, channels});
  assert.equal((await localReaderView(path,{})).scoreState,"pending");
  assert.equal((await nativeTimeline(path,{},new Date(later))).cards.length,1);
  assert.equal((await nativePool(path,{},new Date(later))).items.length,1);
  assert.equal((await nativeDetail(path, localArticleId(original.url), new Date(later)))?.title, original.title);
  const latest = await localReportResponse(path,"daily","latest-page",new Date(later)) as ReportLatestPage;
  assert.equal(latest.pendingSelections?.items[0]?.title, original.title);
  await save("subscriptions", {checkedAt:later, channels:[{...channel,items:[{...original, excerpt:"新修订的条款"}]}]});
  assert.equal((await nativeTimeline(path,{}, new Date(later))).cards.length,0);
  await save("subscriptions", {checkedAt:later, channels:channels.map(c => ({...c,status:"error"}))});
  assert.equal(await nativeDetail(path, localArticleId(original.url), new Date(later)), null);
  await save("subscriptions", {checkedAt:later, channels:[]});
  assert.equal((await nativeTimeline(path,{},new Date(later))).cards.length,0);
});

test("an interrupted refresh cannot restore an older archive after a newer rejection or duplicate", async t => {
  const {path, save, channels} = await fixture(t);
  await retainLocalEditions(path, new Date(checkedAt));
  const rescored = "2026-11-07T10:15:00+08:00";
  const refreshed = "2026-11-07T10:30:00+08:00";
  for (const decision of [
    { ...score, status: "below_threshold", firstScore: 50, secondScore: 50, score: 50 },
    { ...score, status: "duplicate", duplicateOf: "https://news.example/official" },
    { ...score, status: "failed", firstScore: null, secondScore: null, score: null },
  ]) {
    await save("subscriptions", {checkedAt: rescored, channels});
    await save("scores", {...report, checkedAt: rescored, scoredAt: rescored, results: [decision, unavailable]});
    assert.equal((await nativeTimeline(path, {}, new Date(rescored))).cards.length, 0);
    // Collection restarts before retainLocalEditions ever saw the new completed decision.
    await save("subscriptions", {checkedAt: refreshed, channels});
    assert.equal((await nativeTimeline(path, {}, new Date(refreshed))).cards.length, 0);
    assert.equal(await nativeDetail(path, localArticleId(original.url), new Date(refreshed)), null);
  }
});

test("stopped refreshes age out of the live stream and topics while the published daily remains readable", async t => {
  const {path, save} = await fixture(t);
  const title = "京东平台更新商家费用规则";
  const item = {...original, title};
  await save("subscriptions", {checkedAt, channels: [{...channel, items: [item]}]});
  await save("scores", {...report, results: [{...score, title}]});
  const started = new Date(checkedAt);
  await retainLocalEditions(path, started);
  assert.equal((await nativeTimeline(path, {}, started)).cards.length, 1);
  const topics = await nativeTopics(path, started);
  assert(topics.topics.some(topic => topic.total === 1));
  const later = new Date(+started + 96 * 3600_000);
  assert.equal((await nativeTimeline(path, {}, later)).cards.length, 0);
  assert.equal((await nativePool(path, {}, later)).total, 0);
  assert.equal((await nativeHot(path, +later)).entries.length, 0);
  assert(!(await nativeTopics(path, later)).topics.some(topic => topic.total > 0));
  const closed = await localReportResponse(path, "daily", "latest-page", later) as ReportLatestPage;
  assert.equal(closed.report?.lead?.title, title);
});

test("unchanged historical news and verified event editions stay archived while a new batch awaits scores", async t => {
  const {path, save} = await fixture(t);
  const news = {...original, publishedAt:"2026-11-06T09:00:00+08:00"};
  const rule = {...original, url:"https://official.example/effective", title:"规则已生效", publishedAt:null,
    publicationDay:"2026-10-01", updatedAt:null, officialEvent:{phase:"effective", eventDay:"2026-11-07",
      effectiveDay:"2026-11-07", checkedAt, summary:"新规则正式生效。", relatedUrls:[]}};
  const channels = [{...channel, items:[news]}, {...channel, name:"官方规则", source:"平台规则中心", tier:"T1", refreshMode:"verified", items:[rule]}];
  const results = [{...score, ...news}, {...score, ...rule, source:"平台规则中心", tier:"T1", threshold:60}];
  await save("subscriptions", {checkedAt, channels});
  await save("scores", {...report, results});
  await retainLocalEditions(path, new Date(checkedAt));
  const completed = "2026-11-11T10:00:00+08:00";
  const pending = "2026-11-11T11:00:00+08:00";
  const historical = results.map(row => ({...row, status:"historical", firstScore:null, secondScore:null,
    score:null, evidence:"", confirmedOccurrence:undefined}));
  await save("subscriptions", {checkedAt:completed, channels});
  await save("scores", {...report, checkedAt:completed, scoredAt:completed, results:historical});
  await retainLocalEditions(path, new Date(completed));
  const before = await localReportResponse(path, "daily", "latest-page", new Date(completed)) as ReportLatestPage;
  assert.deepEqual(before.index.map(entry => entry.key), ["2026-11-08", "2026-11-07"]);
  const saved = await readFile(join(path,"daily-editions/2026-11-08.json"),"utf8");
  await save("subscriptions", {checkedAt:pending, channels});
  const now = new Date(pending);
  assert.equal((await localReaderView(path, {})).scoreState,"pending");
  const during = await localReportResponse(path,"daily","latest-page",now) as ReportLatestPage;
  assert.deepEqual(during.index,before.index);
  assert.equal(during.pendingSelections,undefined);
  assert.equal(during.report?.sections[0]?.items[0]?.sourceUrl,rule.url);
  for (const kind of ["weekly","monthly"]) {
    const issue = await localReportResponse(path,kind,"latest-page",now) as ReportLatestPage;
    assert.deepEqual(issue.report?.sections[0]?.items.map(c => c.sourceUrl),[rule.url,news.url]);
  }
  assert.equal((await nativeTimeline(path,{},now)).cards.length,0);
  assert.equal((await nativePool(path,{},now)).items.length,0);
  assert.equal(await nativeDetail(path,localArticleId(rule.url),now),null);
  assert.equal(await readFile(join(path,"daily-editions/2026-11-08.json"),"utf8"),saved);
});

test("pending historical archives reject newer withdrawals, changed material and invalid publication proof", async t => {
  const {path, save} = await fixture(t);
  const channels = [{...channel, items:[original]}];
  await save("subscriptions",{checkedAt,channels});
  await save("scores",{...report,results:[score]});
  await retainLocalEditions(path,new Date(checkedAt));
  const archived = JSON.parse(await readFile(join(path,"daily-editions/2026-11-08.json"),"utf8"));
  const completed = "2026-11-11T10:00:00+08:00", pending = "2026-11-11T11:00:00+08:00";
  const last = {...score,status:"historical",firstScore:null,secondScore:null,score:null,evidence:"",confirmedOccurrence:undefined};
  const history = {...report,checkedAt:completed,scoredAt:completed,results:[last]};
  const now = new Date(pending);
  const index = async () => (await localReportResponse(path,"daily","latest-page",now) as ReportLatestPage).index;
  await save("subscriptions",{checkedAt:pending,channels});
  await save("scores",history);
  assert.equal((await index()).length,1);
  for (const rejected of [
    {...score,status:"below_threshold",firstScore:40,secondScore:40,score:40},
    {...score,status:"duplicate",duplicateOf:"https://official.example/selected"},
    {...last,status:"failed"}, {...last,status:"needs_review"}, {...last,status:"irrelevant"},
    {...last,duplicateOf:"https://official.example/selected"}, {...last,feedActive:false}, {...last,reviewNote:true},
  ]) {
    await save("scores",{...history,results:[rejected]});
    assert.equal((await index()).length,0,JSON.stringify(rejected));
  }
  for (const changed of [
    {...original,title:"已修订标题"}, {...original,excerpt:"已修订的费用说明。"},
    {...original,publishedAt:"2026-11-07T09:00:00+08:00"}, {...original,updatedAt:completed},
  ]) {
    await save("subscriptions",{checkedAt:pending,channels:[{...channel,items:[changed]}]});
    await save("scores",{...history,results:[{...last,...changed}]});
    assert.equal((await index()).length,0,"changed source material");
  }
  await save("scores",history);
  for (const changed of [{...channel,status:"error"},{...channel,source:"其他来源"},{...channel,tier:"T1"}]) {
    await save("subscriptions",{checkedAt:pending,channels:[{...changed,items:[original]}]});
    assert.equal((await index()).length,0,"changed source");
  }
  await save("subscriptions",{checkedAt:pending,channels});
  for (const change of [{score:99},{evidence:"原材料中没有这句话"},{threshold:60}]) {
    const invalid = {...archived,selected:archived.selected.map((c: {proof: object}) => ({...c,proof:{...c.proof,...change}}))};
    await save("daily-editions/2026-11-08",invalid);
    assert.equal((await index()).length,0,"invalid archived proof");
  }
  await save("daily-editions/2026-11-08",{...archived,selected:archived.selected.map((c: {proof: object}) => ({...c,proof:undefined}))});
  assert.equal((await index()).length,0,"missing archived proof");
  await save("daily-editions/2026-11-08",archived);
  for (const invalid of [{...history,stage:"scoring"},{...history,scoredAt:"2026-11-11T12:00:00+08:00"},
    {...history,results:[last,last]}]) {
    await save("scores",invalid);
    assert.equal((await index()).length,0,"invalid previous batch");
  }
  assert.equal((await nativeTimeline(path,{},now)).cards.length,0);
});

test("an old announcement does not make a recent official milestone eligible for historical bridging", async t => {
  const {path,save} = await fixture(t);
  const verified = "2026-11-10T10:00:00+08:00", completed = "2026-11-11T10:00:00+08:00", pending = "2026-11-11T11:00:00+08:00";
  const rule = {...original,publishedAt:"2026-10-01T10:00:00+08:00",updatedAt:null,officialEvent:{phase:"effective",
    eventDay:"2026-11-10",effectiveDay:"2026-11-10",checkedAt:verified,summary:"规则生效。",relatedUrls:[]}};
  const channels = [{...channel,tier:"T1",refreshMode:"verified",items:[rule]}];
  const selected = {...score,...rule,tier:"T1",threshold:60};
  await save("subscriptions",{checkedAt:verified,channels});
  await save("scores",{...report,checkedAt:verified,scoredAt:verified,results:[selected]});
  await retainLocalEditions(path,new Date(verified));
  await save("subscriptions",{checkedAt:pending,channels});
  await save("scores",{...report,checkedAt:completed,scoredAt:completed,results:[{...selected,status:"historical",
    firstScore:null,secondScore:null,score:null,evidence:"",confirmedOccurrence:undefined}]});
  assert.deepEqual((await localReportResponse(path,"daily","latest-page",new Date(pending)) as ReportLatestPage).index,[]);
  assert.equal((await nativeTimeline(path,{},new Date(pending))).cards.length,0);
});

test("the Chinese merchant brief follows the original selection through search, detail and the dated daily edition", async t => {
  const {path, save} = await fixture(t);
  const item = {"title": "Create merchandising rules from plain language with AI Assist", "excerpt": "New Feature · Beta · Merchandising\nAI Assist can now draft new rules from a plain-language request, automating one of merchandisers’ most frequent manual tasks. Simple pins, category boosts and advanced consequences can all be built through conversation, with no JSON or developer needed. Drafts are labelled AI-assisted, open in the Visual Editor for review, including a drafted rule description, and these rules never publish without approval.", "url": "https://changelog.algolia.com/create-merchandising-rules-from-plain-language-with-ai-assist-4FoBBC", "publishedAt": "2026-11-06T08:39:08.000+08:00"};
  const source = { ...channel, source: "Algolia", name: "商城陈列 AI", category: "ai-commerce", tier: "T1", items: [item] };
  const selected = { ...score, ...item, source: source.source, tier: "T1", threshold: 60, evidence: "these rules never publish without approval" };
  await save("subscriptions", {checkedAt, channels:[source]});
  await save("scores", {...report, results:[selected]});
  const now = new Date(checkedAt);
  const home = await nativeTimeline(path, {}, now);
  const text = home.cards[0]!.item;
  assert.match(text.title, /测试版/);
  assert.match(text.summary!, /预览并批准/);
  assert.equal((await nativePool(path, {q: "置顶规则"}, now)).total, 1);
  const detail = await nativeDetail(path, text.id, now);
  assert.equal(detail?.originalTitle, item.title);
  assert.equal(detail?.reason, selected.evidence);
  assert.equal((await nativeAvailability(path, [text.id], now))[text.id]?.currentArticle?.title, text.title);
  await retainLocalEditions(path, now);
  const daily = await localReportResponse(path, "daily", "2026-11-07", now) as ReportDetail;
  assert.equal(daily.lead?.leadParagraph, text.summary);
  assert.equal(daily.highlights[0]?.sourceUrl, item.url);
  await save("subscriptions", {checkedAt, channels:[{ ...source, items:[{...item, excerpt:"The publisher withdrew the original note."}] }]});
  assert.equal((await nativeTimeline(path,{},now)).cards.length, 0);
  assert.equal(await localReportResponse(path,"daily","2026-11-07",now), null);
});

test("official platform originals distinguish issuer, publication, effectiveness and source freshness", async t => {
  const {path, save} = await fixture(t);
  const now = new Date("2026-11-21T16:02:00Z");
  const jd = {source:"京东", sourcePage:"https://learn-jdm.jd.com/knowledge/rule", status:"ok", tier:"T1", lastSuccessAt:checkedAt};
  const original = {url:"https://learn-jdm.jd.com/knowledge/rule/detail?ruleId=101", title:"京东运费公告", publishedAt:null, publicationDay:"2026-11-04"};
  const oldDraft = "https://learn-jdm.jd.com/knowledge/rule/detail?ruleId=901";
  const upcomingDraft = "https://learn-jdm.jd.com/knowledge/rule/detail?ruleId=902";
  const drafts = [{url:oldDraft, title:"运费规则公示", effectiveDay:"2026-11-22"},
    {url:upcomingDraft, title:"商城类目资费公示", effectiveDay:"2026-11-30"}];
  const event = {phase:"effective", eventDay:"2026-11-22", effectiveDay:"2026-11-22", checkedAt:"2026-11-21T16:01:00Z",
    summary:"商家应核对运费", relatedUrls:[oldDraft]};
  await save("subscriptions", {checkedAt:now.toISOString(), channels:[
    {...jd, name:"京东公告", jdAmendments:{checkedAt, items:drafts}, items:[original,{...original,url:"https://thirdparty.example/news", title:"第三方营销"},
      {...original,url:"https://learn-jdm.jd.com/tomorrow", publicationDay:"2026-11-23"}]},
    {...jd, name:"已核对条款", refreshMode:"verified", items:[{...original,excerpt:event.summary,officialEvent:event}]},
    {...jd, name:"核对快照", refreshMode:"reviewed", items:[{url:"https://learn-jdm.jd.com/old",title:"旧时规则",excerpt:"私人备注"}]},
    {...jd, name:"京东新闻", source:"京东集团", sourcePage:"https://jdcorporateblog.com/",items:[{url:"https://jdcorporateblog.com/report/",title:"季度报告",publicationDay:"2026-11-19"}]},
    {...jd, name:"读取异常",source:"美团新闻中心",sourcePage:"https://www.meituan.com/news",status:"error",items:[{url:"https://www.meituan.com/news/old",title:"上次留存的新闻"}]},
    {...jd, name:"旧学习中心快照",source:"抖音电商",sourcePage:"https://school.jinritemai.com/",items:[{url:"https://school.jinritemai.com/old",title:"原站内公示"}]},
    { ...channel, name:"行业媒体", items:[{...original,url:"https://news.example/1"}] },
  ]});
  const today = (await platformOriginals(path,{platform:"京东",range:"today"},now))!;
  assert.equal(today.total,1); assert.equal(today.items[0]!.publishedDay,"2026-11-04"); assert.equal(today.items[0]!.eventDay,"2026-11-22");
  assert.equal(today.items[0]!.selectedId,null);
  assert.deepEqual(today.jdAmendments.map(r=>r.url), [upcomingDraft]);
  assert.ok(!today.items.some(row=>row.url===upcomingDraft));
  assert.equal((await nativeTimeline(path,{},now)).cards.length,0);
  const all = (await platformOriginals(path,{range:"all"},now))!;
  assert.equal(all.total,3);assert.deepEqual(all.kinds,{all:3,rules:2,news:1});
  assert.deepEqual(all.jdAmendments,[]);
  assert.ok(!JSON.stringify(all).includes("school.jinritemai.com"));
  assert.equal(all.channels.find(c=>c.name==="读取异常")?.status,"error");assert.equal(all.channels.find(c=>c.name==="核对快照")?.mode,"reviewed");
  const historical = (await platformOriginals(path,{range:"all",q:"旧时"},now))!;
  assert.equal(historical.items[0]!.publishedDay,null);assert.ok(!JSON.stringify(historical).includes("私人备注"));
  assert.equal((await platformOriginals(path,{platform:"京东",range:"all",kind:"news"},now))!.total,1);
  assert.deepEqual((await platformOriginals(path,{platform:"京东",kind:"news"},now))!.jdAmendments,[]);
  assert.equal((await platformOriginals(path,{platform:"京东",range:"all",q:"第三方"},now))!.total,0);
  assert.deepEqual((await platformOriginals(path,{platform:"京东",q:"第三方"},now))!.jdAmendments,[]);
  assert.equal(await platformOriginals(path,{platform:"其他"},now),null);
  await assert.rejects(platformOriginals(path,{kind:"undefined"},now),RangeError);
});

test("the personal calendar lists the same official notice once even when the source query order differs", async t => {
  const { path, save } = await fixture(t);
  const { localAgenda } = await import("../agenda.ts");
  const now = new Date("2026-11-24T11:00:00+08:00");
  const url = "https://rulechannel.tmall.com/?type=detail&ruleId=20011185&cId=395#/rule/detail?ruleId=20011185&cId=395";
  await save("subscriptions", { checkedAt: now.toISOString(), channels: [{
    ...channel, name: "天猫已核原文", source: "天猫", tier: "T1", refreshMode: "verified",
    items: [{
      url, title: "天猫生鲜规则公示", publishedAt: null, publicationDay: "2026-11-19", excerpt: "生鲜类商品附具承诺达标合格证。",
      officialEvent: { phase: "announced", eventDay: "2026-11-19", effectiveDay: "2026-11-26",
        checkedAt: now.toISOString(), summary: "核对合格证要求。", relatedUrls: [] },
    }],
  }] });
  const dates = (await localAgenda(path, now)).upcoming.filter(row => row.platform === "天猫" && row.from === "2026-11-26");
  assert.equal(dates.length, 2);
  assert.equal(dates.filter(row => new URL(row.sourceUrl).searchParams.get("ruleId") === "20011185").length, 1);
  assert.equal(dates.filter(row => new URL(row.sourceUrl).searchParams.get("ruleId") === "20011182").length, 1);
});
