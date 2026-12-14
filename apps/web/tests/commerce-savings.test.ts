import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { estimateSavings } from "../app/features/commerce/savings.ts";
import { applications } from "../../../modules/commerce-desk/applications.ts";
import { fakeApi, startWebServer, visit } from "./web-server.ts";

const example = { tasks:"100", before:"20", after:"10", hourly:"120", fee:"500" };

test("merchant savings and break-even use the entered labor cost, including review time", () => {
  assert.deepEqual(estimateSavings(example), {netCents:150000n, breakEven:25n});
  assert.deepEqual(estimateSavings({...example, tasks:"0"}), {netCents:-50000n, breakEven:25n});
  assert.deepEqual(estimateSavings({...example, before:"10", fee:"0"}), {netCents:0n, breakEven:0n});
  assert.deepEqual(estimateSavings({...example, after:"30", fee:"0"}), {netCents:-200000n, breakEven:null});
  assert.deepEqual(estimateSavings({...example, hourly:"0"}), {netCents:-50000n, breakEven:null});
  assert.equal(estimateSavings({...example, fee:"0"})!.breakEven,0n);
  const decimals = {tasks:"3", before:"0.3", after:"0.2", hourly:"60", fee:"0.30"};
  assert.deepEqual(estimateSavings(decimals), {netCents:0n, breakEven:3n});
  assert.deepEqual(estimateSavings({...decimals,fee:"0.31"}), {netCents:-1n, breakEven:4n});
  for(const invalid of [{fee:""}, {after:"-1"}, {tasks:"1.5"}, {hourly:"1e2"}, {before:"0.001"}]) {
    assert.equal(estimateSavings({...example,...invalid}),null);
  }
});

test("the calculator accepts personal estimates only on time-measurable applications", async () => {
  const api = fakeApi(url => url.pathname === "/api/site/commerce-ai" ? {items:applications}
    : url.pathname === "/api/site/timeline" ? {cards:[]} : undefined);
  const web=await startWebServer(api);
  try {
    const browser=await chromium.launch({channel:"chromium"});
    try {
      const page=await browser.newPage({viewport:{width:390,height:844}});
      const entry=applications.find(a=>a.workflow==="内容制作")!;
      await visit(page,web.origin+"/commerce-ai?app="+entry.slug);
      const tool=page.locator("details").filter({has:page.getByText("试算这项应用是否省钱",{exact:true})});
      await tool.locator("summary").focus();
      await page.keyboard.press("Enter");
      await expect(tool.getByText("填完整五项数据后查看试算结果。")).toBeVisible();
      const values = [example.tasks,example.before,example.after,example.hourly,example.fee];
      const fields=tool.getByRole("textbox");
      for(let i=0;i<values.length;i++) await fields.nth(i).fill(values[i]!);
      await expect(tool.locator("dd").first()).toHaveText("1,500.00 元");
      await expect(tool.locator("dd").last()).toHaveText("25 次/月");
      await fields.nth(0).fill("-1");
      await expect(tool.getByText("请填零或正整数。")).toBeVisible();
      await expect(tool.locator("dd")).toHaveCount(0);
      const consumer=applications.find(a=>a.workflow==="商品发现")!;
      await page.goto(web.origin+"/commerce-ai?app="+consumer.slug);
      await expect(page.getByText("试算这项应用是否省钱")).toHaveCount(0);
    } finally { await browser.close(); }
  } finally { await web.stop(); }
});
