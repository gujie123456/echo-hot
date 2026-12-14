import { z } from "zod";
import { beijingDate, beijingMidnight } from "@aihot/contracts/time";
import { audit, Conflict } from "@aihot/backend/audit";
import { sql, type Db } from "@aihot/backend/db";
import { BudgetExceededError, type ReceiptRequest } from "@aihot/backend/providers/receipts";
import { POLICY } from "./policy.ts";

const LOCK = "echo-hot:monetary-budget";
const STOP = "echo.operating-policy.stop";
const micros = z.number().int().min(0).max(1_000_000_000_000);
export const tariffInput = z.object({
  service: z.string().min(1).max(100), model: z.string().min(1).max(200),
  kind: z.enum(["chat", "embedding"]), currency: z.literal("CNY"),
  contextTokens: z.number().int().positive().max(10_000_000),
  outputTokens: z.number().int().min(0).max(10_000_000),
  inputMicrosPerMtok: micros, outputMicrosPerMtok: micros, perRequestMicros: micros,
  maxBatchItems: z.number().int().min(1).max(100), coversAllCharges: z.literal(true),
  validFrom: z.iso.datetime({ offset: true }), expiresAt: z.iso.datetime({ offset: true }),
  evidence: z.string().trim().min(20).max(10_000),
  reason: z.string().trim().min(5).max(1000), expectedRevision: z.number().int().min(0),
}).strict().refine(v => new Date(v.expiresAt) > new Date(v.validFrom), "Expiry must follow validity start");

export interface Tariff {
  service: string; model: string; kind: "chat" | "embedding"; currency: string;
  context_tokens: number; output_tokens: number; input_micros_per_mtok: number;
  output_micros_per_mtok: number; per_request_micros: number; max_batch_items: number;
  covers_all_charges: boolean; valid_from: Date; expires_at: Date; evidence: string;
  reviewed_by: string; reviewed_at: Date; revision: number;
}
export class MoneyBlockedError extends BudgetExceededError {
  readonly reason: string;
  constructor(reason: string) { super("CNY", reason, 86400); this.reason = reason; }
}

/** All token prices use the most expensive applicable tier, including cache misses/reasoning.
 * The full provider-enforced context is reserved, NOT a character/token estimate. No implicit FX.
 * An operator must attest this also bounds batching, images, tools and every extra charge. */
export function requestCeiling(tariff: Tariff, req: ReceiptRequest): number {
  if (tariff.currency !== POLICY.currency || !tariff.covers_all_charges || !tariff.evidence.trim()) throw new MoneyBlockedError("unverified_price");
  const count = tariff.kind === "embedding" ? Number(req.requestSummary?.count) : 1;
  if (!Number.isSafeInteger(count) || count < 1 || count > tariff.max_batch_items) throw new MoneyBlockedError("unknown_batch_bound");
  if (tariff.kind === "chat") {
    const maxTokens = Number(req.requestSummary?.maxTokens);
    if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0 || maxTokens > tariff.output_tokens) throw new MoneyBlockedError("unknown_output_bound");
  } else if (req.purpose !== "embedding") throw new MoneyBlockedError("price_kind_mismatch");
  const input = BigInt(tariff.context_tokens) * BigInt(tariff.input_micros_per_mtok) * BigInt(count);
  const output = BigInt(tariff.output_tokens) * BigInt(tariff.output_micros_per_mtok) * BigInt(count);
  const amount = (input + 999_999n) / 1_000_000n + (output + 999_999n) / 1_000_000n + BigInt(tariff.per_request_micros);
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new MoneyBlockedError("unbounded_price");
  return Number(amount);
}

export async function budgetUsage(db: Db = sql, now = new Date()) {
  const day = beijingDate(now);
  const dayStart = beijingMidnight(day);
  const monthStart = beijingMidnight(`${day.slice(0, 7)}-01`);
  const [row] = await db<{ day: number; month: number; outstanding: number }[]>`
    SELECT coalesce(sum(CASE WHEN settled_at IS NULL THEN reserved_micros WHEN created_at >= ${dayStart} THEN charged_micros ELSE 0 END),0) AS day,
           coalesce(sum(CASE WHEN settled_at IS NULL THEN reserved_micros WHEN created_at >= ${monthStart} THEN charged_micros ELSE 0 END),0) AS month,
           coalesce(sum(reserved_micros) FILTER (WHERE settled_at IS NULL),0) AS outstanding
    FROM echo_spend_reservations`;
  const [infra] = await db<{ amount: number }[]>`SELECT coalesce(sum(amount_micros),0) AS amount FROM echo_infrastructure_expenses WHERE incurred_at >= ${monthStart} AND incurred_at <= ${now}`;
  return { day: row!.day, month: row!.month, outstanding: row!.outstanding, infrastructure: infra!.amount, total: row!.month + infra!.amount };
}

export async function reserve(attempt: { request: ReceiptRequest; attemptId: number }, db: Db, now = new Date()) {
  await db`SELECT pg_advisory_xact_lock(hashtext(${LOCK}))`;
  const [stop] = await db`SELECT value FROM settings WHERE key = ${STOP}`;
  if (stop) throw new MoneyBlockedError("manual_unlock_required");
  const req = attempt.request;
  // No collection subscription, paid body fallback or other unclassified paid service is allowed.
  if (!req.model || ["jina", "socialdata", "dajiala"].includes(req.service)) throw new MoneyBlockedError("paid_collection_zero");
  const [tariff] = await db<Tariff[]>`SELECT * FROM echo_model_tariffs WHERE service = ${req.service} AND model = ${req.model}`;
  if (!tariff || tariff.valid_from > now || tariff.expires_at <= now) throw new MoneyBlockedError("missing_or_expired_price");
  const amount = requestCeiling(tariff, req);
  const usage = await budgetUsage(db, now);
  if (usage.day + amount > POLICY.modelDayMicros) throw new MoneyBlockedError("day");
  if (usage.month + amount > POLICY.modelMonthMicros) throw new MoneyBlockedError("month");
  if (usage.infrastructure > POLICY.infrastructureMonthMicros || usage.total + amount > POLICY.totalMonthMicros) throw new MoneyBlockedError("total_or_infrastructure");
  await db`INSERT INTO echo_spend_reservations (attempt_id, reserved_micros, created_at) VALUES (${attempt.attemptId}, ${amount}, ${now})`;
}

/** Runs only AFTER the receipt transaction rolled back, so the stop survives a refused claim. */
export async function rememberBlock(failure: { request: ReceiptRequest; error: unknown }) {
  if (!(failure.error instanceof MoneyBlockedError)) return;
  const value = { reason: failure.error.reason, service: failure.request.service, model: failure.request.model ?? null, at: new Date().toISOString() };
  await sql`INSERT INTO settings (key, value, updated_by) VALUES (${STOP}, ${sql.json(value)}, 'budget') ON CONFLICT (key) DO NOTHING`;
}

export async function saveTariff(value: z.infer<typeof tariffInput>, actor: string) {
  return sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${LOCK}))`;
    const [before] = await tx<Tariff[]>`SELECT * FROM echo_model_tariffs WHERE service = ${value.service} AND model = ${value.model} FOR UPDATE`;
    if ((before?.revision ?? 0) !== value.expectedRevision) throw new Conflict("Price review moved; reload before approving");
    const revision = value.expectedRevision + 1;
    await tx`INSERT INTO echo_model_tariffs
      (service, model, kind, currency, context_tokens, output_tokens, input_micros_per_mtok, output_micros_per_mtok, per_request_micros, max_batch_items, covers_all_charges, valid_from, expires_at, evidence, reviewed_by, revision)
      VALUES (${value.service}, ${value.model}, ${value.kind}, ${value.currency}, ${value.contextTokens}, ${value.outputTokens}, ${value.inputMicrosPerMtok}, ${value.outputMicrosPerMtok}, ${value.perRequestMicros}, ${value.maxBatchItems}, ${value.coversAllCharges}, ${value.validFrom}, ${value.expiresAt}, ${value.evidence}, ${actor}, ${revision})
      ON CONFLICT (service, model) DO UPDATE SET kind = EXCLUDED.kind, currency = EXCLUDED.currency, context_tokens = EXCLUDED.context_tokens,
        output_tokens = EXCLUDED.output_tokens, input_micros_per_mtok = EXCLUDED.input_micros_per_mtok, output_micros_per_mtok = EXCLUDED.output_micros_per_mtok,
        per_request_micros = EXCLUDED.per_request_micros, max_batch_items = EXCLUDED.max_batch_items, covers_all_charges = EXCLUDED.covers_all_charges,
        valid_from = EXCLUDED.valid_from, expires_at = EXCLUDED.expires_at, evidence = EXCLUDED.evidence, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = now(), revision = EXCLUDED.revision`;
    await audit(actor, "operating-policy.price-review", `${value.service}:${value.model}`, value.reason, before ?? null, { ...value, revision }, { db: tx });
    return { revision };
  });
}

export async function settle(attemptId: number, amountMicros: number, evidence: string, actor: string, reason: string) {
  return sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${LOCK}))`;
    const [before] = await tx<{ reserved_micros: number; charged_micros: number | null; settled_at: Date | null; status: string }[]>`
      SELECT r.reserved_micros, r.charged_micros, r.settled_at, a.status FROM echo_spend_reservations r JOIN receipt_attempts a ON a.id=r.attempt_id WHERE r.attempt_id=${attemptId} FOR UPDATE OF r`;
    if (!before || before.settled_at) throw new Conflict("Reservation missing or already reconciled");
    if (before.status === "pending") throw new Conflict("A request is still in flight; cannot release its reservation");
    await tx`UPDATE echo_spend_reservations SET charged_micros=${amountMicros}, settled_at=now(), settled_by=${actor}, evidence=${evidence} WHERE attempt_id=${attemptId}`;
    await audit(actor, "operating-policy.reconcile", `attempt:${attemptId}`, reason, before, { amountMicros, evidence }, { db: tx });
    if (amountMicros > before.reserved_micros) {
      // A verified overrun disproves the tariff's hard bound. Unlock alone must not make that
      // same invalid price usable again; a new audited review is required as well.
      const invalidated = await tx`UPDATE echo_model_tariffs t SET covers_all_charges=false,
        revision=revision+1,reviewed_by=${actor},reviewed_at=now()
        FROM receipt_attempts a WHERE a.id=${attemptId} AND t.service=a.service AND t.model=a.model
        RETURNING t.service,t.model,t.revision`;
      await audit(actor,"operating-policy.price-invalidated",`attempt:${attemptId}`,reason,null,{ invalidated, evidence },{ db:tx });
      await tx`INSERT INTO settings (key,value,updated_by) VALUES (${STOP}, ${tx.json({ reason: "verified_bill_exceeds_bound", attemptId })}, ${actor}) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()`;
    }
    return { settled: true };
  });
}

export async function unlock(actor: string, reason: string) {
  return sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${LOCK}))`;
    const usage = await budgetUsage(tx);
    if (usage.day >= POLICY.modelDayMicros || usage.month >= POLICY.modelMonthMicros || usage.infrastructure > POLICY.infrastructureMonthMicros || usage.total >= POLICY.totalMonthMicros) throw new Conflict("Caps still exhausted; unlocking cannot raise or bypass them");
    const before = await tx`DELETE FROM settings WHERE key=${STOP} RETURNING value`;
    await audit(actor, "operating-policy.unlock", "budget:CNY", reason, before[0]?.value ?? null, { usage }, { db: tx });
    return { unlocked: true, usage };
  });
}

export async function overview() {
  const [stop] = await sql`SELECT value FROM settings WHERE key=${STOP}`;
  const tariffs = await sql<Tariff[]>`SELECT * FROM echo_model_tariffs ORDER BY service,model`;
  const outstanding = await sql`SELECT r.attempt_id,r.reserved_micros,r.created_at,r.charged_micros,r.settled_at,r.settled_by,r.evidence,a.service,a.model,a.status FROM echo_spend_reservations r JOIN receipt_attempts a ON a.id=r.attempt_id WHERE r.settled_at IS NULL ORDER BY r.created_at LIMIT 100`;
  return { policy: POLICY, usage: await budgetUsage(), stop: stop?.value ?? null, tariffs, outstanding,
    note: "按服务商硬上下文/输出上限预留，不是实账。未知/失败请求跨日跨月保留，只有账单证据人工对账才释放；云资源账单需另设供应商侧限额。" };
}

export async function recordInfrastructure(amount: number, incurredAt: string, evidence: string, actor: string, requestId: string) {
  z.uuid().parse(requestId);
  return sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${LOCK}))`;
    // A response can be lost after commit. Keep the command identity with the financial row,
    // not the shorter-lived audit log, so an HTTP retry never counts the same bill twice.
    const [before] = await tx`SELECT id,amount_micros,incurred_at,evidence,recorded_by FROM echo_infrastructure_expenses WHERE request_id=${requestId}`;
    if (before) {
      if (before.amount_micros !== amount || before.incurred_at.getTime() !== new Date(incurredAt).getTime() || before.evidence !== evidence || before.recorded_by !== actor) throw new Conflict("This bill command was already used with different content");
      return { id: before.id, usage: await budgetUsage(tx), reused: true };
    }
    const [row] = await tx`INSERT INTO echo_infrastructure_expenses(amount_micros,incurred_at,evidence,recorded_by,request_id) VALUES (${amount},${incurredAt},${evidence},${actor},${requestId}) RETURNING id`;
    const usage = await budgetUsage(tx);
    if (usage.infrastructure > POLICY.infrastructureMonthMicros || usage.total > POLICY.totalMonthMicros) {
      await tx`INSERT INTO settings(key,value,updated_by) VALUES (${STOP},${tx.json({ reason: "infrastructure_or_total_overrun", usage })},${actor}) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now(),updated_by=EXCLUDED.updated_by`;
    }
    await audit(actor,"operating-policy.infrastructure",`expense:${row!.id}`,evidence,null,{ amount,incurredAt,evidence },{ db: tx, requestId });
    return { id: row!.id, usage, reused: false };
  });
}
