import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { audit, pruneAuditLog } from "@aihot/backend/audit";
import { installModules } from "@aihot/backend/modules";
import { paidRequest, ProviderRejectedError, ReceiptResponseExpiredError, ReceiptUnknownError, removeReceiptResponses, type ReceiptRequest } from "@aihot/backend/providers/receipts";
import policyModule from "../server.ts";
import { budgetUsage, MoneyBlockedError, overview, recordInfrastructure, requestCeiling, reserve, saveTariff, settle, tariffInput, unlock, type Tariff } from "../budget.ts";
import { retainOperatingData } from "../operations.ts";

const request = (id: string, service = "local-stub", model: string | null = "fake-model"): ReceiptRequest => ({ service, model, purpose: "local-test", identity: { id }, requestSummary: { maxTokens: 512 } });
const approve = async (amount = 1_000_000, service = "local-stub", model = "fake-model") => saveTariff(tariffInput.parse({
  service, model, kind: "chat", currency: "CNY", contextTokens: 128_000, outputTokens: 16_000,
  inputMicrosPerMtok: 0, outputMicrosPerMtok: 0, perRequestMicros: amount,
  maxBatchItems: 1, coversAllCharges: true, validFrom: "2020-01-01T00:00:00Z", expiresAt: "2099-01-01T00:00:00Z",
  evidence: "LOCAL FAKE PROVIDER ONLY: fixed per-call fixture; never a live tariff", reason: "local isolation fixture", expectedRevision: 0,
}), "local-tester");

const originalDataDir = config.dataDir;
const testDataDir = await mkdtemp(path.join(tmpdir(), "echo-policy-tests-"));
config.dataDir = testDataDir;

beforeEach(async () => {
  installModules([policyModule]);
  await sql`DELETE FROM echo_spend_reservations`;
  await sql`DELETE FROM echo_model_tariffs`;
  await sql`DELETE FROM echo_infrastructure_expenses`;
  await sql`DELETE FROM settings WHERE key='echo.operating-policy.stop'`;
});
after(async () => {
  await closeDb();
  config.dataDir = originalDataDir;
  assert.equal(path.dirname(testDataDir), path.resolve(tmpdir()));
  assert.ok(path.basename(testDataDir).startsWith("echo-policy-tests-"));
  await rm(testDataDir, { recursive: true, force: true });
});

test("missing/expired/unapproved prices and all paid collection refuse before network; stop survives rollback", async () => {
  let hits = 0;
  await assert.rejects(paidRequest(request("no-price"), async () => { hits++; return { response: {} }; }), MoneyBlockedError);
  assert.equal(hits, 0);
  assert.equal((await overview()).stop?.reason, "missing_or_expired_price");
  await unlock("tester", "price review needed");
  await approve();
  await sql`UPDATE echo_model_tariffs SET expires_at=now()-interval '1 minute'`;
  await assert.rejects(paidRequest(request("expired-price"), async () => { hits++; return { response: {} }; }), /missing_or_expired_price/);
  await unlock("tester", "expired price review needed");
  await sql`UPDATE echo_model_tariffs SET expires_at='2099-01-01T00:00:00Z',covers_all_charges=false`;
  await assert.rejects(paidRequest(request("unapproved-price"), async () => { hits++; return { response: {} }; }), /unverified_price/);
  await unlock("tester", "unapproved price review needed");
  await assert.rejects(paidRequest(request("collector", "jina", null), async () => { hits++; return { response: {} }; }), /paid_collection_zero/);
  assert.equal(hits, 0);
  assert.equal((await sql`SELECT * FROM receipt_attempts a JOIN receipts r ON r.id=a.receipt_id WHERE r.service='jina' AND r.purpose='local-test'`).length, 0);
});

test("global atomic reservations allow only five RMB1 calls across concurrent services; cached reuse does not reserve twice", async () => {
  await approve(1_000_000, "local-a");
  await approve(1_000_000, "local-b");
  let hits = 0;
  const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => paidRequest(request(`concurrent-${i}`, i % 2 ? "local-a" : "local-b"), async () => { hits++; return { response: { ok: i } }; })));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 5);
  assert.equal(hits, 5);
  assert.equal((await budgetUsage()).outstanding, 5_000_000);
  await assert.rejects(unlock("tester", "cannot override a cap"), /Caps still exhausted/);
  const index = results.findIndex(r => r.status === "fulfilled");
  const reused = await paidRequest(request(`concurrent-${index}`, index % 2 ? "local-a" : "local-b"), async () => { throw new Error("must not call"); });
  assert.equal(reused.reused, true);
  assert.equal((await budgetUsage()).outstanding, 5_000_000);
});

test("settled earlier-day costs still enforce the monthly cap independently of today's allowance", async () => {
  await approve();
  const result = await paidRequest(request("past-day-bill"), async () => ({ response: {} }));
  const [attempt] = await sql`SELECT id FROM receipt_attempts WHERE receipt_id=${result.receiptId}`;
  // Synthetic ledger fixture: no external price/bill or real provider is involved.
  await sql`UPDATE echo_spend_reservations SET created_at='2026-11-02T00:00:00Z',
    charged_micros=99500000,settled_at='2026-11-03T00:00:00Z',evidence='fictional monthly bill' WHERE attempt_id=${attempt!.id}`;
  const now = new Date("2026-11-20T04:00:00Z");
  const usage = await budgetUsage(sql, now);
  assert.equal(usage.day, 0);
  assert.equal(usage.month, 99_500_000);
  await assert.rejects(reserve({ request: request("monthly-cap"), attemptId: attempt!.id }, sql, now), /month/);
});

test("failed/unknown attempts do not refund; every actual retry reserves a new worst-case charge", async () => {
  await approve();
  const req = request("retry");
  await assert.rejects(paidRequest(req, async () => { throw new ProviderRejectedError("local failed", 503, true); }));
  assert.equal((await budgetUsage()).outstanding, 1_000_000);
  await paidRequest(req, async () => ({ response: { ok: true } }));
  assert.equal((await budgetUsage()).outstanding, 2_000_000);
  await assert.rejects(paidRequest(request("unknown"), async () => { throw new Error("local transport lost"); }));
  assert.equal((await budgetUsage()).outstanding, 3_000_000);
});

test("unknown liability carries across day/month; only audited bill reconciliation releases it", async () => {
  await approve();
  await paidRequest(request("carry"), async () => ({ response: {} }));
  const [attempt] = await sql<{ attempt_id: number }[]>`SELECT attempt_id FROM echo_spend_reservations`;
  await sql`UPDATE echo_spend_reservations SET created_at='2025-01-01T00:00:00Z'`;
  const later = await budgetUsage(sql, new Date("2030-02-03T00:00:00Z"));
  assert.equal(later.day, 1_000_000);
  assert.equal(later.month, 1_000_000);
  await settle(attempt!.attempt_id, 400_000, "local verified bill: call charged RMB0.40", "tester", "verified local bill reconciliation");
  assert.equal((await budgetUsage(sql, new Date("2030-02-03T00:00:00Z"))).outstanding, 0);
  assert.ok((await sql`SELECT 1 FROM audit_log WHERE action='operating-policy.reconcile'`).length);
});

test("verified overrun persists a manual stop rather than silently trusting the reservation", async () => {
  await approve();
  await paidRequest(request("overrun"), async () => ({ response: {} }));
  const [attempt] = await sql<{ attempt_id: number }[]>`SELECT attempt_id FROM echo_spend_reservations`;
  await settle(attempt!.attempt_id, 1_500_000, "local evidence proves conservative bound was wrong", "tester", "record actual bill and halt");
  assert.equal((await overview()).stop?.reason, "verified_bill_exceeds_bound");
  await assert.rejects(paidRequest(request("after-overrun"), async () => { throw new Error("no network"); }), /manual_unlock_required/);
  await unlock("tester", "reviewed incident, not a new price approval");
  await assert.rejects(paidRequest(request("invalid-bound"), async () => { throw new Error("no network"); }), /unverified_price/);
  const [tariff] = await sql`SELECT covers_all_charges,revision FROM echo_model_tariffs`;
  assert.equal(tariff!.covers_all_charges, false);
  assert.equal(tariff!.revision, 2);
});

test("full hard context and output ceilings, not character estimates, are rounded up in integer CNY micro-units", () => {
  const tariff = { currency: "CNY", covers_all_charges: true, evidence: "audited fixture", kind: "chat", context_tokens: 128_001, output_tokens: 16_001,
    input_micros_per_mtok: 1_000_001, output_micros_per_mtok: 2_000_001, per_request_micros: 3, max_batch_items: 1 } as Tariff;
  assert.equal(requestCeiling(tariff, request("ceiling")), 160_008);
  assert.throws(() => requestCeiling({ ...tariff, currency: "USD" }, request("fx")), /unverified_price/);
  assert.throws(() => requestCeiling(tariff, { ...request("output"), requestSummary: { maxTokens: 999_999 } }), /unknown_output_bound/);
});

test("concurrent or late bill-command retries count infrastructure once, independently of audit retention", async () => {
  const key = randomUUID();
  const at = new Date().toISOString();
  const evidence = "LOCAL FIXTURE: one audited infrastructure invoice, not a real supplier charge";
  const results = await Promise.all(Array.from({ length: 4 }, () => recordInfrastructure(1_000_000, at, evidence, "tester", key)));
  assert.equal(new Set(results.map(row => row.id)).size, 1);
  assert.equal(results.filter(row => !row.reused).length, 1);
  assert.equal((await budgetUsage()).infrastructure, 1_000_000);
  await pruneAuditLog(new Date(Date.now() + 1000));
  const retried = await recordInfrastructure(1_000_000, at, evidence, "tester", key);
  assert.equal(retried.id, results[0]!.id);
  assert.equal(retried.reused, true);
  await assert.rejects(recordInfrastructure(2_000_000, at, evidence, "tester", key), /different content/);
  await assert.rejects(recordInfrastructure(1_000_000, at, evidence, "another actor", key), /different content/);
  await assert.rejects(recordInfrastructure(1_000_000, at, evidence, "tester", ""));
  assert.equal((await budgetUsage()).infrastructure, 1_000_000);
  await recordInfrastructure(2_000_000, at, "LOCAL FIXTURE: a separate infrastructure invoice", "tester", randomUUID());
  assert.equal((await budgetUsage()).infrastructure, 3_000_000);
});

test("an evidenced infrastructure overrun stops new paid requests and cannot be unlocked past the cap", async () => {
  await recordInfrastructure(201_000_000, new Date().toISOString(), "LOCAL FIXTURE: simulated over-limit invoice, no actual resource purchase", "tester", randomUUID());
  assert.equal((await overview()).stop?.reason, "infrastructure_or_total_overrun");
  await assert.rejects(unlock("tester", "cannot override infrastructure cap"), /Caps still exhausted/);
  let hits = 0;
  await assert.rejects(paidRequest(request("infrastructure-stop"), async () => { hits++; return { response: {} }; }), /manual_unlock_required/);
  assert.equal(hits, 0);
});

test("raw response retention preserves financial identity and blocks an implicit repurchase", async () => {
  await approve();
  const req = request("raw-retention");
  const result = await paidRequest(req, async () => ({ response: { private: "licensed material" } }));
  await removeReceiptResponses([result.receiptId]);
  await assert.rejects(paidRequest(req, async () => { throw new Error("must never re-buy"); }), ReceiptResponseExpiredError);
  assert.equal((await budgetUsage()).outstanding, 1_000_000);
});

test("feedback contacts/text and raw answers expire independently from billing/audit retention", async () => {
  await approve();
  const receipt = await paidRequest(request("retention"), async () => ({ response: { raw: "private" } }));
  await sql`UPDATE receipts SET created_at=now()-interval '31 days' WHERE id=${receipt.receiptId}`;
  const [oldFeedback] = await sql`INSERT INTO feedback(content,email,page_url,source_hash,created_at) VALUES ('contact secret','secret@example.invalid','https://example.invalid/private','local-policy-retention',now()-interval '31 days') RETURNING id`;
  await audit("tester", "feedback.handle", `feedback:${oldFeedback!.id}`, "secret copied into a recent handling record", { content: "contact secret" }, { email: "secret@example.invalid" });
  const result = await retainOperatingData(new Date());
  assert.equal(result.rawResponses, 1);
  const [feedback] = await sql`SELECT content,email,page_url FROM feedback WHERE content='（保留期已满）'`;
  assert.equal(feedback!.email, null);
  assert.equal(feedback!.page_url, null);
  assert.equal((await sql`SELECT 1 FROM echo_spend_reservations`).length, 1);
  const [entry] = await sql`SELECT before,after,reason FROM audit_log WHERE subject=${`feedback:${oldFeedback!.id}`}`;
  assert.equal(entry!.before, null);
  assert.equal(entry!.after, null);
  assert.doesNotMatch(entry!.reason, /secret/);
});

test("retention modules AND permissions before persistence; a transient answer never becomes a paid cache miss", async () => {
  await approve();
  let afterDeny = 0;
  installModules([policyModule,
    { name: "allow-raw", canRetainPaidResponse: async () => true },
    { name: "deny-raw", canRetainPaidResponse: async () => false },
    { name: "not-reached", canRetainPaidResponse: async () => { afterDeny++; return true; } },
  ]);
  let hits = 0;
  const req = request("transient-answer");
  const result = await paidRequest(req, async () => { hits++; return { response: { raw: "not licensed for storage" } }; });
  assert.deepEqual(result.response, { raw: "not licensed for storage" }, "the current operation can consume a transient answer");
  const [saved] = await sql`SELECT response,response_removed_at FROM receipts WHERE id=${result.receiptId}`;
  assert.equal(saved!.response, null);
  assert.ok(saved!.response_removed_at);
  await assert.rejects(paidRequest(req, async () => { hits++; return { response: {} }; }), ReceiptResponseExpiredError);
  assert.equal(hits, 1);
  assert.equal(afterDeny, 0);
  assert.equal((await budgetUsage()).outstanding, 1_000_000);
});

test("no-store policy also withholds raw provider errors without deleting the charge liability", async () => {
  await approve();
  installModules([policyModule, { name: "deny-error-storage", canRetainPaidResponse: async () => false }]);
  await assert.rejects(paidRequest(request("no-error-body"), async () => { throw new ProviderRejectedError("restricted raw source text", 503, true); }), error => {
    assert.ok(error instanceof ProviderRejectedError);
    assert.equal(error.status, 503);
    assert.equal(error.retryable, true);
    assert.doesNotMatch(error.message, /restricted raw source text/);
    assert.equal(error.cause, undefined, "later loggers cannot recover the withheld error body");
    return true;
  });
  const [saved] = await sql`SELECT r.error,r.response_removed_at,a.error AS attempt_error FROM receipts r JOIN receipt_attempts a ON a.receipt_id=r.id WHERE r.purpose='local-test' AND r.response_removed_at IS NOT NULL ORDER BY r.id DESC LIMIT 1`;
  assert.doesNotMatch(saved!.error, /restricted raw source text/);
  assert.doesNotMatch(saved!.attempt_error, /restricted raw source text/);
  assert.ok(saved!.response_removed_at);
  assert.equal((await budgetUsage()).outstanding, 1_000_000);
  await assert.rejects(paidRequest(request("no-error-cause"), async () => { throw new Error("restricted transport payload"); }), error => {
    assert.ok(error instanceof ReceiptUnknownError);
    assert.doesNotMatch(error.message, /restricted transport payload/);
    assert.equal(error.cause, undefined);
    return true;
  });
  assert.equal((await budgetUsage()).outstanding, 2_000_000);
});
