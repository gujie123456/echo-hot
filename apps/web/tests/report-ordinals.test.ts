// Run after `npm run build -w @aihot/web`. Real production server/router, synthetic HTTP API only.
// Failure cases: the masthead numbering the newest of 405 issues 400 (the navigation index's length); an
// issue older than the index losing its number; the calendar marking that issue as not published; the
// daily archive counting 400 issues beside a masthead that numbers 405.
import assert from "node:assert/strict";
import { load } from "cheerio";
import { after, before, test } from "node:test";
import type { ReportDetail, ReportKind, ReportNavigationEntry } from "@aihot/contracts/site";
import { addDays, beijingDate, isoWeekLabel } from "@aihot/contracts/time";
import { applications } from "../../../modules/commerce-desk/applications.ts";
import { chipLabel, issueNumber, neighbourLabel, periodGrid } from "../app/features/report/format.ts";
import { fakeApi, startWebServer, type WebServer } from "./web-server.ts";

const kinds: ReportKind[] = ["daily", "weekly", "monthly"];
const keys = Object.fromEntries(kinds.map((kind) => [kind, Array.from({ length: 405 }, (_, i) => {
  if (kind === "monthly") return new Date(Date.UTC(2020, i, 1)).toISOString().slice(0, 7);
  const day = new Date(Date.UTC(2020, 0, 6 + i * (kind === "weekly" ? 7 : 1))).toISOString().slice(0, 10);
  return kind === "weekly" ? isoWeekLabel(day) : day;
})])) as Record<ReportKind, string[]>;
/** The navigation as the api sends it: the newest 400 issues, each with its number in the whole series. */
const index = (kind: ReportKind): ReportNavigationEntry[] => keys[kind].map((key, i) => ({ key, issueNumber: i + 1, title: `第${i + 1}期` })).reverse().slice(0, 400);
function report(kind: ReportKind, key: string): ReportDetail {
  return {
    kind, key, issueNumber: keys[kind].indexOf(key) + 1, title: "测试刊物", generatedAt: "2020-01-02T00:00:00Z",
    lead: null, leadItemId: null, overview: null, highlights: [], sections: [], flashes: [], cover: null, metrics: {}, readingMinutes: 1, prev: null, next: null,
  };
}
let web: WebServer;
const api = fakeApi((url) => {
  const path = url.pathname;
  if (path === "/api/site/reports/daily") return { kind: "daily", items: index("daily").map((entry) => ({ ...entry, count: 1 })) };
  const match = /^\/api\/site\/reports\/(daily|weekly|monthly)\/(.+)$/.exec(path);
  if (match) {
    const kind = match[1] as ReportKind;
    const key = match[2]!;
    if (key === "latest-page") return { index: index(kind), report: report(kind, keys[kind].at(-1)!),
      ...(kind === "daily" && {pendingSelections: {cutoffAt: "2026-11-22T00:00:00.000Z", judgedReports: 3, items: [{
        itemId: "published-preview", title: "已发布的商家产品变化", summary: "适用商家可以按公告操作。",
        sourceName: "平台官方", sourceUrl: "https://fixture.invalid/original", sourceIconUrl: null, firstParty: true,
        publishedAt: "2026-11-21T01:00:00.000Z", available: true,
      }]}}),
    };
    if (key.startsWith("navigation/")) return { items: index(kind) };
    if (keys[kind].includes(key)) return report(kind, key);
  }
});

before(async () => { web = await startWebServer(api); });
after(() => web.stop());

/** The masthead's visible text (the archive's has the same frame). */
function masthead(html: string): string {
  const header = load(html)("header:has(h1#report-start)");
  assert.equal(header.length, 1, "the report masthead is rendered");
  return header.text();
}

for (const kind of kinds) {
  test(`the ${kind} masthead numbers the newest of 405 issues 405, not the navigation's 400`, async () => {
    const response = await fetch(`${web.origin}/${kind}`);
    assert.equal(response.status, 200, web.logs());
    const visible = masthead(await response.text());
    assert.match(visible, /第\s*405\s*期/);
    assert.doesNotMatch(visible, /第\s*400\s*期/);
  });

  test(`the oldest ${kind} issue, outside the navigation, keeps its number`, async () => {
    const first = keys[kind][0]!;
    assert.ok(!index(kind).some((entry) => entry.key === first));
    const response = await fetch(`${web.origin}/${kind}/${first}`);
    assert.equal(response.status, 200, web.logs());
    assert.match(masthead(await response.text()), /第\s*1\s*期/);
  });

  test(`the ${kind} calendar labels this issue with its own number and makes up none for others`, () => {
    const first = keys[kind][0]!;
    const { cells } = periodGrid(kind, first, index(kind), 1);
    const current = cells.find((cell) => cell.key === first)!;
    assert.equal(current.state, "current");
    assert.match(current.label, /第 1 期/);
    const unlisted = cells.find((cell) => cell.key === keys[kind][1])!;
    assert.doesNotMatch(unlisted.label, /第 \d+ 期/, "an issue the navigation does not list gets no number");
    assert.equal(issueNumber(index(kind), keys[kind].at(-1)!), 405);
    const stale = periodGrid(kind, first, [{ key: first, issueNumber: 9 }], 10);
    assert.match(stale.cells.find((cell) => cell.key === first)!.label, /第 10 期/, "the report's own number wins over an older navigation");
  });
}

test("the daily archive counts every issue, as the masthead numbers them", async () => {
  const response = await fetch(`${web.origin}/daily/archive`);
  assert.equal(response.status, 200, web.logs());
  assert.match(masthead(await response.text()), /共\s*405\s*期/);
});

test("completed experiments remain on the daily page after cutoff even without a matching issue", async t => {
  const cases = ["cord-receipt-total-review", "wands-category-drafts"].map((slug, i) => {
    const item = applications.find(entry => entry.slug === slug)!;
    return { ...item, editorialTrial: { ...item.editorialTrial!, reportedAt: `2020-01-0${7 - i}T03:10:00+08:00` } };
  });
  let daily: ReportDetail | null = null;
  const trialApi = fakeApi(url => {
    if (url.pathname === "/api/site/commerce-ai") return { items: cases };
    if (url.pathname === "/api/site/reports/daily/latest-page") return { index: [], report: daily };
  });
  const reader = await startWebServer(trialApi);
  t.after(() => reader.stop());
  for (const key of [null, "2020-01-06", "2020-01-07"]) {
    daily = key ? report("daily", key) : null;
    const response = await fetch(reader.origin + "/daily");
    assert.equal(response.status, 200, reader.logs());
    const $ = load(await response.text());
    for (const item of cases) {
      const row = $("#trial-" + item.slug);
      assert.equal(row.length, 1);
      assert.equal(row.find("time").attr("datetime"), item.editorialTrial.reportedAt);
      assert.equal(row.find("a").attr("href"), `/commerce-ai?app=${item.slug}#field-test`);
    }
    assert.equal($('section[aria-label="电商 AI 实测"]').text().includes("待截稿"), false);
    assert.equal($("header:has(h1#report-start)").length, key ? 1 : 0);
  }
});

test("the homepage, AI guide and daily share the same dated recent merchant practices", async t => {
  const today = beijingDate(new Date());
  const cases = [
    ["paypal-agentic-virtual-card-refunds", 0], ["drupal-commerce-package-quote", -1],
    ["bigcommerce-brand-agent-edit-cart", -2], ["vercel-shop-agent-upgrade-check", 1],
    ["wands-category-drafts", 0],
  ].map(([slug, offset]) => ({ ...applications.find(item => item.slug === slug)!, publishedOn: addDays(today, Number(offset)) }));
  const trialApi = fakeApi(url => {
    if (url.pathname === "/api/site/commerce-ai") return { items: cases };
    if (url.pathname === "/api/site/reports/daily/latest-page") return { index: [], report: null };
    if (url.pathname === "/api/site/timeline") return { cards: [], filters: { channel: "all", category: null, tag: null }, nextCursor: null, hot: null, dayCounts: {} };
  });
  const reader = await startWebServer(trialApi);
  t.after(() => reader.stop());
  const home = load(await (await fetch(reader.origin + "/")).text());
  const href = home('a[href="/commerce-ai#recent-ai-applications"]');
  assert.equal(href.length, 1);
  assert.match(href.text(), /近两日 2 项/);

  for (const path of [href.attr("href"), "/daily"]) {
    const response = await fetch(reader.origin + path);
    assert.equal(response.status, 200, reader.logs());
    const $ = load(await response.text());
    const practices = $("#recent-ai-applications li");
    assert.equal(practices.length, 2);
    for (const [index, item] of cases.slice(0, 2).entries()) {
      const row = practices.eq(index);
      assert.equal(row.find("time").attr("datetime"), item.publishedOn);
      assert.ok(row.text().includes(item.merchantAction));
      assert.equal(row.find("a").first().attr("href"), `/commerce-ai?app=${item.slug}#application`);
      assert.equal(row.find("a").last().attr("href"), item.sourceUrl);
    }
    assert.equal($("#trial-wands-category-drafts").length, 1);
    assert.equal($('section[aria-label="本期已入选"]').length, 0);
    assert.equal($("header:has(h1#report-start)").length, 0);
    if (path !== "/daily") assert.match($('section[aria-label="电商 AI 精选动态"]').text(), /近期暂无通过评分/);
  }
});

// On 2 January 2027 the chip for the 31 December issue read "12月31日" and the 1 January issue's "前一日"
// link "前一日 · 12月31日": both read as 2027's (KKKKhazix/AIHOT#274).
test("a day of another Beijing year carries its year in the phone chip and the prev/next links", () => {
  const days = [{ key: "2026-12-31", issueNumber: 400, title: "第400期" }, { key: "2027-01-01", issueNumber: 401, title: "第401期" }];
  assert.equal(chipLabel("daily", "2027-01-02", days, "2027-01-02"), "今天");
  assert.equal(chipLabel("daily", "2027-01-01", days, "2027-01-02"), "1月1日");
  assert.equal(chipLabel("daily", "2026-12-31", days, "2027-01-02"), "2026年12月31日");
  assert.equal(neighbourLabel("daily", "2026-11-12", "prev", Date.parse("2026-11-21T12:00:00+08:00")), "上一期 · 11月12日");
  const endOfYear = Date.parse("2026-12-31T23:30:00+08:00");
  assert.equal(neighbourLabel("daily", "2026-12-30", "prev", endOfYear), "上一期 · 12月30日");
  assert.equal(neighbourLabel("daily", "2027-01-01", "prev", endOfYear), "上一期 · 2027年1月1日");
  const newYear = Date.parse("2027-01-01T08:00:00+08:00");
  assert.equal(neighbourLabel("daily", "2026-12-31", "prev", newYear), "上一期 · 2026年12月31日");
  assert.equal(neighbourLabel("daily", "2027-01-02", "next", newYear), "下一期 · 1月2日");
});


test("the ordinary reader shows released selections while the next daily is still open", async () => {
  const response = await fetch(web.origin + "/daily");
  assert.equal(response.status, 200, web.logs());
  const $ = load(await response.text());
  const pending = $('section[aria-label="本期已入选"]');
  assert.equal(pending.length, 1);
  assert.match(pending.text(), /待截稿/);
  assert.match(pending.text(), /本期已对 3 篇公开资料评分/);
  assert.match(pending.text(), /已发布的商家产品变化/);
  assert.equal(pending.find('a[href="/items/published-preview"]').length, 1);
  assert.equal(pending.find('a[href="https://fixture.invalid/original"]').length, 1);
  assert.equal($('section[aria-label="其他平台原文"]').length, 0, "ordinary publication does not expose local-only originals");
  assert.equal($('a[href^="/retail-desks"],a[href="/platform-originals"]').length, 0);
  assert.match(masthead($.html()), /第\s*405\s*期/);
});

test("the daily keeps its last edition and identifies an open issue with scored but unselected reports", async () => {
  const cutoffAt = "2026-11-25T00:00:00.000Z";
  let judgedReports = 2;
  const server = await startWebServer(fakeApi(url => {
    if (url.pathname === "/api/site/reports/daily/latest-page") return {
      index: index("daily"), report: report("daily", keys.daily.at(-1)!),
      pendingSelections: { cutoffAt, items: [], judgedReports },
    };
  }));
  try {
    const $ = load(await (await fetch(server.origin + "/daily")).text());
    assert.match($("main").text(), /本期已对 2 篇公开资料评分，目前暂无入选/);
    assert.match($(`time[datetime="${cutoffAt}"]`).text(), /2026-11-25 08:00/);
    assert.match(masthead($.html()), /第\s*405\s*期/);
    assert.equal($('section[aria-label="本期已入选"]').length, 0);
    judgedReports = 0;
    const refreshed = load(await (await fetch(server.origin + "/daily")).text());
    assert.doesNotMatch(refreshed("main").text(), /目前暂无入选/);
  } finally { await server.stop(); }
});
