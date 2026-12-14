import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { localArticleId } from "../../modules/local-reader/article.ts";
import { nativeDetail } from "../../modules/local-reader/front.ts";
import { localReportResponse, retainLocalEditions } from "../../modules/local-reader/reports.ts";
import type { ReportDetail } from "@aihot/contracts/site";
import { readOfficialEvents } from "./official-events.ts";

const localRule = {
  title: "买手总则开始实施", excerpt: "本规则自11月7日生效。", url: "https://school.xiaohongshu.com/rule/detail/157/23",
  publishedAt: null, publicationDay: "2024-10-31",
  officialEvent: { phase: "effective", eventDay: "2024-11-07", effectiveDay: "2024-11-07",
    checkedAt: "2024-11-07T14:10:00+08:00", summary: "新规生效。", relatedUrls: [] as string[] },
};
const foreignAnnouncement = {
  title: "平台公布次年收费标准", excerpt: "We have announced the next year's fees.",
  url: "https://sellingpartners.aboutamazon.com/example-fees",
  publishedAt: "2024-11-05T17:00:00Z",
  officialEvent: { phase: "announced", eventDay: "2024-11-06", effectiveDay: "2025-01-15",
    checkedAt: "2024-11-07T07:40:00Z", summary: "次年一月起调整费率。", relatedUrls: ["https://example.com/fee"] },
};

test("the two locally verified rule passages reach the detail and a retained issue without replacing the score receipt", async t => {
  const sources = fileURLToPath(new URL("../../.data/personal-reader/official-events/", import.meta.url));
  if (!["kuaishou", "douyin-life"].every(name => existsSync(join(sources, name + ".json")))) {
    return t.skip("需要本机核对过的两份原文预览");
  }
  const dir = mkdtempSync(join(tmpdir(), "echo-local-passages-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const save = (name: string, value: unknown) => writeFileSync(join(dir, name + ".json"), JSON.stringify(value));
  const checkedAt = "2026-11-07T21:00:00+08:00";
  const cases = [
    {url: "https://edu.kwaixiaodian.com/rule/web/detail?id=osKHdiwHuY", old: "1、首次命中，情节严重", term: "钱币、邮票", issue: "2026-11-07"},
    {url: "https://www.lifexue.com/rule/detailhistory/138223?version=6", old: "新增类型三", term: "重点菜品与商详页不一致", issue: "2026-11-08"},
  ];
  const channels = readOfficialEvents(sources).flatMap(channel => {
    const items = channel.items.filter(item => cases.some(c => c.url === item.url));
    return items.length ? [{...channel, items}] : [];
  });
  const results = channels.flatMap(channel => channel.items.map(item => ({...item, source: channel.source, tier: "T1",
    firstScore: 70, secondScore: 70, score: 70, threshold: 60, status: "selected", confirmedOccurrence: true,
    feedActive: true, reason: "本地测试回执", evidence: cases.find(c => c.url === item.url)!.old})));
  assert.equal(results.length, 2);
  save("subscriptions", {checkedAt, channels});
  save("scores", {checkedAt, scoredAt: checkedAt, stage: "complete", modelId: "fixture", results});
  await retainLocalEditions(dir, new Date(checkedAt));
  for (const c of cases) {
    const detail = await nativeDetail(dir, localArticleId(c.url), new Date(checkedAt));
    const quote = detail?.officialEvidence?.quote;
    assert.ok(quote?.includes(c.term) && !quote.includes(c.old));
  }
  // Real official excerpts remain private. Once the source rolls off, the issue can only use its retained copy.
  save("subscriptions", {checkedAt, channels: channels.map(channel => ({...channel, items: []}))});
  save("scores", {checkedAt, scoredAt: checkedAt, stage: "complete", modelId: "fixture", results: []});
  for (const c of cases) {
    const issue = await localReportResponse(dir, "daily", c.issue, new Date("2026-11-08T01:00:00Z")) as ReportDetail;
    const item = issue.sections.flatMap(s => s.items).find(r => r.sourceUrl === c.url);
    assert.ok(item?.summary?.startsWith("官方原文：") && item.summary.includes(c.term));
  }
  const revised = (text: string) => text + "\n原文已修订。";
  save("subscriptions", {checkedAt, channels: channels.map(channel => ({...channel,
    items: channel.items.map(item => ({...item, excerpt: revised(item.excerpt!)}))}))});
  assert.equal(await nativeDetail(dir, localArticleId(cases[0]!.url), new Date(checkedAt)), null);
  save("scores", {checkedAt, scoredAt: checkedAt, stage: "complete", modelId: "fixture",
    results: results.map(result => ({...result, excerpt: revised(result.excerpt!)}))});
  for (const c of cases) {
    const detail = await nativeDetail(dir, localArticleId(c.url), new Date(checkedAt));
    assert.equal(detail?.officialEvidence?.quote, c.old);
  }
});

test("a dated rule and a later-effective announcement preserve the official date, excerpt and observation separately", t => {
  const dir = mkdtempSync(join(tmpdir(), "echo-official-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(readOfficialEvents(dir), []);
  writeFileSync(join(dir, "xiaohongshu.json"), JSON.stringify([localRule]));
  writeFileSync(join(dir, "amazon.json"), JSON.stringify([foreignAnnouncement]));
  const channels = readOfficialEvents(dir);
  assert.equal(channels[0].refreshMode, "verified");
  assert.deepEqual(channels[0].items[0], localRule);
  assert.deepEqual(channels[1].items[0], foreignAnnouncement);
  assert.equal(channels[1].lastSuccessAt, "2024-11-07T15:40:00.000+08:00");
});

test("only verified host originals with coherent phases and a unique set of related reports are accepted", t => {
  const dir = mkdtempSync(join(tmpdir(), "echo-official-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "amazon.json"), JSON.stringify([foreignAnnouncement]));
  for (const rule of [
    { ...localRule, url: "https://example.com/rule/detail/157/23" },
    { ...localRule, url: localRule.url + "?docid=23" },
    { ...localRule, officialEvent: { ...localRule.officialEvent, effectiveExpected: true } },
    { ...localRule, officialEvent: { ...localRule.officialEvent, effectiveDay: "2024-11-30" } },
    { ...localRule, officialEvent: { ...localRule.officialEvent, checkedAt: "2024-11-06T14:10:00+08:00" } },
    { ...localRule, officialEvent: { ...localRule.officialEvent, relatedUrls: [...foreignAnnouncement.officialEvent.relatedUrls] } },
  ]) {
    writeFileSync(join(dir, "xiaohongshu.json"), JSON.stringify([rule]));
    assert.throws(() => readOfficialEvents(dir));
  }
});

test("Weixin Store verifies the complete public rule link including its document and share parameters", t => {
  const dir = mkdtempSync(join(tmpdir(), "echo-official-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = "https://store.weixin.qq.com/chengzhang/article/wiki";
  const query = "category_key=growth_center_rule_for_store&docid=123&nonce=0123456789abcdef";
  const file = join(dir, "weixin-store.json");
  writeFileSync(file, JSON.stringify([{ ...localRule, url: base + "?" + query }]));
  const [channel] = readOfficialEvents(dir);
  assert.equal(channel.source, "微信小店");
  assert.equal(channel.items[0].url, base + "?" + query);
  for (const url of [
    base, base.replace("store.weixin.qq.com", "example.com") + "?" + query,
    base.replace("/wiki", "/search") + "?" + query,
    base + "?" + query.replace("&nonce=0123456789abcdef", ""), base + "?" + query.replace("abcdef", "invalid"),
    base + "?" + query.replace("docid=123", "docid=0"), base + "?" + query.replace("rule_for_store", "other"),
    base + "?" + query + "&docid=124",
  ]) {
    writeFileSync(file, JSON.stringify([{ ...localRule, url }]));
    assert.throws(() => readOfficialEvents(dir), /原文网址/);
  }
});

test("Douyin local-service evidence uses a specific official version of the rule", t => {
  const dir = mkdtempSync(join(tmpdir(), "echo-official-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "douyin-life.json");
  const url = "https://www.lifexue.com/rule/detailhistory/121060?version=2";
  writeFileSync(file, JSON.stringify([{ ...localRule, url }]));
  assert.equal(readOfficialEvents(dir)[0].items[0].url, url);
  for (const changed of [url.replace("detailhistory", "list"), url.replace("?version=2", ""),
    url.replace("/121060", "/search"), url.replace("version=2", "version=2&version=1")]) {
    writeFileSync(file, JSON.stringify([{ ...localRule, url: changed }]));
    assert.throws(() => readOfficialEvents(dir), /原文网址/);
  }
});

test("Pinduoduo original keeps its public document id and excludes a catalogue or ambiguous links", t => {
  const dir = mkdtempSync(join(tmpdir(), "echo-official-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "pinduoduo.json");
  const base = "https://mms.pinduoduo.com/other/rule";
  const url = base + "?listId=&id=123";
  writeFileSync(file, JSON.stringify([{ ...localRule, url }]));
  assert.equal(readOfficialEvents(dir)[0].items[0].url, url);
  for (const changed of [base, base + "?listId=123", base + "?listId=&id=0", base + "?listId=&id=123&id=124",
    url.replace("/other/rule", "/other"), url.replace("mms.pinduoduo.com", "example.org")]) {
    writeFileSync(file, JSON.stringify([{ ...localRule, url: changed }]));
    assert.throws(() => readOfficialEvents(dir), /原文网址/);
  }
});

test("a Tmall rule announcement keeps the official client route tied to the same rule and category", t => {
  const dir = mkdtempSync(join(tmpdir(), "echo-official-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, "tmall.json");
  const url = "https://rulechannel.tmall.com/?type=detail&ruleId=123&cId=45#/rule/detail?ruleId=123&cId=45";
  const entry = {...localRule, url, officialEvent: {...localRule.officialEvent, phase:"announced",
    eventDay:"2024-10-31"}};
  writeFileSync(file, JSON.stringify([entry]));
  assert.equal(readOfficialEvents(dir)[0].items[0].url, url);
  for (const changed of [url.replace("detail&", "catalogue&"), url.replace("ruleId=123&", "ruleId=0&"), url.split("#")[0],
    url.replace("#/rule/detail?ruleId=123", "#/rule/detail?ruleId=124"), url.replace("123&cId=45#", "123&cId=45&cId=46#")]) {
    writeFileSync(file, JSON.stringify([{...entry, url: changed}]));
    assert.throws(() => readOfficialEvents(dir), /原文网址/);
  }
});

test("Kuaishou preserves the rule's case-sensitive document ID and rejects catalogue and ambiguous URLs", t => {
  const dir = mkdtempSync(join(tmpdir(), "echo-official-"));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const file = join(dir, "kuaishou.json");
  const base = "https://edu.kwaixiaodian.com/rule/web/detail";
  const url = base + "?id=osKHdiwHuY";
  writeFileSync(file, JSON.stringify([{...localRule, url}]));
  assert.equal(readOfficialEvents(dir)[0].items[0].url, url);
  for (const changed of [base, base + "?id=", url + "&id=second", url.replace("/detail", "/search")]) {
    writeFileSync(file, JSON.stringify([{...localRule, url:changed}]));
    assert.throws(() => readOfficialEvents(dir), /原文网址/);
  }
});

test("JD verified rules preserve their original date and accept only an unambiguous domestic rule detail", t => {
  const dir = mkdtempSync(join(tmpdir(), "echo-official-"));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const file = join(dir, "jd.json");
  const base = "https://learn-jdm.jd.com/knowledge/rule/detail";
  const url = base + "?ruleId=2595";
  writeFileSync(file, JSON.stringify([{...localRule, url}]));
  const [channel] = readOfficialEvents(dir);
  assert.equal(channel.source, "京东");
  assert.equal(channel.refreshMode, "verified");
  assert.deepEqual(channel.items[0], {...localRule, url});
  for (const changed of [base, base + "?ruleId=0", base + "?ruleId=abc", url + "&ruleId=2754", url + "&type=detail",
    url.replace("/detail", "/notice"), url.replace("learn-jdm.jd.com", "jdw-rule.jd.hk"),
    url.replace("learn-jdm.jd.com", "learn-jdm.jd.com.example.org"), url + "#other"]) {
    writeFileSync(file, JSON.stringify([{...localRule, url:changed}]));
    assert.throws(() => readOfficialEvents(dir), /原文网址/);
  }
  const undated = {...localRule, url, publicationDay: undefined};
  writeFileSync(file, JSON.stringify([undated]));
  const [effective] = readOfficialEvents(dir)[0].items;
  assert.equal(effective.publishedAt, null);
  assert.equal(effective.publicationDay, undefined);
  assert.equal(effective.officialEvent?.eventDay, localRule.officialEvent.eventDay);
  writeFileSync(file, JSON.stringify([{...undated, officialEvent: {...undated.officialEvent, phase: "announced"}}]));
  assert.throws(() => readOfficialEvents(dir), /发生日期/);
});
