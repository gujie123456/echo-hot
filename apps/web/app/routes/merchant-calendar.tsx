import { Link, useLoaderData, useSearchParams } from "react-router";
import type { MerchantAgenda } from "@aihot/contracts/merchant-agenda";
import type { Route } from "./+types/merchant-calendar";
import type { Screen } from "../components/shell/screens";
import { PhoneBar } from "../components/shell/PhoneBar";
import { DateRows, merchantAgendaForPlatform, merchantCalendarPath } from "../features/commerce/MerchantAgendaList";
import { canonicalPlatformName } from "@aihot/industry/taxonomy";
import { cachedPage, loadOr404 } from "../lib/api.server";
import { pageMeta } from "../lib/seo";
import { hasLocalReader } from "../lib/personal-reader.server";

export const handle: Screen = { tab: "daily", name: "经营日历" };
export { pageHeaders as headers } from "../lib/api.server";
export async function loader({ request }: Route.LoaderArgs) {
  const agenda = await loadOr404<MerchantAgenda>("/api/site/merchant-agenda", { signal: request.signal });
  return cachedPage(request.signal, 60, { agenda, privateReader: hasLocalReader() });
}
export function meta({loaderData, location}: Route.MetaArgs) {
  return pageMeta({title:"商家经营日历",path:"/calendar",description:"按平台查看当前和未来三十天的经营活动、意见征集及规则生效日期。",noindex:loaderData?.privateReader || !!location.search});
}
export default function MerchantCalendar() {
  const { agenda } = useLoaderData<typeof loader>();
  const [params] = useSearchParams();
  const platform = canonicalPlatformName(params.get("platform") ?? "");
  const platforms = [...new Set([...agenda.active, ...agenda.upcoming].map(r => canonicalPlatformName(r.platform)))].sort();
  const scoped = platform ? merchantAgendaForPlatform(agenda, platform) : agenda;
  const groups = [["当前日程", scoped.active], ["未来 30 天", scoped.upcoming]] as const;
  return <div className="mx-auto max-w-4xl pb-12"><PhoneBar title="经营日历" />
    <header className="border-b-2 border-ink pb-5 pt-4">
      <p className="mb-2 text-xs tabular-nums text-ink-3">{agenda.day}</p>
      <h1 data-page-title className="font-serif text-3xl font-semibold text-ink">商家经营日历</h1>
      <p className="mt-2 text-sm text-ink-2">按公告所列日期查看报名、费用和规则节点。征求意见、预计生效和正式生效分别标明。</p>
    </header>
    <nav aria-label="按平台查看经营日期" className="my-4 flex flex-wrap gap-2">{["", ...platforms].map(name =>
      <Link key={name} to={merchantCalendarPath(name)}
        aria-current={platform === name ? "page" : undefined}
        className="rounded-control border border-line px-3 py-1 text-sm aria-[current=page]:bg-ink aria-[current=page]:text-surface">{name || "全部平台"}</Link>)}</nav>
    {groups.map(([label, rows]) =>
      <section className="mb-6" key={label} aria-label={label}><h2 className="border-b border-line pb-2 text-xl font-semibold text-ink">{label} <small className="text-sm font-normal text-ink-3">{rows.length} 项</small></h2>
        {rows.length ? <DateRows rows={rows}/> : <p className="py-3 text-sm text-ink-3">这个时段暂无已核对的日程。</p>}</section>)}
  </div>;
}
