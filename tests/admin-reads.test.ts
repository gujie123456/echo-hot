// The source list shows each source's health and why it fails, failing sources first.
import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { contentChain, searchContent } from "@aihot/backend/admin/content";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { listSources } from "@aihot/backend/admin/sources";

after(closeDb);

test("the source list shows health and the failure reason, failing sources first", async () => {
  await sql`INSERT INTO sources (id, name, kind, health, fail_count, last_error) VALUES
    ('list-ok', 'List A', 'rss', 'ok', 0, NULL), ('list-failing', 'List B', 'rss', 'failing', 6, 'HTTP 503')`;
  const { rows, totals } = await listSources({ q: "List" });
  assert.deepEqual(rows.map(({ id, health, fail_count, last_error }) => ({ id, health, fail_count, last_error })), [
    { id: "list-failing", health: "failing", fail_count: 6, last_error: "HTTP 503" },
    { id: "list-ok", health: "ok", fail_count: 0, last_error: null },
  ]);
  assert.equal(totals.failing, 1);
});

test("operators can find what relevance screening stopped and read the original model reason", async () => {
  const sourceId = "admin-screening-review";
  await sql`INSERT INTO sources (id, name, kind) VALUES (${sourceId}, '来源', 'rss')`;
  const article = async (slug: string) => (await upsertMaterial({
    sourceId, url: `https://example.org/${slug}`, title: `审阅候选 ${slug}`, via: "fetch",
    bodyText: "可核对的原文", bodyStatus: "ok", publishedAt: new Date(),
  })).articleId;
  const blocked = await article("postal"), pending = await article("retail");
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, output)
    VALUES (${blocked}, 1, 'model', 'block', ${sql.json({ prefilter: { label: "BLOCK", reason: "未发现与零售相关的材料" } })})`;
  await sql`UPDATE articles SET processing_state = 'blocked' WHERE id = ${blocked}`;
  assert.deepEqual(await searchContent(""), []);
  assert.deepEqual((await searchContent("", true)).map(r => r.id), [blocked]);
  assert.deepEqual((await searchContent("审阅候选", true)).map(r => r.id), [blocked]);
  assert.equal((await searchContent("https://example.org/retail", true)).length, 0);
  assert.equal((await searchContent(pending))[0]?.id, pending);
  assert.equal((await contentChain(blocked))?.analyses[0]?.prefilter_reason, "未发现与零售相关的材料");
  await sql`UPDATE articles SET processing_state = 'analyzed' WHERE id = ${blocked}`;
  assert.equal((await searchContent("", true)).length, 0);
});
