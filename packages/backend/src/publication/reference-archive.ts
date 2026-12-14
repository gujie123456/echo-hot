import { beijingDate } from "@aihot/contracts/time";

/** Site-authored reference material is dated separately from the machine-selected news feed. */
export function publishedReferences<T extends { publishedOn: string; slug: string; editorialTrial?: {reportedAt: string} }>(entries: readonly T[], now = new Date()): T[] {
  const today = beijingDate(now);
  return entries.filter(entry => entry.publishedOn <= today)
    .map(entry => {
      if (!entry.editorialTrial || Date.parse(entry.editorialTrial.reportedAt) <= now.getTime()) return entry;
      const visible = { ...entry };
      delete visible.editorialTrial;
      return visible;
    })
    .sort((a, b) => b.publishedOn.localeCompare(a.publishedOn) || a.slug.localeCompare(b.slug));
}
