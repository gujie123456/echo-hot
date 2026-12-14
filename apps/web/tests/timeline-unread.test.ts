// Failure modes fixed before adding the timeline's reader-side unread filter (issue #185):
// - a page whose cards are all read shows nothing and stops, instead of paging on and handing the
//   rest back to the button;
// - a failed page is not offered for retry, or retrying loses the filter;
// - a reading group disappears because its representative is read, or a fully read one stays;
// - returning to the list drops the filter, or an ordinary card survives it.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, expect, type Browser } from "@playwright/test";
import { FIXTURE_AT as at, fakeApi, feedItem, itemDetail, startWebServer, visit, type WebServer } from "./web-server.ts";

const earlier = "2026-10-03T08:00:00.000Z";

const summaryOf = (id: string, title: string, timelineAt = at) => feedItem({ id, title, publishedAt: timelineAt, timelineAt });
const card = (id: string, title: string, timelineAt = at) => ({ key: id, anchorAt: timelineAt, item: summaryOf(id, title, timelineAt), group: null });
// A reading group whose representative is read but whose other selected report is not: the filter
// must keep it, or the unread report behind the representative would be unreachable.
const groupCard = { key: "g1", anchorAt: at, item: summaryOf("rep-1", "代表文章"), group: { factId: "f1", additionalSourceCount: 1, reportCount: 2, memberIds: ["rep-1", "member-2"] } };
// ...and one whose every selected report is read: it must go.
const readGroupCard = { key: "g2", anchorAt: at, item: summaryOf("rep-3", "已读完的组"), group: { factId: "f2", additionalSourceCount: 1, reportCount: 2, memberIds: ["rep-3", "member-4"] } };

let web: WebServer;
let origin: string;
let chrome: Browser;
let failNextPage = false;
let hasNewHead = false;
let withdrawn = false;
const headReads: string[] = [];

const api = fakeApi((url, res) => {
  const p = url.pathname;
  if (p === "/api/site/items/revocable") {
    res.setHeader("Cache-Control", "no-store");
    if (withdrawn) { res.statusCode = 404; return {}; }
    return itemDetail({ id: "revocable", title: "仅限授权期间展示的样例标题" });
  }
  if (p === "/api/site/topics") return { groups: [], topics: [] };
  if (p === "/api/site/hot") return { computedAt: at, windowHours: 48, entries: [] };
  if (p === "/api/site/timeline") {
    const tag = url.searchParams.get("tag");
    const cursor = url.searchParams.get("cursor");
    if (tag === "revocable") {
      res.setHeader("Cache-Control", "no-store");
      return { filters: { channel: "all", category: null, tag }, cards: withdrawn ? [] : [card("revocable", "仅限授权期间展示的样例标题")], nextCursor: null, dayCounts: {}, hot: null };
    }
    if (tag === "notify") {
      headReads.push(url.search);
      return { filters: { channel: "all", category: url.searchParams.get("category"), tag }, cards: [...(hasNewHead ? [card("new-head", "新发布的平台规则")] : []), card("existing-head", "当前正在读的平台规则")], nextCursor: hasNewHead ? "head-cursor-not-old-tail" : null, hot: null, dayCounts: { "2026-10-04": hasNewHead ? 2 : 1 } };
    }
    if (tag === "boundary") {
      const n = cursor ? Number(cursor) : 1;
      return { filters: { channel: "all", category: null, tag }, cards: [card(`boundary-${n}`, `批次 ${n}`)], nextCursor: n < 5 ? String(n + 1) : null, hot: null, dayCounts: { "2026-10-04": 5 } };
    }
    if (tag === "group") {
      return { filters: { channel: "all", category: null, tag: "group" }, cards: [groupCard, readGroupCard], nextCursor: null, hot: null, dayCounts: { "2026-10-04": 2 } };
    }
    if (tag === "read") {
      return { filters: { channel: "all", category: null, tag: "read" }, cards: [card("c1", "第一页文章甲")], nextCursor: null, hot: null, dayCounts: { "2026-10-04": 1 } };
    }
    if (cursor === "p2") {
      if (failNextPage) { res.statusCode = 503; return { code: "unavailable" }; }
      return { filters: { channel: "all", category: null, tag: null }, cards: [card("c3", "第二页文章甲", earlier), card("c4", "第二页文章乙", earlier)], nextCursor: null, hot: null, dayCounts: { "2026-10-03": 2 } };
    }
    return { filters: { channel: "all", category: null, tag: null }, cards: [card("c1", "第一页文章甲"), card("c2", "第一页文章乙")], nextCursor: "p2", hot: null, dayCounts: { "2026-10-04": 2 } };
  }
  if (p === "/api/site/groups/f1/reports") {
    const report = (id: string, title: string) => ({ id, title, source: { name: "Fixture" }, timelineAt: at, originalUrl: `https://example.org/${id}` });
    return { factId: "f1", reports: [report("rep-1", "代表文章"), report("member-2", "组内未读报道"), report("other-5", "组内已读报道")] };
  }
  if (p.startsWith("/api/site/items/")) {
    const id = p.split("/").at(-1)!;
    return itemDetail({ id, title: `文章 ${id}`, originalTitle: `文章 ${id}` });
  }
});

before(async () => {
  const started = await Promise.allSettled([
    startWebServer(api).then((w) => { web = w; origin = w.origin; }),
    chromium.launch({ channel: "chromium" }).then((b) => { chrome = b; }),
  ]);
  for (const result of started) if (result.status === "rejected") throw result.reason;
});

after(async () => {
  await chrome?.close();
  await web?.stop();
});

/** A reader who has already opened these reports, in this browser only. */
async function readerWith(read: string[]) {
  const context = await chrome.newContext();
  await context.addInitScript((ids) => {
    try { window.localStorage.setItem("aihot-read-items", JSON.stringify(ids)); } catch { /* storage unavailable */ }
  }, read);
  return context;
}

test("an all-read page keeps paging, then hides the read cards and shows the unread one", async () => {
  const context = await readerWith(["c1", "c2"]);
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/`);
    await expect(page.getByRole("link", { name: "第一页文章甲", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "只看未读" }).click();
    // Both loaded cards are read: the list pages on by itself and lands on the unread report.
    await expect(page.getByRole("link", { name: "第二页文章甲", exact: true })).toBeVisible();
    assert.equal(await page.getByRole("link", { name: "第一页文章甲", exact: true }).count(), 0, "a read card is hidden");
    assert.equal(await page.getByRole("button", { name: "只看未读" }).getAttribute("aria-pressed"), "true");
  } finally {
    await context.close();
  }
});

test("a page that fails to load offers a retry that keeps the filter", async () => {
  const context = await readerWith(["c1", "c2"]);
  const page = await context.newPage();
  failNextPage = true;
  try {
    await page.goto(`${origin}/`);
    await expect(page.getByRole("link", { name: "第一页文章甲", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "只看未读" }).click();
    const retry = page.getByRole("button", { name: "加载失败，点此重试" });
    await expect(retry).toBeVisible();
    failNextPage = false;
    await retry.click();
    await expect(page.getByRole("link", { name: "第二页文章甲", exact: true })).toBeVisible();
    assert.equal(await page.getByRole("button", { name: "只看未读" }).getAttribute("aria-pressed"), "true", "retrying keeps the filter");
  } finally {
    failNextPage = false;
    await context.close();
  }
});

test("returning to the list keeps the filter and finds the unread report again", async () => {
  const context = await readerWith(["c1", "c2"]);
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/`);
    await expect(page.getByRole("link", { name: "第一页文章甲", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "只看未读" }).click();
    const opened = page.getByRole("link", { name: "第二页文章甲", exact: true });
    await expect(opened).toBeVisible();
    // Opening a card marks it read in this browser, so the return has to find the other unread one.
    await opened.click();
    await expect(page.getByText("固定正文", { exact: true })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("button", { name: "只看未读" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("link", { name: "第二页文章乙", exact: true })).toBeVisible();
    assert.equal(await page.getByRole("link", { name: "第二页文章甲", exact: true }).count(), 0, "the report just opened stays hidden");
  } finally {
    await context.close();
  }
});

test("a group stays while any selected report in it is unread, and goes once all are read", async () => {
  const context = await readerWith(["rep-1", "rep-3", "member-4"]);
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/?tag=group`);
    await expect(page.getByRole("link", { name: "代表文章", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "只看未读" }).click();
    await expect(page.getByRole("link", { name: "代表文章", exact: true })).toBeVisible();
    assert.equal(await page.getByRole("link", { name: "已读完的组", exact: true }).count(), 0, "a fully read group is hidden");
  } finally {
    await context.close();
  }
});

// A group kept for its unread reports must not look read, and opening it shows which reports are
// still unread (read ones in the same grey as read cards).
for (const phone of [false, true]) test(`a kept group is not greyed and its ${phone ? "sheet" : "expansion"} marks the unread reports`, async () => {
  const context = await readerWith(["rep-1", "other-5"]);
  const page = await context.newPage();
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1280, height: 900 });
  // The title text itself is drawn in the read grey (the source line beside it always is).
  const greyed = (name: string) => page.evaluate((text) => {
    const node = [...document.querySelectorAll("a, a *")].find((e) => e.childElementCount === 0 && e.textContent === text && (e as HTMLElement).offsetParent)!;
    const probe = document.body.appendChild(Object.assign(document.createElement("span"), { className: "text-ink-4" }));
    const grey = getComputedStyle(probe).color;
    probe.remove();
    return getComputedStyle(node).color === grey;
  }, name);
  try {
    await page.goto(`${origin}/?tag=group`);
    await page.getByRole("button", { name: "只看未读" }).click();
    const title = page.getByRole("heading", { name: "代表文章" });
    await expect(title).toBeVisible();
    assert.equal(await greyed("代表文章"), false, "the kept group's card is not greyed");
    await page.locator("article", { has: title }).getByRole("button", { name: "另外 1 家也报道了" }).filter({ visible: true }).click();
    await expect(page.getByText("组内未读报道", { exact: true }).filter({ visible: true })).toBeVisible();
    assert.equal(await greyed("组内未读报道"), false, "an unread report keeps the normal colour");
    assert.equal(await greyed("组内已读报道"), true, "a read report is grey");
  } finally {
    await context.close();
  }
});

test("with everything read and no more pages, the filter says so instead of looking empty", async () => {
  const context = await readerWith(["c1"]);
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/?tag=read`);
    await expect(page.getByRole("link", { name: "第一页文章甲", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "只看未读" }).click();
    await expect(page.getByText("没有未读的精选内容", { exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("all-read pages stop at the automatic bound and can continue manually without changing local records", async () => {
  const context = await readerWith(["boundary-1", "boundary-2", "boundary-3", "boundary-4"]);
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/?tag=boundary`);
    const raw = await page.evaluate(() => localStorage.getItem("aihot-read-items"));
    await page.getByRole("button", { name: "只看未读" }).click();
    const more = page.getByRole("button", { name: "加载更多", exact: true });
    await expect(more).toBeVisible();
    await more.click();
    await expect(more).toBeVisible();
    await expect(page.getByText("这批精选都读过了", { exact: true })).toBeVisible();
    await more.click();
    await expect(page.getByRole("link", { name: "批次 5", exact: true })).toBeVisible();
    assert.equal(await page.evaluate(() => localStorage.getItem("aihot-read-items")), raw);
  } finally { await context.close(); }
});


test("Done marks the whole known group without opening it and undo preserves earlier reads", async () => {
  const context = await readerWith(["rep-1", "rep-3", "member-4"]);
  const page = await context.newPage();
  try {
    await visit(page, `${origin}/?tag=group`);
    await expect(page.getByRole("link", { name: "代表文章", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "只看未读" }).click();
    await page.locator('[data-item-id="rep-1"]').getByRole("button", { name: "整组标记为已读" }).click();
    await expect(page.getByRole("link", { name: "代表文章", exact: true })).toHaveCount(0);
    assert.equal(new URL(page.url()).pathname, "/", "Done must not trigger the whole-card article link");
    const marked = await page.evaluate(() => JSON.parse(localStorage.getItem("aihot-read-items")!));
    assert.ok(marked.includes("member-2"));
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await expect(page.getByRole("link", { name: "代表文章", exact: true })).toBeVisible();
    const undone = await page.evaluate(() => JSON.parse(localStorage.getItem("aihot-read-items")!));
    assert.ok(undone.includes("rep-1"));
    assert.ok(!undone.includes("member-2"));
  } finally { await context.close(); }
});

test("a filtered read-only head poll only notifies until the reader applies it", async () => {
  const context = await readerWith([]);
  const page = await context.newPage();
  try {
    hasNewHead = false;
    await visit(page, `${origin}/?tag=notify&category=platform-rules`);
    await expect(page.getByRole("link", { name: "当前正在读的平台规则", exact: true })).toBeVisible();
    const before = headReads.length;
    hasNewHead = true;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByRole("button", { name: "查看新内容", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "新发布的平台规则", exact: true })).toHaveCount(0);
    assert.ok(headReads.length > before);
    const polled = new URLSearchParams(headReads.at(-1));
    assert.equal(polled.get("tag"), "notify");
    assert.equal(polled.get("category"), "platform-rules");
    assert.equal(polled.has("cursor"), false);
    assert.equal(await page.evaluate(() => localStorage.getItem("aihot-read-items")), "[]");
    await page.getByRole("button", { name: "查看新内容", exact: true }).click();
    await expect(page.getByRole("link", { name: "新发布的平台规则", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "当前正在读的平台规则", exact: true })).toBeVisible();
    await expect(page.getByText("已经到底了", { exact: true })).toBeVisible();
  } finally { hasNewHead = false; await context.close(); }
});

test("browser back rechecks a withdrawn card and leaves its protected title out of session snapshots", async () => {
  withdrawn = false;
  const page = await chrome.newPage();
  try {
    await visit(page, origin + "/?tag=revocable");
    const report = page.getByRole("link", { name: "仅限授权期间展示的样例标题", exact: true });
    await expect(report).toBeVisible();
    await report.click();
    await expect(page).toHaveURL(/items\/revocable$/);
    await expect(page.getByRole("heading", { name: "仅限授权期间展示的样例标题" })).toBeVisible();
    assert.equal(await page.evaluate(() => Object.values(sessionStorage).join(" ").includes("仅限授权期间展示的样例标题")), false);
    withdrawn = true;
    await page.goBack();
    await expect(page).toHaveURL(/tag=revocable/);
    await expect(report).toHaveCount(0);
    const detail = await page.request.get(origin + "/items/revocable");
    assert.equal(detail.status(), 404);
    assert.ok(!(await detail.text()).includes("仅限授权期间展示的样例标题"));
  } finally {
    withdrawn = false;
    await page.close();
  }
});

test("saved local articles reveal only current approved copy and can be removed while unavailable", async () => {
  const page = await chrome.newPage();
  const id = "lr-" + "8".repeat(64);
  const hidden = "撤回前仅存浏览器的内容";
  try {
    await visit(page, origin);
    await page.evaluate(({ id, hidden }) => localStorage.setItem("aihot-starred-items", JSON.stringify([
      { id, title: hidden + "旧标题", summary: hidden + "旧摘要", sourceName: hidden + "旧来源" },
    ])), { id, hidden });
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let state: "public" | "error" | "unavailable" = "public";
    await page.route("**/api/site/items/availability?*", async route => {
      await hold;
      if (state === "error") return route.fulfill({ status: 503 });
      const result = state === "unavailable" ? { status: "unavailable" } : { status: "summary-only", sourceName: "核准来源",
        currentArticle: { title: "校正后的费用说明", summary: "平台已发出更正公告。", publishedAt: at } };
      await route.fulfill({ json: { [id]: result } });
    });
    await visit(page, origin + "/starred");
    await expect(page.getByText("正在核对这条收藏")).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText(hidden);
    release();
    await expect(page.getByRole("link", { name: "校正后的费用说明" })).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText(hidden);
    for (const [status, label] of [["error", "暂时无法核对这条收藏"], ["unavailable", "这条收藏已下架"]] as const) {
      state = status;
      await visit(page, origin + "/starred");
      await expect(page.getByText(label)).toBeVisible();
      await expect(page.getByRole("main")).not.toContainText(hidden);
      await expect(page.locator('a[href="/items/' + id + '"]')).toHaveCount(0);
    }
    await page.getByRole("button", { name: "取消收藏" }).click();
    await expect(page.getByText("还没有收藏内容。", { exact: false })).toBeVisible();
  } finally { await page.close(); }
});
