import { z } from "zod";

export const officialEventSchema = z.object({
  phase: z.enum(["announced", "effective"]),
  eventDay: z.iso.date(),
  effectiveDay: z.iso.date(),
  effectiveExpected: z.literal(true).optional(),
  checkedAt: z.iso.datetime({ offset: true }),
  summary: z.string().trim().min(1),
  relatedUrls: z.array(z.httpUrl().refine(value => {
    const url = new URL(value);
    return !url.username && !url.password;
  })),
});

export type OfficialEvent = z.infer<typeof officialEventSchema>;

// Day-only evidence establishes no hour. Its observation can anchor a cutoff without
// converting the original announcement or effective day to a fabricated publication time.
export function newsAnchor(row: { publishedAt: string | null; officialEvent?: OfficialEvent }): string | null {
  const event = row.officialEvent;
  return event && (event.phase === "effective" || !row.publishedAt) ? event.checkedAt : row.publishedAt;
}
