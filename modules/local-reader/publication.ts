import { z } from "zod";
import { beijingAt, beijingDate } from "@aihot/contracts/time";
import { STALE_ON_DISCOVERY_MS } from "@aihot/backend/content/materials";
import type { LocalArticle } from "./types.ts";

const timestamp = z.iso.datetime({ offset: true });
function alreadyPublic(value: string | null, now: Date): value is string {
  return value !== null && timestamp.safeParse(value).success && Date.parse(value) <= now.getTime();
}

/** An old source report is identifiable from its original timestamp, even before scoring. */
export function isHistoricalSourceReport(publishedAt: string | null, now: Date) {
  return alreadyPublic(publishedAt, now) && now.getTime() - Date.parse(publishedAt) > STALE_ON_DISCOVERY_MS;
}

// Readers only see a current model decision on a dated original. The model
// confirms the event described by the quote (announcing a future rule is an event).
export function isPublishedNews(row: LocalArticle, now: Date): boolean {
  if (row.status !== "selected" || row.confirmedOccurrence !== true || row.feedActive !== true
      || row.reviewedAt || row.correction?.held || row.publicationMonth) return false;
  const event = row.officialEvent;
  if (event) {
    if (row.tier !== "T1" || !alreadyPublic(event.checkedAt, now) || event.eventDay > beijingDate(event.checkedAt)
        || (event.phase === "effective" && event.effectiveDay !== event.eventDay)
        || (row.publishedAt && !alreadyPublic(row.publishedAt, new Date(event.checkedAt)))) return false;
  } else if (row.publicationDay || !alreadyPublic(row.publishedAt, now)) return false;
  if (row.updatedAt && !alreadyPublic(row.updatedAt, now)) return false;
  const { firstScore, secondScore, score, threshold } = row;
  return firstScore !== null && secondScore !== null && score !== null && threshold !== null
    && score === Math.floor((firstScore + secondScore) / 2) && score >= threshold
    && !!row.evidence.trim() && row.excerpt.includes(row.evidence);
}

// The scorer uses elapsed hours for timestamped announcements and Beijing calendar days
// for an effective milestone or a day-only announcement. Rechecking a source never renews it.
export function isRecentPublishedNews(row: LocalArticle, now: Date): boolean {
  if (!isPublishedNews(row, now)) return false;
  const event = row.officialEvent;
  const dayOnly = event && (event.phase === "effective" || !row.publishedAt || row.publicationDay);
  const age = dayOnly
    ? beijingAt(beijingDate(now), "00:00").getTime() - beijingAt(event.eventDay, "00:00").getTime()
    : now.getTime() - Date.parse(row.publishedAt ?? "");
  return age >= 0 && age <= STALE_ON_DISCOVERY_MS;
}
