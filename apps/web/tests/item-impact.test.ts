// Public impact panels show only stored fields and respect redacted source evidence.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium, expect, type Browser } from "@playwright/test";
import type { ImpactAnalysis } from "@aihot/contracts/impact";
import { fakeApi, itemDetail, startWebServer, visit, type WebServer } from "./web-server.ts";

const impact: ImpactAnalysis = {
  schemaVersion: 1, dimensions: ["规则与合规"], platforms: ["淘宝天猫"], objects: ["平台商家"],
  dates: [{ kind: "effective", value: null, text: "下月生效", evidence: [], status: "unverified", failedReasons: ["未提供绝对日期"] }],
  facts: [{ text: "平台公布一项规则", confidence: "high", highRisk: false, evidence: [{ location: "body", quote: "", sourceUrl: "https://example.org/licensed-source" }], status: "verified", failedReasons: [], informational: false }],
  inferences: [{ text: "可能需要调整流程", confidence: "low", highRisk: false, evidence: [], status: "unverified", failedReasons: [], informational: true }],
  recommendations: [], risks: [], status: "unverified", failedReasons: [],
};
const api = fakeApi((url) => {
  if (url.pathname === "/api/site/items/calendar") return itemDetail({
    id: "calendar", title: "测试平台调整商家费率：" + "一项已确认的变更".repeat(5),
    officialEvidence: { quote: "平台公告,细则;另附。\n本期调整日为 2028-02-29。", reports: [],
      effectiveDate: { day: "2028-02-29", phase: "announced", checkedAt: "2026-11-07T16:00:00+08:00" } },
  });
  if (url.pathname === "/api/site/items/consultation") return itemDetail({
    id: "consultation", title: "规则草案征求意见",
    impact: { ...impact, dates: [{ kind: "effective", value: "2028-02-29", text: "草案拟于 2028-02-29 生效", evidence: [], status: "verified", failedReasons: [] }] },
  });
  if (url.pathname === "/api/site/items/impact") return itemDetail({ id: "impact", title: "影响展示检查", impact });
  if (url.pathname === "/api/site/items/legacy") return itemDetail({ id: "legacy", title: "历史记录检查", impact: null });
});
let web: WebServer;
let browser: Browser;
before(async () => { web = await startWebServer(api); browser = await chromium.launch({ channel: "chromium" }); });
after(async () => { await browser?.close(); await web?.stop(); });

test("impact separates facts from advice, does not infer dates, and retains links for redacted evidence", async () => {
  const page = await browser.newPage();
  try {
    await visit(page, `${web.origin}/items/impact`);
    const panel = page.getByRole("region", { name: "影响分析", exact: true });
    await expect(panel.getByText("日期未明确", { exact: false })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "事实", exact: true })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "推断", exact: true })).toBeVisible();
    await expect(panel.getByText("参考信息，不是已确认事实", { exact: true })).toBeVisible();
    await panel.getByText("查看原文依据（1）", { exact: true }).click();
    await expect(panel.getByText("此处不公开原文引句，请通过原文链接核对。", { exact: true })).toBeVisible();
    await expect(panel.getByRole("link", { name: "打开对应原文 ↗", exact: true })).toHaveAttribute("href", "https://example.org/licensed-source");
    await expect(panel.getByText(/引句匹配仅说明原文存在，不代表结论/)).toBeVisible();
  } finally { await page.close(); }
});

test("legacy impact absence is explicit rather than fabricated", async () => {
  const page = await browser.newPage();
  try {
    await visit(page, `${web.origin}/items/legacy`);
    const panel = page.getByRole("region", { name: "影响分析", exact: true });
    await expect(panel.getByText(/本条暂无影响分析/)).toBeVisible();
    await expect(panel.getByRole("heading", { name: "事实", exact: true })).toHaveCount(0);
  } finally { await page.close(); }
});

test("official effective dates download from the keyboard as stable all-day events across time zones", async () => {
  let firstDownload: string | undefined;
  for (const timezoneId of ["America/Los_Angeles", "Asia/Shanghai"]) {
    const context = await browser.newContext({ timezoneId, acceptDownloads: true });
    try {
      const page = await context.newPage();
      await visit(page, `${web.origin}/items/calendar`);
      const link = page.getByRole("link", { name: "加入生效日历" });
      await link.focus();
      const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Enter")]);
      assert.equal(download.suggestedFilename(), "echo-hot-2028-02-29.ics");
      const contents = await readFile((await download.path())!, "utf8");
      assert.ok(contents.endsWith("END:VCALENDAR\r\n"));
      assert.doesNotMatch(contents.replaceAll("\r\n", ""), /[\r\n]/);
      assert.ok(contents.split("\r\n").every(line => Buffer.byteLength(line, "utf8") <= 75));
      const unfolded = contents.replaceAll("\r\n ", "");
      assert.ok(unfolded.includes("UID:calendar.effective@echo-hot\r\n"));
      assert.ok(unfolded.includes("DTSTAMP:20261107T080000Z\r\n"));
      assert.ok(unfolded.includes("DTSTART;VALUE=DATE:20280229\r\nDTEND;VALUE=DATE:20280301\r\n"));
      assert.ok(unfolded.includes("平台公告\\,细则\\;另附。\\n本期调整日为 2028-02-29。"));
      assert.ok(unfolded.includes("URL:https://example.org/article\r\n"));
      if (firstDownload) assert.equal(contents, firstDownload);
      firstDownload = contents;
      await visit(page, `${web.origin}/items/consultation`);
      await expect(link).toHaveCount(0);
    } finally { await context.close(); }
  }
});
