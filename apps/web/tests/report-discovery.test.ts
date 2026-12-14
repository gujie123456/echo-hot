// Production SSR with a local health stub. Failure case: machine entry points for weekly and monthly
// reports exist but cannot be found from the access page.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import * as cheerio from 'cheerio';
import { MCP_TOOL_NAMES } from '@aihot/contracts/mcp';
import { fakeApi, startWebServer, type WebServer } from './web-server.ts';

let web: WebServer;
const api = fakeApi((url) => (url.pathname === '/api/health' ? { ok: true } : undefined));
before(async () => { web = await startWebServer(api); });
after(() => web.stop());

for (const [tab, names] of [
  ['rss', ['/feed/daily.xml', '/feed/weekly.xml', '/feed/monthly.xml']],
  ['api', ['/api/v1/dailies/latest', '/api/v1/weeklies/latest', '/api/v1/monthlies/latest']],
  ['mcp', [MCP_TOOL_NAMES.daily, MCP_TOOL_NAMES.weekly, MCP_TOOL_NAMES.monthly]],
] as const) {
  test(`the ${tab} panel exposes all report entry points`, async () => {
    const response = await fetch(`${web.origin}/agent?tab=${tab}`);
    assert.equal(response.status, 200, web.logs());
    const panel = cheerio.load(await response.text())('#agent-panel').text();
    for (const name of names) assert.ok(panel.includes(name), `${tab} panel omits ${name}`);
  });
}

test("readers can reach the commerce AI directory from the site navigation and their personal page", async () => {
  const response = await fetch(web.origin + "/more");
  assert.equal(response.status, 200, web.logs());
  const $ = cheerio.load(await response.text());
  for (const nav of $('nav[aria-label="主导航"], nav[aria-label="底部导航"]').toArray()) {
    assert.equal($(nav).find('a[href="/commerce-ai"]').length, 1);
    assert.equal($(nav).find('a[href="/daily"]').length, 1);
  }
  assert.equal($('#main a[href="/commerce-ai"]').length, 1);
  assert.equal($('#main a[href="/starred"]').length, 1);
});
