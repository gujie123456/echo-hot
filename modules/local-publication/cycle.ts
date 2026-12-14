import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { LocalEditionCycle, LocalPublicationCycleResponse } from "@aihot/contracts/admin";
import { z } from "zod";

const dates = z.string().datetime({ offset: true });
const count = z.number().int().nonnegative();
const editionSchema = z.object({
  due: z.string(),
  issued: z.array(z.string()),
  waiting: z.array(z.string()),
  quiet: z.array(z.string()).default([]),
  refused: z.array(z.object({ key: z.string().optional(), day: z.string().optional(), reason: z.string() })),
});
const cycleSchema = z.object({
  startedAt: dates,
  finishedAt: dates,
  collections: z.array(z.object({
    sourceId: z.string(), status: z.enum(["ok", "failed", "skipped"]),
    found: count.default(0), created: count.default(0),
  })),
  unresolvedSources: z.array(z.object({
    sourceId: z.string(), failCount: count, lastAttemptAt: dates.nullable(), lastOkAt: dates.nullable(), nextFetchAt: dates.nullable(),
  })).nullable(),
  errors: z.array(z.object({ phase: z.string(), sourceId: z.string().optional() })),
  planned: count,
  remaining: count.nullish(),
  model: z.string(),
  daily: editionSchema.optional(),
  weekly: editionSchema.optional(),
  monthly: editionSchema.optional(),
});

function rejection(reason: string): string {
  if (reason.includes("nothing judged in its window")) return "本期尚无完成核对的内容";
  if (reason.includes("article review failed")) return "有稿件核对失败，未生成空刊";
  if (reason.includes("no daily entries in the period")) return "没有可用于汇总的日报内容";
  if (reason.includes("report quality failed")) return "原文依据或日期未通过核对";
  return "生成失败，请核对本机运行记录";
}

function edition(value?: z.output<typeof editionSchema>): LocalEditionCycle | null {
  if (!value) return null;
  return { ...value, refused: value.refused.map(row => ({
    key: row.key ?? row.day ?? value.due, reason: rejection(row.reason),
  })) };
}

export async function lastPublicationCycle(directory: string): Promise<LocalPublicationCycleResponse> {
  let raw: string;
  try { raw = await readFile(join(directory, "last-cycle.json"), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { cycle: null };
    throw error;
  }
  // The timer replaces this file atomically. Strip command errors and other internal details.
  const data = cycleSchema.parse(JSON.parse(raw));
  return { cycle: {
    ...data, remaining: data.remaining ?? null,
    daily: edition(data.daily), weekly: edition(data.weekly), monthly: edition(data.monthly),
  } };
}
