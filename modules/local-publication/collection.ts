import { sql } from "@aihot/backend/db";
import { getBoss, QUEUES } from "@aihot/backend/jobs/queue";
import type { LocalCollectionStatus } from "@aihot/contracts/admin";
import { z } from "zod";

const resultSchema = z.object({
  status: z.enum(["ok", "failed", "skipped"]).optional(),
  found: z.number().nonnegative().optional(),
  created: z.number().nonnegative().optional(),
  revised: z.number().nonnegative().optional(),
  reason: z.enum(["not_eligible", "interrupted", "unaudited"]).optional(),
});

export async function collectionStatus(sourceId: string): Promise<LocalCollectionStatus> {
  const [recent] = await sql<{ id: string; requested: Date }[]>`
    SELECT after->>'jobId' AS id, created_at AS requested FROM audit_log
    WHERE action='source.fetch' AND subject=${`source:${sourceId}`} AND after->>'jobId' IS NOT NULL
    ORDER BY created_at DESC, id DESC LIMIT 1`;
  if (!recent) return { request: null };
  const job = await (await getBoss()).getJobById(QUEUES.fetchSource, recent.id);
  if (!job) return { request: null };
  const parsed = resultSchema.safeParse(job.output);
  const result = parsed.success ? parsed.data : null;
  const state = job.state === "completed" ? (result?.status === "skipped" ? "skipped" : "succeeded")
    : job.state === "failed" || job.state === "cancelled" ? "failed"
    : job.state === "active" ? "running" : "queued";
  return { request: {
    id: job.id, state, requestedAt: recent.requested.toISOString(),
    finishedAt: job.completedOn?.toISOString() ?? null,
    found: result?.found ?? null, created: result?.created ?? null, revised: result?.revised ?? null,
    reason: result?.reason ?? null,
  } };
}
