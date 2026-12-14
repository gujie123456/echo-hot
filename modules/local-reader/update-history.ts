import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { addDays, beijingDate } from "@aihot/contracts/time";

const time = z.iso.datetime({offset: true});
const count = z.number().int().nonnegative();
const observation = z.object({
  observedAt: time, batchCheckedAt: time.nullable(), scoredAt: time.nullable(),
  state: z.enum(["complete", "source_interrupted", "scoring_incomplete"]), scoringComplete: z.boolean(),
  channels: count, readChannels: count, failedChannels: count, pendingScores: count, selected: count.nullable(),
  interrupted: z.enum(["collection", "scoring"]).nullable(),
}).refine(row => row.readChannels <= row.channels && row.failedChannels <= row.channels
  && (!row.batchCheckedAt || Date.parse(row.batchCheckedAt) <= Date.parse(row.observedAt))
  && (!row.scoredAt || Date.parse(row.scoredAt) <= Date.parse(row.observedAt))
  && (!row.scoringComplete || !!row.scoredAt && !!row.batchCheckedAt && row.pendingScores === 0)
  && (row.state !== "complete" || row.scoringComplete && row.channels > 0 && row.failedChannels === 0 && !row.interrupted));
const dayRecord = z.object({day: z.iso.date(), latest: observation, lastComplete: observation.nullable(), lastIssue: observation.nullable()})
  .refine(row => [row.latest, row.lastComplete, row.lastIssue].every(value => !value || beijingDate(value.observedAt) === row.day)
    && (!row.lastComplete || row.lastComplete.state === "complete")
    && (!row.lastIssue || row.lastIssue.state !== "complete")
    && [row.lastComplete, row.lastIssue].every(value => !value || Date.parse(value.observedAt) <= Date.parse(row.latest.observedAt)));
const history = z.object({version: z.literal(1), days: z.array(dayRecord)})
  .refine(value => new Set(value.days.map(row => row.day)).size === value.days.length);

export type UpdateObservation = z.infer<typeof observation>;
export interface ReaderUpdateHistory {
  today: string;
  unavailable: boolean;
  days: Array<{day: string; latest: UpdateObservation | null; lastComplete: UpdateObservation | null; lastIssue: UpdateObservation | null}>;
}

/** This is a local-only projection. Missing days are unknown, never inferred empty issues. */
export async function readerUpdateHistory(dir: string, now = new Date()): Promise<ReaderUpdateHistory> {
  let records: z.infer<typeof dayRecord>[] = [], unavailable = false;
  try {
    const parsed = history.safeParse(JSON.parse(await readFile(join(dir, "update-history.json"), "utf8")));
    if (parsed.success) records = parsed.data.days;
    else unavailable = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") unavailable = true;
  }
  const today = beijingDate(now);
  return {today, unavailable, days: Array.from({length: 14}, (_, i) => {
    const day = addDays(today, -i), row = records.find(record => record.day === day);
    const visible = (value: UpdateObservation | null | undefined) => value && Date.parse(value.observedAt) <= now.getTime() ? value : null;
    const lastComplete = visible(row?.lastComplete), lastIssue = visible(row?.lastIssue);
    const known = [visible(row?.latest), lastComplete, lastIssue].filter((value): value is UpdateObservation => value !== null);
    known.sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt));
    return {day, latest: known[0] ?? null, lastComplete, lastIssue};
  })};
}
