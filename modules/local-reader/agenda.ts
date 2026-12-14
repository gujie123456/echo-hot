import { readLocalSnapshot } from "./snapshot.ts";
import type { MerchantDate } from "@aihot/contracts/merchant-agenda";
import { operatingDates } from "@aihot/industry/operating-dates";
import { merchantAgenda } from "@aihot/backend/publication/merchant-agenda";
import { identityKeyForUrl } from "@aihot/backend/lib/url";
import type { LocalArticle } from "./types.ts";

const scheduleKey = (row: MerchantDate) => (identityKeyForUrl(row.sourceUrl, { keepFragment: true }) ?? row.sourceUrl) + "|" + row.to;

export async function localAgenda(dir: string, now = new Date()) {
  return agendaFromArticles((await readLocalSnapshot(dir, now)).articles, now);
}

export function agendaFromArticles(articles: readonly LocalArticle[], now: Date) {
  const dates: MerchantDate[] = [...operatingDates];
  const known = new Set(dates.map(scheduleKey));
  function insert(row: MerchantDate) {
    const key = scheduleKey(row);
    if (!known.has(key)) { known.add(key); dates.push(row); }
  }
  for (const row of articles) {
    const base = { platform: row.source, title: row.title, sourceUrl: row.url, zone: "Asia/Shanghai" as const };
    if (row.officialEvent && row.feedActive && !row.correction?.held) {
      const event = row.officialEvent;
      insert({ ...base, zone: row.source === "亚马逊" && row.title.includes("美国") ? "America/New_York" : base.zone, kind: event.effectiveExpected ? "预计生效" : "生效", from: event.effectiveDay, to: event.effectiveDay, action: event.summary, checkedAt: event.checkedAt });
    } else if (row.reviewedAt && !row.correction?.held) {
      for (const d of row.reviewDates ?? []) insert({ ...base, from: d.day, to: d.day, action: d.action, kind: d.kind, checkedAt: row.reviewedAt });
    }
  }
  return merchantAgenda(dates, now);
}
