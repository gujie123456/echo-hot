import { editionAt, gate, tag } from "./setup.ts";
// A selected item released across the daily edition time must appear in the next issue exactly once.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { publishArticle, publishArticleTx } from "@aihot/backend/publication/publish";
import { composeDaily } from "@aihot/backend/reports/compose";
import { pendingDailySelections } from "@aihot/backend/publication/reports";
import { registerSite } from "../apps/api/src/routes/site.ts";
import Fastify from "fastify";
import { candidates } from "@aihot/backend/reports/edition";

const T = tag();
const SOURCE = `test-report-boundary-${T}`;

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at)
            VALUES (${SOURCE}, 'Report boundary test', 'rss', 'T1', 'editorial', '2100-01-01')`;
});
after(async () => {
  await stopBoss();
  await closeDb();
});

async function analyzed(label: string, timelineAt: Date): Promise<string> {
  const { articleId, backfill } = await upsertMaterial({
    sourceId: SOURCE,
    url: `https://example.com/report-boundary-${T}-${label}`,
    title: `Report boundary ${label}`,
    bodyText: `Report boundary ${label} body`,
    bodyStatus: "ok",
    publishedAt: timelineAt,
    discoveredAt: timelineAt,
    via: "fetch",
  });
  assert.equal(backfill, false);
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected)
            VALUES (${articleId}, 1, 'rule', 'pass', 'ai-commerce', ${`标题 ${label}`}, ${`摘要 ${label}`}, 90, true)`;
  return articleId;
}

async function selected(label: string, timelineAt: Date, releasedAt: Date): Promise<string> {
  const articleId = await analyzed(label, timelineAt);
  const published = await publishArticle(articleId, { now: releasedAt, releasedAt });
  assert.equal(published?.selected, true);
  return articleId;
}

test("reports assign delayed and boundary releases to the period readers first see them", async () => {
  const onTime = await selected("on-time", editionAt("daily", "2020-01-02", -120), editionAt("daily", "2020-01-02", -60));
  const delayed = await selected("delayed", editionAt("daily", "2020-01-02", -60), editionAt("daily", "2020-01-02", 120));
  const atBoundary = await selected("at-boundary", editionAt("daily", "2020-01-02", -60), editionAt("daily", "2020-01-02"));
  const groupedBefore = await analyzed("grouped-before", editionAt("daily", "2020-01-02", -120));
  await publishArticle(groupedBefore, { now: editionAt("daily", "2020-01-02", -120) });
  await sql`UPDATE articles SET grouping_status = 'complete', grouped_at = ${editionAt("daily", "2020-01-02", -60)} WHERE id = ${groupedBefore}`;
  await publishArticle(groupedBefore, { now: editionAt("daily", "2020-01-02", -50) });
  const groupedLate = await analyzed("grouped-late", editionAt("daily", "2020-01-02", -120));
  await publishArticle(groupedLate, { now: editionAt("daily", "2020-01-02", -120) }); // waits for identity confirmation
  await sql`UPDATE articles SET grouping_status = 'complete', grouped_at = ${editionAt("daily", "2020-01-02", -10)} WHERE id = ${groupedLate}`;
  const boundary = editionAt("daily", "2020-01-02");
  const previous = new Set((await candidates(editionAt("daily", "2020-01-01"), boundary)).map((c) => c.itemId));

  assert.equal(previous.has(onTime), true);
  assert.equal(previous.has(groupedBefore), true);
  for (const id of [delayed, atBoundary, groupedLate]) assert.equal(previous.has(id), false);

  await composeDaily("2020-01-02");
  await publishArticle(groupedLate, { now: editionAt("daily", "2020-01-02", 10) });
  const [release] = await sql<{ visible_after: Date }[]>`SELECT visible_after FROM publications WHERE article_id = ${groupedLate}`;
  assert.equal(release!.visible_after.toISOString(), editionAt("daily", "2020-01-02", 10).toISOString());
  const next = new Set((await candidates(boundary, editionAt("daily", "2020-01-03"))).map((c) => c.itemId));
  assert.equal(next.has(onTime), false);
  assert.equal(next.has(groupedBefore), false);
  for (const id of [delayed, atBoundary, groupedLate]) assert.equal(next.has(id), true);
  await composeDaily("2020-01-03");
  const reports = await sql<{ key: string; content: { sections: Array<{ items: Array<{ itemId: string }> }>; flashes: Array<{ itemId: string }> } }[]>`
    SELECT key, content FROM reports WHERE kind = 'daily' AND key IN ('2020-01-02', '2020-01-03')`;
  // An issue carries an item as an entry or as a flash (one source fills at most two entries).
  const items = (key: string) => {
    const content = reports.find((r) => r.key === key)!.content;
    return new Set([...content.sections.flatMap((s) => s.items), ...content.flashes].map((i) => i.itemId));
  };
  assert.equal(items("2020-01-02").has(onTime), true);
  assert.equal(items("2020-01-02").has(groupedBefore), true);
  assert.equal(items("2020-01-02").has(delayed), false);
  assert.equal(items("2020-01-02").has(atBoundary), false);
  assert.equal(items("2020-01-02").has(groupedLate), false);
  assert.equal(items("2020-01-03").has(onTime), false);
  assert.equal(items("2020-01-03").has(groupedBefore), false);
  assert.equal(items("2020-01-03").has(delayed), true);
  assert.equal(items("2020-01-03").has(atBoundary), true);
  assert.equal(items("2020-01-03").has(groupedLate), true);
});

test("a quarantined selected article does not prevent its public sibling from reaching the daily", async () => {
  const date = "2020-04-12";
  const at = editionAt("daily", date, -300);
  const allowed = await selected("public-news", at, at);
  const disputed = await selected("quarantined", at, at);
  await sql`UPDATE publications SET impact = ${sql.json({ schemaVersion: 1, facts: [{ highRisk: true, status: "unverified" }], failedReasons: ["needs_review"] })} WHERE article_id = ${disputed}`;
  const result = await composeDaily(date);
  assert.equal(result.entries, 1);
  const [row] = await sql`SELECT content FROM reports WHERE kind='daily' AND key=${date}`;
  assert.equal(row!.content.leadItemId, allowed);
  assert.deepEqual(row!.content.quality.citationIds, [allowed]);
});

/** Observe an actual PostgreSQL lock wait before advancing the clock or releasing the transaction. */
async function waitForBlocked(blocker: number, operation: Promise<unknown>) {
  const deadline = performance.now() + 5_000;
  while (!(await sql`SELECT 1 FROM pg_stat_activity WHERE ${blocker} = ANY(pg_blocking_pids(pid))`)[0]) {
    if (performance.now() >= deadline) assert.fail("operation did not wait for the held transaction");
    await Promise.race([operation.then(() => assert.fail("operation finished before the held transaction committed")), delay(10)]);
  }
}

for (const lock of ["article", "fact seat", "report snapshot"] as const) {
  test(`a release waiting for the ${lock} lock uses the time after the cutoff`, async (t) => {
    const id = await analyzed(`waiting-${lock}`, editionAt("daily", "2020-01-02", -120));
    await publishArticle(id, { now: editionAt("daily", "2020-01-02", -120) });
    await sql`UPDATE articles SET grouping_status = 'complete', grouped_at = ${editionAt("daily", "2020-01-02", -60)} WHERE id = ${id}`;
    const [fact] = lock === "fact seat" ? await sql<{ id: number }[]>`INSERT INTO facts (public_id, title) VALUES (${`report-seat-${T}`}, 'fact') RETURNING id` : [];
    if (fact) await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${fact.id}, ${id}, 'report')`;
    const acquired = gate<number>();
    const release = gate();
    const holding = sql.begin(async (tx) => {
      if (lock === "article") await tx`SELECT 1 FROM articles WHERE id = ${id} FOR UPDATE`;
      else if (fact) await tx`SELECT pg_advisory_xact_lock(hashtext(${`seat:${fact.id}`}))`;
      else await tx`SELECT pg_advisory_xact_lock(hashtext('report_candidates'))`;
      const [row] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      acquired.open(row!.pid);
      await release.promise;
    });
    let publication: Promise<unknown> | undefined;
    try {
      const pid = await Promise.race([acquired.promise, holding.then(() => assert.fail("lock holder exited before acquiring its lock"))]);
      t.mock.timers.enable({ apis: ["Date"], now: editionAt("daily", "2020-01-02", -1) });
      publication = publishArticle(id);
      await waitForBlocked(pid, publication);
      t.mock.timers.setTime(editionAt("daily", "2020-01-02", 10).getTime());
      release.open();
      await holding;
      await publication;

      const [published] = await sql<{ visible_after: Date; visible_at: Date }[]>`
        SELECT p.visible_after, l.visible_at FROM publications p JOIN selected_ledger l ON l.article_id = p.article_id
        WHERE p.article_id = ${id} ORDER BY l.seq DESC LIMIT 1`;
      assert.equal(published!.visible_after.toISOString(), editionAt("daily", "2020-01-02", 10).toISOString());
      assert.equal(published!.visible_at.toISOString(), published!.visible_after.toISOString());
      const boundary = editionAt("daily", "2020-01-02");
      assert.equal((await candidates(editionAt("daily", "2020-01-01"), boundary)).some((c) => c.itemId === id), false);
      assert.equal((await candidates(boundary, editionAt("daily", "2020-01-03"))).some((c) => c.itemId === id), true);
    } finally {
      release.open();
      await Promise.allSettled([holding, publication]);
    }
  });
}

test("daily composition waits for a pre-cutoff release to commit instead of losing it between issues", async (t) => {
  const id = await analyzed("commit-after-cutoff", editionAt("daily", "2020-01-04", -120));
  await publishArticle(id, { now: editionAt("daily", "2020-01-04", -120) });
  await sql`UPDATE articles SET grouping_status = 'complete', grouped_at = ${editionAt("daily", "2020-01-04", -60)} WHERE id = ${id}`;
  t.mock.timers.enable({ apis: ["Date"], now: editionAt("daily", "2020-01-04", -1) });
  const written = gate<number>();
  const commit = gate();
  const publication = sql.begin(async (tx) => {
    await publishArticleTx(tx, id);
    const [row] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    written.open(row!.pid);
    await commit.promise;
  });
  let report: ReturnType<typeof composeDaily> | undefined;
  try {
    const pid = await Promise.race([written.promise, publication.then(() => assert.fail("publication exited before the commit gate"))]);
    t.mock.timers.setTime(editionAt("daily", "2020-01-04", 10).getTime());
    report = composeDaily("2020-01-04");
    await waitForBlocked(pid, report);
    commit.open();
    await publication;
    await report;
    await assert.rejects(composeDaily("2020-01-05"), /nothing judged/);
    const reports = await sql<{ key: string; content: { sections: Array<{ items: Array<{ itemId: string }> }> } }[]>`
      SELECT key, content FROM reports WHERE kind = 'daily' AND key IN ('2020-01-04', '2020-01-05')`;
    const hasItem = (key: string) => reports.find((r) => r.key === key)!.content.sections.some((s) => s.items.some((item) => item.itemId === id));
    assert.equal(hasItem("2020-01-04"), true);
    assert.equal(reports.some((r) => r.key === "2020-01-05"), false);
    assert.equal((await candidates(editionAt("daily", "2020-01-04"), editionAt("daily", "2020-01-05"))).some((c) => c.itemId === id), false);
  } finally {
    commit.open();
    await Promise.allSettled([publication, report]);
  }
});


test("the live daily preview shows only released selections and rolls forward at the cutoff", async t => {
  const boundary = editionAt("daily", "2020-05-02");
  const current = new Date(+boundary - 120_000);
  t.mock.timers.enable({apis: ["Date"], now: current});
  const arrival = new Date(+current - 60_000);
  const live = await selected("preview-live", arrival, arrival);
  const duplicate = await selected("preview-duplicate", arrival, arrival);
  const backfill = await selected("preview-backfill", arrival, arrival);
  const ordinary = await selected("preview-ordinary", arrival, arrival);
  const future = await selected("preview-future", arrival, new Date(+boundary + 60_000));
  const held = await selected("preview-held", arrival, arrival);
  await sql`UPDATE publications SET backfill = true WHERE article_id = ${backfill}`;
  await sql`UPDATE publications SET selected = false WHERE article_id = ${ordinary}`;
  await sql`UPDATE publications SET eligible = false WHERE article_id = ${held}`;
  const [fact] = await sql<{id: number}[]>`INSERT INTO facts(public_id,title) VALUES (${`preview-${T}`},'One verified event') RETURNING id`;
  for (const id of [live, duplicate]) {
    await sql`INSERT INTO fact_articles(fact_id,article_id,role) VALUES (${fact!.id},${id},'report')`;
    await sql`UPDATE publications SET fact_id = ${fact!.id} WHERE article_id = ${id}`;
  }
  const app = Fastify();
  registerSite(app);
  t.after(() => app.close());
  const countReports = async () => (await sql`SELECT count(*)::int AS n FROM reports`)[0]!.n;
  const before = await countReports();
  const response = await app.inject({url: "/api/site/reports/daily/latest-page"});
  assert.equal(response.statusCode, 200, response.body);
  const pending = response.json().pendingSelections;
  assert.equal(pending.cutoffAt, boundary.toISOString());
  assert.equal(pending.judgedReports, 3, "count allowed current reports, including those that did not enter the selection");
  assert.equal(pending.items.length, 1);
  assert.ok([live, duplicate].includes(pending.items[0].itemId));
  assert.ok(pending.items[0].summary && pending.items[0].sourceUrl);
  const etag = response.headers.etag;
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id IN ${sql([live, duplicate])}`;
  const withdrawn = await app.inject({url: "/api/site/reports/daily/latest-page", headers: {"if-none-match": etag}});
  assert.equal(withdrawn.statusCode, 200);
  assert.deepEqual(withdrawn.json().pendingSelections.items, []);
  assert.equal(withdrawn.json().pendingSelections.judgedReports, 1, "withdrawn, held, future and backfill material do not affect the count");
  t.mock.timers.setTime(+boundary - 1000);
  assert.match(String((await app.inject({url: "/api/site/reports/daily/latest-page"})).headers["cache-control"]), /max-age=1(?:,|$)/);
  t.mock.timers.setTime(+boundary);
  assert.equal((await pendingDailySelections()).cutoffAt, editionAt("daily", "2020-05-03").toISOString());
  assert.deepEqual((await pendingDailySelections()).items, []);
  t.mock.timers.setTime(+boundary + 120_000);
  assert.deepEqual((await pendingDailySelections()).items.map(i => i.itemId), [future]);
  assert.equal(await countReports(), before, "a preview read never creates or edits an issue");
});


test("a pending selection already cited by the previous issue stays out of the next preview", async t => {
  t.mock.timers.enable({apis: ["Date"], now: editionAt("daily", "2020-06-02", -60)});
  const at = editionAt("daily", "2020-06-01", 60);
  const id = await selected("preview-covered", at, at);
  const before = await pendingDailySelections();
  assert.ok(before.items.some(item => item.itemId === id));
  const content = {sections: [{label: "Covered earlier", items: [{itemId: id, title: "Already covered"}]}]};
  await sql`INSERT INTO reports(kind,key,window_start,window_end,content,generated_at,origin)
    VALUES ('daily','2020-06-01',${new Date(+at - 86400_000)},${at},${sql.json(content)},${at},'manual')`;
  assert.ok(!(await pendingDailySelections()).items.some(item => item.itemId === id));
});
