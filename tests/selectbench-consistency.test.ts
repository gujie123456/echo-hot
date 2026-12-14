import { pointModels, stub } from "./setup.ts";
import { permitEvalSource, priceEvalModel } from "./eval-fixtures.ts";
import { unlock } from "../modules/operating-policy/budget.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { analysisStep } from "./analysis-steps.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import Fastify from "fastify";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { importSelectBenchRun, selectBenchRun } from "@aihot/backend/admin/selectbench";
import { registerAdmin } from "../apps/api/src/routes/admin.ts";

const app = Fastify({ logger: false });
config.devAdmin = { displayName: "SelectBench consistency test" };
config.environmentName = "development";
registerAdmin(app);
after(async () => { await app.close(); await closeDb(); });

const item = { caseId: "shared-case", title: "A report", gold: "select", decision: "select" };
const counts = async () => (await sql`SELECT (SELECT count(*)::int FROM selectbench_runs) AS runs,
  (SELECT count(*)::int FROM selectbench_results) AS cases, (SELECT count(*)::int FROM audit_log) AS audits`)[0];

test("conflicting gold for a shared case returns 400 before any report writes", async (t) => {
  for (const gold of ["reject", "either"]) {
    await t.test(gold, async () => {
      const before = await counts();
      const response = await app.inject({ method: "POST", url: "/api/admin/selectbench/import",
        headers: { "x-csrf-token": "dev" }, payload: { label: "Conflicting gold", report: { models: {
          first: { summary: { n: 1 }, cases: [item] },
          second: { summary: { n: 1 }, cases: [{ ...item, gold, decision: "reject" }] },
        } } } });
      assert.equal(response.statusCode, 400, response.body);
      assert.match(response.json().detail, /second.*shared-case.*conflicting gold/);
      assert.deepEqual(await counts(), before);
    });
  }
});

test("every invalid report returns 400 before any report writes", async (t) => {
  const reports: Record<string, unknown> = {
    "no summaries": { models: { first: { cases: [item] } } },
    "cases not an array": { models: { first: { summary: {}, cases: {} } } },
    "blank caseId": { models: { first: { summary: {}, cases: [{ ...item, caseId: " " }] } } },
    "duplicate caseId": { models: { first: { summary: {}, cases: [item, item] } } },
    "invalid gold": { models: { first: { summary: {}, cases: [{ ...item, gold: "SELECT" }] } } },
  };
  for (const [name, report] of Object.entries(reports)) {
    await t.test(name, async () => {
      const before = await counts();
      const response = await app.inject({ method: "POST", url: "/api/admin/selectbench/import",
        headers: { "x-csrf-token": "dev" }, payload: { label: name, report } });
      assert.equal(response.statusCode, 400, response.body);
      assert.deepEqual(await counts(), before);
    });
  }
});

test("shared gold keeps model disagreements and correct outcome filters comparable", async () => {
  const { id } = await importSelectBenchRun({ models: {
    first: { summary: {}, cases: [item, { ...item, caseId: "first-only", gold: "reject", decision: "reject" }] },
    second: { summary: {}, cases: [{ ...item, decision: "reject" }] },
    summaryOnly: { summary: {} },
  } }, "Compare", "test");
  const disagree = await selectBenchRun(id, { disagree: true });
  assert.equal(disagree!.rows.length, 1);
  assert.equal(disagree!.rows[0]!.gold, "select");
  assert.equal(disagree!.rows[0]!.by_model.first!.decision, "select");
  assert.equal(disagree!.rows[0]!.by_model.second!.decision, "reject");
  assert.deepEqual((await selectBenchRun(id, { model: "first", outcome: "tp" }))!.rows.map(r => r.case_id), ["shared-case"]);
  assert.deepEqual((await selectBenchRun(id, { model: "second", outcome: "fn" }))!.rows.map(r => r.case_id), ["shared-case"]);
  assert.equal((await selectBenchRun(id, {}))!.rows.length, 2);
});

test("selection and pair CLIs require live licences and prices, and use the identified articles", async (t) => {
  const requests: string[] = [];
  const provider = await stub((_hit, req) => {
    requests.push(req.body);
    const isPair = req.body.includes("【报道 A】");
    const reply = isPair ? { a: "Fee", b: "Fee", relation: "SAME_OCCURRENCE", confidence: 1, difference: "" }
      : analysisStep(req.body) === "prefilter" ? { label: "PASS", reason: "local fixture" } : { attentionScore: 90 };
    return { choices: [{ message: { content: JSON.stringify(reply) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
  });
  t.after(async () => provider.close());
  const env = { ...process.env, PREFILTER_MODEL: "deepseek-flash" };
  pointModels(provider.url, ["deepseek-flash"], env);

  for (const id of ["eval-first", "eval-second"]) {
    await sql`INSERT INTO sources(id,name,kind,tier) VALUES (${id},'Local paper','rss','T1')`;
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,body_status,body_text,discovered_at,timeline_at)
      VALUES (${id},${id},${id},${"https://fixture.invalid/"+id},'Article with the same title','ok','Original canonical evidence from local paper',now(),now())`;
  }
  const goldArticle = (id: string) => ({ caseId: id, articleId: id, material: { title: "DO-NOT-SEND-GOLD", sourceName: "Gold" }, sourceFacts: { sourceKind: "rss" }, gold: { decision: "select" } });
  const pairSide = (id: string) => ({ articleId: id, title: "DO-NOT-SEND-GOLD", source: "Gold" });
  const goldPair = { caseId: "pair", a: pairSide("eval-first"), b: pairSide("eval-second"), gold: { relation: "SAME_OCCURRENCE" } };
  async function cli(script: "selection" | "relations", rows: unknown[]) {
    const gold = path.join(tmpdir(), "eval-cli-" + script + ".jsonl");
    writeFileSync(gold, rows.map(row => JSON.stringify(row)).join("\n"));
    const args = ["scripts/eval-"+script+".ts", "--gold", gold, "--models", "deepseek-flash", "--concurrency", "1"];
    if (script === "selection") args.push("--no-import");
    const { stdout } = await promisify(execFile)(process.execPath, args, { env, timeout: 30_000 });
    const reportFile = /^report: (.+)$/m.exec(stdout)![1]!;
    const report = JSON.parse(readFileSync(reportFile, "utf8"));
    unlinkSync(reportFile);
    return report.models["deepseek-flash"].cases as Array<{ caseId: string; error: string | null; decision: string | null }>;
  }
  const both = [goldArticle("eval-first"), goldArticle("eval-second")];
  for (const run of [await cli("selection",both),await cli("relations",[goldPair])]) {
    assert.ok(run.every(row => row.error?.includes("authorized")));
  }
  assert.equal(provider.hits(), 0);
  for (const id of ["eval-first","eval-second"]) await permitEvalSource(id);
  assert.ok((await cli("selection",both)).every(row=>row.error), "unpriced provider");
  assert.equal(provider.hits(), 0, "no real or fake call on missing price");
  await priceEvalModel();
  await unlock("local-test","fictional price approved");
  assert.ok((await cli("selection",both)).every(row=>row.error===null && row.decision==="select"));
  assert.equal(provider.hits(), 6, "identical wording from two sources gets separate prefilter and score receipts");
  assert.equal((await cli("relations",[goldPair]))[0]!.decision, "SAME_OCCURRENCE");
  assert.equal(provider.hits(), 7);
  assert.ok(requests.every(body => !body.includes("DO-NOT-SEND-GOLD")), "only stored evidence reached the provider");
  assert.equal((await sql`SELECT count(*)::int AS n FROM echo_spend_reservations`)[0]!.n, 7);
  await permitEvalSource("eval-second","revoked");
  const replay = await cli("selection", both);
  assert.equal(replay.find(row=>row.caseId==="eval-first")!.decision,"select");
  assert.ok(replay.find(row=>row.caseId==="eval-second")!.error?.includes("authorized"));
  assert.ok((await cli("relations",[goldPair]))[0]!.error?.includes("authorized"));
  const unidentified = [{ ...goldArticle("eval-first"), articleId: undefined }];
  assert.match((await cli("selection",unidentified))[0]!.error ?? "", /articleId/);
  assert.equal(provider.hits(),7,"replays and missing provenance cannot reach the provider");
});
