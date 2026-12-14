import { load } from "cheerio";
import { beijingDate } from "@aihot/contracts/time";
import { fetchListing } from "@aihot/backend/sources/listing-fetch";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import { requireOk } from "@aihot/backend/lib/http-fetch";
import type { ReaderItem } from "./read.ts";

export function checkChwangPublication(item: ReaderItem, html: string, now: number): boolean {
  const $ = load(html);
  if ($('link[rel="canonical"]').attr("href") !== item.url || !item.publishedAt) return false;
  const dates = [Date.parse(item.publishedAt)];
  const time = $('meta[property="bytedance:published_time"]').attr("content");
  if (time) dates.push(Date.parse(time));
  const visible = $(".time_2").first().text().trim();
  if (/^\d{4}年\d{1,2}月\d{1,2}日 \d{2}:\d{2}:\d{2}$/.test(visible)) {
    dates.push(readPublicationDate(visible).publishedAt?.getTime() ?? NaN);
  }
  for (const el of $('script[type="application/ld+json"]').toArray()) {
    let parsed: unknown;
    try { parsed = JSON.parse($(el).text()); } catch { continue; }
    for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
      if (entry && typeof entry.datePublished === "string" && entry.headline === item.title) dates.push(Date.parse(entry.datePublished));
    }
  }
  // This publisher sometimes serves two different UTC instants for the same story.
  // Keep the feed instant only when all article representations agree on its Beijing day and have passed.
  return dates.length > 1 && dates.every(t => Number.isFinite(t) && t <= now && beijingDate(t) === beijingDate(dates[0]!));
}

export async function checkChwangDates(items: ReaderItem[], now: number): Promise<ReaderItem[]> {
  const pending = items.filter(item => item.publishedAt && now - Date.parse(item.publishedAt) <= 48 * 3_600_000);
  const uncertain = new Set<string>();
  for (let i = 0; i < pending.length; i += 3) {
    await Promise.all(pending.slice(i, i + 3).map(async item => {
      const url = new URL(item.url);
      if (url.origin === "https://www.chwang.com" && /^\/(news|article|report)\/\d+$/.test(url.pathname) && !url.search && !url.hash) {
        try {
          const res = requireOk(await fetchListing(item.url, {maxBytes: 2_000_000, timeoutMs: 9000, redirectPolicy: "same-origin"}), "出海网原文");
          if (checkChwangPublication(item, res.text(), now)) return;
        } catch { /* A failed original read is insufficient to settle its timestamp. */ }
      }
      uncertain.add(item.url);
    }));
  }
  return items.map(item => uncertain.has(item.url) ? {...item, publishedAt: null, publicationDay: undefined} : item);
}
