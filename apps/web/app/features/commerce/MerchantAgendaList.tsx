import { Link } from "react-router";
import { beijingDate, monthDay } from "@aihot/contracts/time";
import type { MerchantAgenda, MerchantDate } from "@aihot/contracts/merchant-agenda";
import { canonicalPlatformName } from "@aihot/industry/taxonomy";

export function merchantCalendarPath(platform?: string) {
  return platform ? "/calendar?" + new URLSearchParams({platform:canonicalPlatformName(platform)}) : "/calendar";
}

export function merchantAgendaForPlatform(agenda: MerchantAgenda, platform: string) {
  const name = canonicalPlatformName(platform);
  // Match only the stated marketplace scope. A regional label such as 京东全球购 remains separate.
  const withinPlatform = (row: MerchantDate) => canonicalPlatformName(row.platform) === name;
  return { ...agenda, active:agenda.active.filter(withinPlatform), upcoming:agenda.upcoming.filter(withinPlatform) };
}

export function DateRows({ rows }: { rows: MerchantDate[] }) {
  return <ol className="divide-y divide-line">{rows.map(row => <li key={[row.sourceUrl,row.from,row.kind].join("|")} className="py-4">
    <div className="mb-1 flex flex-wrap gap-x-3 text-xs text-ink-3">
      <strong className="text-accent">{row.platform}</strong><span>{row.kind}</span>
      <span><time dateTime={row.from}>{monthDay(row.from)}</time>{row.from !== row.to && <> – <time dateTime={row.to}>{monthDay(row.to, row.from)}</time></>}
        {row.zone === "America/New_York" ? " · 美国东部日期" : " · 北京时间"}</span>
    </div>
    <h3 className="text-base font-semibold text-ink">{row.title}</h3>
    <p className="my-1 text-sm leading-relaxed text-ink-2">{row.action}</p>
    <span className="text-xs text-ink-3">核对于 {beijingDate(row.checkedAt)}　</span>
    <a href={row.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-medium text-accent hover:underline">查看原文 ↗</a>
  </li>)}</ol>;
}

export function AgendaPreview({ agenda, platform }: { agenda: MerchantAgenda | null; platform?: string }) {
  if (!agenda || (!agenda.active.length && !agenda.upcoming.length)) return null;
  const rows = [...agenda.active.slice(0, 1), ...agenda.upcoming.slice(0, platform ? 2 : 1)];
  return <section aria-label="经营日程" className="mt-7 border-t-2 border-ink px-1 py-4">
    <div className="flex items-baseline justify-between gap-3">
      <h2 className="text-xl font-semibold text-ink">经营日程</h2>
      <Link to={merchantCalendarPath(platform)} className="text-sm text-accent hover:underline">全部日期 →</Link>
    </div><DateRows rows={rows} />
  </section>;
}
