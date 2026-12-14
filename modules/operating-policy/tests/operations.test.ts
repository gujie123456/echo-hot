import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { operatingFindings, retainOperatingData } from "../operations.ts";

const NOW = new Date("2026-11-05T08:00:00Z");
const originalDataDir = config.dataDir;
const testDataDir = await mkdtemp(path.join(tmpdir(), "echo-policy-tests-"));
config.dataDir = testDataDir;
const env = {
  DB_BACKUP_STORE_SECRET_ID: "local-fixture", DB_BACKUP_STORE_SECRET_KEY: "local-fixture",
  DB_BACKUP_STORE_BUCKET: "local-fixture", DB_BACKUP_STORE_REGION: "local-fixture",
  DB_BACKUP_STORE_DOMAIN: "backup.invalid", COLLECT_ENABLED: "true",
};
const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
Object.assign(process.env, env);
beforeEach(async () => {
  await sql`DELETE FROM settings WHERE key IN ('backup.last','echo.restore-drill.last','echo.operating-policy.stop')`;
  await sql`DELETE FROM fetch_runs`;
  await sql`INSERT INTO sources(id,name,kind,enabled,created_at,last_ok_at,fail_count)
    VALUES ('local-policy-source','Local fictional source','rss',true,${NOW},${NOW},0)
    ON CONFLICT(id) DO UPDATE SET enabled=true,created_at=${NOW},last_ok_at=${NOW},fail_count=0`;
});
after(async () => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  await closeDb();
  config.dataDir = originalDataDir;
  assert.equal(path.dirname(testDataDir), path.resolve(tmpdir()));
  assert.ok(path.basename(testDataDir).startsWith("echo-policy-tests-"));
  await rm(testDataDir, { recursive: true, force: true });
});

async function setting(key: string, value: Record<string, unknown>) {
  await sql`INSERT INTO settings(key,value,updated_by) VALUES (${key},${sql.json(value as never)},'local-tester')
    ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`;
}

test("one approved pool member's repeated failures, failure ratio, or silence can alert without fifty sources", async () => {
  const sourceKey = "echo:source:local-policy-source";
  assert.equal((await operatingFindings(NOW.getTime())).some(f => f.key === sourceKey), false);
  await sql`UPDATE sources SET fail_count=3 WHERE id='local-policy-source'`;
  assert.equal((await operatingFindings(NOW.getTime())).some(f => f.key === sourceKey), true);
  await sql`UPDATE sources SET fail_count=0 WHERE id='local-policy-source'`;
  for (const status of ["failed", "failed", "ok"]) {
    await sql`INSERT INTO fetch_runs(source_id,status,started_at) VALUES ('local-policy-source',${status},${NOW})`;
  }
  assert.equal((await operatingFindings(NOW.getTime())).some(f => f.key === sourceKey), true);
  await sql`DELETE FROM fetch_runs`;
  await sql`UPDATE sources SET last_ok_at=${new Date(NOW.getTime()-24*3600_000)} WHERE id='local-policy-source'`;
  assert.equal((await operatingFindings(NOW.getTime())).some(f => f.key === sourceKey), true);
  process.env.COLLECT_ENABLED = "false";
  assert.equal((await operatingFindings(NOW.getTime())).some(f => f.key === sourceKey), false);
  process.env.COLLECT_ENABLED = "true";
});

test("only a fresh uploaded backup and a finite evidenced actual restore meet operational targets", async () => {
  const findings = () => operatingFindings(NOW.getTime());
  assert.equal((await findings()).some(f => f.key === "echo:backup-rpo"), true);
  assert.equal((await findings()).some(f => f.key === "echo:restore-drill"), true);
  await setting("backup.last", { at: NOW.toISOString(), uploaded: true });
  await setting("echo.restore-drill.last", { completedAt: NOW.toISOString(), durationMinutes: 239, evidence: "local fixture evidence, not a production restore" });
  assert.equal((await findings()).some(f => f.key === "echo:backup-rpo" || f.key === "echo:restore-drill"), false);
  for (const uploaded of [false, "false", 1]) {
    await setting("backup.last", { at: NOW.toISOString(), uploaded });
    assert.equal((await findings()).some(f => f.key === "echo:backup-rpo"), true);
  }
  for (const at of ["not-a-date", new Date(NOW.getTime()+1).toISOString(), new Date(NOW.getTime()-24*3600_000).toISOString()]) {
    await setting("backup.last", { at, uploaded: true });
    assert.equal((await findings()).some(f => f.key === "echo:backup-rpo"), true);
  }
  for (const durationMinutes of [null, "239", -1, 0, 241]) {
    await setting("echo.restore-drill.last", { completedAt: NOW.toISOString(), durationMinutes, evidence: "fixture" });
    assert.equal((await findings()).some(f => f.key === "echo:restore-drill"), true);
  }
  for (const evidence of [null, 42, {}, " "]) {
    await setting("echo.restore-drill.last", { completedAt: NOW.toISOString(), durationMinutes: 239, evidence });
    assert.equal((await findings()).some(f => f.key === "echo:restore-drill"), true);
  }
  for (const completedAt of ["not-a-date", new Date(NOW.getTime()+1).toISOString(), new Date(NOW.getTime()-31*86400_000).toISOString()]) {
    await setting("echo.restore-drill.last", { completedAt, durationMinutes: 239, evidence: "local fixture evidence" });
    assert.equal((await findings()).some(f => f.key === "echo:restore-drill"), true);
  }
});

test("fetch log retention is thirty days for successful/skipped and ninety for failure, never a running job", async () => {
  for (const [status, days] of [["ok",31],["skipped",31],["failed",31],["failed",91],["running",91]] as const) {
    await sql`INSERT INTO fetch_runs(source_id,status,started_at) VALUES ('local-policy-source',${status},${new Date(NOW.getTime()-days*86400_000)})`;
  }
  const result = await retainOperatingData(NOW);
  assert.equal(result.fetchRuns, 3);
  const remaining = await sql`SELECT status FROM fetch_runs ORDER BY status`;
  assert.deepEqual(remaining.map(r => r.status), ["failed","running"]);
});
