// The existing source detail reviews rights independently, never inferring them from source flags.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, expect, type Browser } from "@playwright/test";
import type { AdminSourceDetail, BeforeJson } from "@aihot/contracts/admin";
import type { SourcePermission, SourcePermissionUpdate } from "@aihot/contracts/source-permissions";
import { FIXTURE_AT as at, fakeApi, startWebServer, visit, type WebServer } from "./web-server.ts";

const initial: SourcePermission = { sourceId: "rules", revision: 0, state: "pending", capabilities: [], evidence: "", validFrom: null, expiresAt: null, bodyRetentionDays: null, reviewedBy: null, reviewedAt: null, reason: "", updatedAt: at };
let permission = { ...initial };
let conflict = false;
const writes: Array<{ body: SourcePermissionUpdate; csrf: string | undefined }> = [];
const detail: BeforeJson<AdminSourceDetail> = {
  source: { id: "rules", name: "平台规则中心", kind: "rss", config: {}, tags: [], first_party: true, owner_entity_id: null, tier: "T1", selection_class: null, participation_mode: "editorial", uses: [], signal_group_id: null, interval_minutes: 60, site_fulltext: true, syndicate_fulltext: true, enabled: false, health: "ok", fail_count: 0, last_fetch_at: null, last_ok_at: null, last_error: null, cursor: null, next_fetch_at: null, created_at: at, updated_at: at },
  runs: [], items: [], stats: { total: 0, last7d: 0, selected: 0 }, history: [], republish: null, useLabels: {},
};
const api = fakeApi(async (url, res, req) => {
  if (url.pathname === "/api/admin/me") return { name: "Fixture admin", csrf: "fixture-csrf", dev: true };
  if (url.pathname === "/api/admin/nav-counts") return {};
  if (url.pathname === "/api/admin/sources/rules") return detail;
  if (url.pathname !== "/api/admin/source-permissions/rules") return;
  if (req.method !== "PUT") return permission;
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body: SourcePermissionUpdate = JSON.parse(Buffer.concat(chunks).toString());
  writes.push({ body, csrf: req.headers["x-csrf-token"] as string | undefined });
  if (conflict || body.expectedRevision !== permission.revision) { res.statusCode = 409; return { detail: "Source permissions changed; reload before reviewing again" }; }
  permission = { ...permission, ...body, revision: permission.revision + 1, reviewedBy: "Fixture admin", reviewedAt: at };
  return permission;
});
let web: WebServer;
let browser: Browser;
before(async () => { web = await startWebServer(api); browser = await chromium.launch({ channel: "chromium" }); });
after(async () => { await browser?.close(); await web?.stop(); });

test("permission review defaults deny, validates approval, saves only chosen rights and revokes with CAS", async () => {
  permission = { ...initial };
  writes.length = 0;
  const page = await browser.newPage();
  try {
    await visit(page, `${web.origin}/admin/sources/rules`);
    // Legacy fulltext flags are deliberately true: they must not pre-check any reviewed capability.
    const rights = page.getByRole("group", { name: "独立能力（未勾选即不授权）", exact: true });
    await expect(rights.getByRole("checkbox")).toHaveCount(8);
    assert.equal(await rights.getByRole("checkbox", { checked: true }).count(), 0);
    await page.getByRole("combobox", { name: "权限审核状态", exact: true }).selectOption("approved");
    await page.getByRole("button", { name: "保存权限审核", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("请填写本次审核或撤销的原因");
    await page.getByRole("textbox", { name: "权限操作原因", exact: true }).fill("核查授权文件");
    await page.getByRole("button", { name: "保存权限审核", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("批准前请提供授权证据");
    assert.equal(writes.length, 0);
    await rights.getByRole("checkbox", { name: "采集条目", exact: true }).check();
    await page.getByRole("textbox", { name: "授权证据", exact: true }).fill("Fixture written licence, collection only");
    await page.getByRole("textbox", { name: "权限生效时间", exact: true }).fill(new Date(Date.now() - 60_000).toISOString());
    await page.getByRole("textbox", { name: "权限到期时间", exact: true }).fill(new Date(Date.now() + 86_400_000).toISOString());
    await page.getByRole("spinbutton", { name: "正文保留天数", exact: true }).fill("7");
    await page.getByRole("button", { name: "保存权限审核", exact: true }).click();
    await expect(page.getByText("已批准 · 版本 1", { exact: true })).toBeVisible();
    assert.deepEqual(writes[0]!.body.capabilities, ["collect"]);
    assert.equal(writes[0]!.body.expectedRevision, 0);
    assert.equal(writes[0]!.body.bodyRetentionDays, 7);
    assert.equal(writes[0]!.csrf, "fixture-csrf");
    await page.getByRole("combobox", { name: "权限审核状态", exact: true }).selectOption("revoked");
    await page.getByRole("textbox", { name: "权限操作原因", exact: true }).fill("授权已撤回");
    await page.getByRole("button", { name: "保存权限审核", exact: true }).click();
    await expect(page.getByText("已撤销 · 版本 2", { exact: true })).toBeVisible();
    assert.deepEqual(writes[1]!.body.capabilities, []);
    assert.equal(writes[1]!.body.expectedRevision, 1);
  } finally { await page.close(); }
});

test("a conflict never displays a draft approval as saved", async () => {
  permission = { ...initial };
  conflict = true;
  const page = await browser.newPage();
  try {
    await visit(page, `${web.origin}/admin/sources/rules`);
    await page.getByRole("combobox", { name: "权限审核状态", exact: true }).selectOption("rejected");
    await page.getByRole("textbox", { name: "权限操作原因", exact: true }).fill("缺少证据");
    await page.getByRole("button", { name: "保存权限审核", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "未保存" })).toBeVisible();
    await expect(page.getByText("待审核 · 版本 0", { exact: true })).toBeVisible();
    assert.equal(permission.revision, 0);
  } finally { conflict = false; await page.close(); }
});
