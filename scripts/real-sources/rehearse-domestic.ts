// Run with Node 24: node --test scripts/real-sources/rehearse-domestic.ts
// Fictional, manually classified evidence. This exercise is not wired into source registration or the watcher.
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { config } from "@aihot/backend/config";
import { normalizeUrl } from "@aihot/backend/lib/url";
import { fetchRss } from "@aihot/backend/sources/rss";
import type { SourceRow } from "@aihot/backend/sources/types";

type RuleReading = {
  evidenceUrl: string;
  formalUrl: string;
  revision: string;
  title: string;
  stage: "notice" | "formal";
  effectiveDate: string | null;
};

function assembleReviewedRules(readings: RuleReading[]) {
  const rules = new Map<string, { title: string; proposed: Set<string>; confirmed: Set<string>; evidenceUrls: Set<string> }>();
  for (const item of readings) {
    // Different weekly/notice pages can lead to the same formal rule. IDs must never pass through Number.
    const id = new URL(item.formalUrl).searchParams.get("ruleId");
    assert(id && /^\d+$/.test(id) && item.revision, "正式规则编号和版本待核对");
    const key = JSON.stringify([id, item.revision]);
    const row = rules.get(key) ?? { title: item.title, proposed: new Set<string>(), confirmed: new Set<string>(), evidenceUrls: new Set<string>() };
    if (item.stage === "formal") row.title = item.title;
    if (item.effectiveDate) (item.stage === "formal" ? row.confirmed : row.proposed).add(item.effectiveDate);
    row.evidenceUrls.add(item.evidenceUrl);
    rules.set(key, row);
  }
  return rules;
}

const origin = "https://rules.example.invalid";
const proposal: RuleReading = { evidenceUrl: origin + "/notice/first", formalUrl: origin + "/detail?ruleId=9800000000000000000",
  revision: "2032-11-01", title: "演练：结算约定修订", stage: "notice", effectiveDate: "2032-11-05" };
const formal: RuleReading = { ...proposal, evidenceUrl: proposal.formalUrl, stage: "formal", effectiveDate: "2032-11-07" };

test("京东样本：预计日期独立保留，没有正式日期的版本不能确认生效", () => {
  const [rule] = assembleReviewedRules([proposal, { ...formal, effectiveDate: null }]).values();
  assert.deepEqual([...rule.proposed], ["2032-11-05"]);
  assert.equal(rule.confirmed.size, 0);
});

test("京东样本：多个入口和重复阅读合成一项修订；新版本和相邻的十九位编号分别保留", () => {
  const secondEntrance = { ...proposal, evidenceUrl: origin + "/week/second" };
  const inputs = [formal, proposal, secondEntrance, formal, { ...formal, revision: "2032-11-12" },
    { ...formal, formalUrl: origin + "/detail?ruleId=9800000000000000001" }];
  const [rule, ...others] = assembleReviewedRules(inputs).values();
  assert.equal(others.length, 2);
  assert.deepEqual([...rule.proposed], ["2032-11-05"]);
  assert.deepEqual([...rule.confirmed], ["2032-11-07"]);
  assert.equal(rule.evidenceUrls.size, 3);
});

test("京东样本：跨次核对只提醒新确认的版本；日期相互矛盾时留待核对", () => {
  // In-memory delivery ledger for this rehearsal only. A new revision is entitled to its own reminder.
  const seen = new Set<string>();
  function check(readings: RuleReading[]) {
    const newKeys = [];
    for (const [key, rule] of assembleReviewedRules(readings)) {
      if (rule.confirmed.size !== 1 || seen.has(key)) continue;
      seen.add(key);
      newKeys.push(key);
    }
    return newKeys.length;
  }
  assert.equal(check([proposal]), 0);
  assert.equal(check([proposal, formal, { ...formal, effectiveDate: "2032-11-08" }]), 0);
  assert.equal(check([proposal, formal]), 1);
  assert.equal(check([formal, { ...proposal, evidenceUrl: origin + "/different-week" }]), 0);
  assert.equal(check([{ ...formal, revision: "2032-11-12" }]), 1);
});

test("亿邦样本：GBK 订阅按北京时间解析，增量、重复、未变更与读取失败分别验证", async () => {
  let version = 1, failed = false;
  const server = http.createServer((req, res) => {
    if (failed) { res.writeHead(503).end(); return; }
    const etag = '"' + version + '"';
    if (req.headers["if-none-match"] === etag) { res.writeHead(304, { etag }).end(); return; }
    // B2 E2 CA D4 are the two GBK characters 测试. No article bodies or live domains in these fixtures.
    const prefix = Buffer.from([0xb2, 0xe2, 0xca, 0xd4]);
    const paths = version === 1 ? ["/one"] : ["/one?utm_source=fixture", "/two"];
    const payload = [Buffer.from('<?xml version="1.0" encoding="GBK"?><rss version="2.0"><channel>')];
    for (const path of paths) {
      payload.push(Buffer.from("<item><title>"), prefix, Buffer.from("</title><link>https://media.example.invalid" + path +
        "</link><pubDate>2032-11-01 00:30:00</pubDate></item>"));
    }
    payload.push(Buffer.from("</channel></rss>"));
    res.writeHead(200, { "content-type": "application/rss+xml", etag }).end(Buffer.concat(payload));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const previous = config.allowPrivateNetworkFetch;
  config.allowPrivateNetworkFetch = true;
  try {
    const port = (server.address() as AddressInfo).port;
    const source: SourceRow = { id: "local-feed", name: "演练", kind: "rss", config: { feedUrl: "http://127.0.0.1:" + port + "/list", publishedAtUtcOffset: "+08:00" },
      tier: "T1", participation_mode: "isolated", uses: [], first_party: false, interval_minutes: 1440, enabled: true, cursor: null, fail_count: 0 };
    const first = await fetchRss(source);
    assert.equal(first.candidates.length, 1);
    assert.equal(first.candidates[0].title, "测试");
    assert.equal(first.candidates[0].publishedAt?.toISOString(), "2032-10-31T16:30:00.000Z");
    source.cursor = { rss: first.validator };
    assert((await fetchRss(source)).notModified);
    failed = true;
    await assert.rejects(fetchRss(source), /503/);
    failed = false;
    version = 2;
    const recovered = await fetchRss(source);
    assert.equal(recovered.notModified, false);
    const baseline = new Set(first.candidates.map(item => normalizeUrl(item.url)));
    assert.deepEqual(recovered.candidates.map(item => baseline.has(normalizeUrl(item.url))), [true, false]);
    source.cursor = { rss: recovered.validator };
    assert((await fetchRss(source)).notModified);
  } finally {
    config.allowPrivateNetworkFetch = previous;
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
