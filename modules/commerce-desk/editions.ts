import { dailyEditionKey, isoWeekLabel } from "@aihot/contracts/time";
import type { ReportKind } from "@aihot/contracts/site";
import { EDITION_TIMES } from "@aihot/site";
import type { CommerceAIApplication } from "./types.ts";

export function trialPreviews(entries: CommerceAIApplication[]) {
  return entries.flatMap(({ slug, editorialTrial }) => {
    if (!editorialTrial) return [];
    const { question, reportedAt, result, limitation } = editorialTrial;
    return [{ slug, question, reportedAt, result, limitation }];
  }).sort((a, b) => Date.parse(b.reportedAt) - Date.parse(a.reportedAt));
}

export function editionTrials(trials: ReturnType<typeof trialPreviews>, kind: ReportKind, key: string) {
  return trials.filter(trial => {
    const day = dailyEditionKey(trial.reportedAt, EDITION_TIMES.daily);
    const period = kind === "weekly" ? isoWeekLabel(day) : kind === "monthly" ? day.slice(0, 7) : day;
    return period === key;
  });
}
