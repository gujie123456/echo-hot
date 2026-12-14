import type { ReaderUpdateHistory } from "../../../../modules/local-reader/update-history";
import { EditionMatches } from "../features/report/EditionMatches";
import { UpdateHistory } from "../features/report/UpdateHistory";
import { Pagination } from "../features/feed/DayList";
import { Form, Link, useLoaderData } from "react-router";
import { IntentLink } from "../components/ui/IntentLink";
import type { EditionSearchResponse, ReportIndexEntry, ReportIndexResponse } from "@aihot/contracts/site";
import { EDITION_TIMES, SITE, withSubject } from "@aihot/site";
import { apiGet, cachedPage } from "../lib/api.server";
import { localReaderApiPath } from "../lib/personal-reader.server";
import { pageReuse } from "../lib/page-reuse";
import { archiveLd, pageMeta } from "../lib/seo";
import { beijingDate, dailyEditionKey } from "@aihot/contracts/time";
import { keywordSearch } from "@aihot/contracts/keyword-search";
import { relatedLibrary } from "../lib/commerce-library.server";
import { matchApplications } from "../features/commerce/related-apps";
import { trialPreviews } from "../features/commerce/TrialList";
import { weekdayShort } from "../lib/format";
import { ReportLayout } from "../features/report/ReportLayout";
import { archiveGroups, ENTRIES_UNIT } from "../features/report/format";
import { Rows, SectionPage } from "../features/report/ReportPaper";
import { Nameplate } from "../features/report/Nameplate";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { tab: "daily", name: "往期" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const local = !!localReaderApiPath("/api/site/reports/daily");
  const {query: q} = keywordSearch(url.searchParams.get("q") ?? "");
  const search = new URLSearchParams({q, page: url.searchParams.get("page") ?? "1"});
  const searchHeaders = new Headers();
  const [{items:index}, matches, updates, library] = await Promise.all([
    apiGet<ReportIndexResponse>("/api/site/reports/daily", {signal: request.signal}),
    q ? apiGet<EditionSearchResponse>("/api/site/reports/daily/search?"+search, {signal: request.signal, responseHeaders: searchHeaders}).catch(error => {
      if (request.signal.aborted) throw error;
      searchHeaders.set("X-Accel-Expires", "0");
      return null;
    }) : null,
    local ? apiGet<ReaderUpdateHistory>("/api/site/reports/daily/updates", {signal: request.signal}).catch(error => {
      if (request.signal.aborted) throw error;
      return {today: beijingDate(Date.now()), unavailable: true, days: []} satisfies ReaderUpdateHistory;
    }) : null,
    relatedLibrary(request.signal),
  ]);
  const trials = trialPreviews(matchApplications(library.filter(item => item.editorialTrial), q)).map(trial => {
    const edition = dailyEditionKey(trial.reportedAt, EDITION_TIMES.daily);
    return {...trial, edition: index.some(entry => entry.key === edition) ? edition : null};
  });
  return cachedPage(request.signal, q ? 60 : 600, {local, q, index, matches, updates, trials, today: beijingDate(Date.now())}, searchHeaders);
}

export function meta({ loaderData }: { loaderData?: { index: ReportIndexEntry[]; local: boolean } }) {
  if (loaderData?.local) return [{ title: `${withSubject("日报")} · 历史存档` }, { name: "robots", content: "noindex, nofollow" }];
  const entries = (loaderData?.index ?? []).map((e: ReportIndexEntry) => ({ path: `/daily/${e.key}`, name: e.title ? `${e.key} · ${e.title}` : `${SITE.name} 日报 · ${e.key}` }));
  return pageMeta({ title: `${withSubject("日报")} · 历史存档`, description: `${SITE.name} 历史日报，按日期归档。`, path: "/daily/archive", image: "/og/pages/daily.png", jsonLd: archiveLd("/daily/archive", `${SITE.name} 日报 · 历史存档`, entries) });
}

export default function DailyArchive() {
  const { index, today, local, q, matches, updates, trials } = useLoaderData<typeof loader>();
  const search = keywordSearch(q);
  const directory = q ? index.filter(entry => search.matches([entry.key, entry.title].join(" "))) : index;
  const months = archiveGroups("daily", directory);
  return (
    <ReportLayout kind="daily" index={index} current={null} today={today} back={{ to: "/daily", label: "日报" }} title="日报合订本">
      <div className="@container">
        <header className="pt-5 lg:pt-0">
          <div className="flex items-center justify-between gap-4 text-[12px] text-ink-4">
            <span>{`${SITE.name} · ${withSubject("日报")}`}</span>
            <span>
              共 <span className="num">{index[0]?.issueNumber ?? 0}</span> 期
            </span>
          </div>
          <div className="py-6 @[880px]:py-8">
            <h1 id="report-start" data-page-title="">
              <span className="sr-only">日报合订本</span>
              <Nameplate which="archive" className="block h-[50px] w-auto @[520px]:h-[70px] @[880px]:h-[98px]" />
            </h1>
          </div>
          <div aria-hidden="true" className="border-t border-line-strong" />
        </header>
        {updates && <UpdateHistory history={updates} editions={index.map(entry => entry.key)}/>}
        <Form method="get" action="/daily/archive" role="search" aria-label="搜索日报与本站实测" className="my-4 flex flex-wrap items-center gap-2">
          <input key={q} type="search" name="q" aria-label="日报关键词" maxLength={200} defaultValue={q} placeholder="搜索平台、费用、老客复购或类目"
            className="min-w-0 flex-1 rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink" />
          <button className="rounded-control bg-ink px-4 py-2 text-sm text-surface">搜索日报与实测</button>
          {q && <Link to="/daily/archive" className="text-sm text-accent hover:underline">按日期浏览</Link>}
        </Form>
        {matches && <>
          <EditionMatches result={matches}/>
          <Pagination page={matches.page} pageCount={matches.pageCount} href={page => "/daily/archive?"+new URLSearchParams({q: matches.query, page: String(page)})}/>
        </>}
        {q && !matches && <p className="my-4 text-sm text-ink-3">暂时无法搜索已出刊报道。</p>}
        <section aria-label="本站实测索引" className="my-5 border-y border-line py-4">
          <h2 className="text-lg font-semibold text-ink">本站实测 <span className="text-sm font-normal text-ink-3">{trials.length} 项{q ? "匹配" : "已完成"}</span></h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-3">按实测完成日归档，可独立阅读；有对应已出刊日报时，可跳回该期查看。</p>
          {!trials.length && <p className="mt-3 text-sm text-ink-2">{q ? "本站实测里暂无匹配。" : "暂无可展示的本站实测。"}</p>}
          <ul className="divide-y divide-line">{trials.map(trial => <li key={trial.slug} className="py-3">
            <time className="text-xs text-ink-3" dateTime={trial.reportedAt}>实测完成 · {beijingDate(trial.reportedAt)}</time>
            <h3 className="my-1 font-medium text-ink"><Link to={"/commerce-ai?app=" + encodeURIComponent(trial.slug) + "#field-test"} className="hover:text-accent hover:underline">{trial.question}</Link></h3>
            <p className="line-clamp-2 text-sm leading-relaxed text-ink-2">{trial.result}</p>
            {trial.edition && <Link className="mt-2 inline-block text-xs text-accent hover:underline" to={`/daily/${trial.edition}#trial-${trial.slug}`}>该期日报 · {trial.edition} →</Link>}
          </li>)}</ul>
        </section>
        {q && <h2 className="mt-6 text-lg font-semibold text-ink">日报目录 <span className="text-sm font-normal text-ink-3">{directory.length} 期匹配</span></h2>}
        {!months.length && <p className="py-6 text-sm text-ink-3">{q ? "日报目录的标题与日期暂无匹配。" : local ? "还没有收录精选资讯的日报。" : "还没有已出刊日报，可先阅读上方的本站实测。"}</p>}
        {months.map((m) => (
          <SectionPage key={m.id} id={`m-${m.id}`} label={m.label}>
            <Rows items={m.entries}>
              {(e, cell) => (
                <IntentLink viewTransition key={e.key} to={`/daily/${e.key}`} className={`group flex gap-4 py-4 ${cell}`}>
                  <span className="flex w-9 shrink-0 flex-col items-center">
                    <span className="num text-[24px] font-black leading-none tracking-[-0.03em] text-ink transition-colors group-hover:text-accent">{e.key.slice(8, 10)}</span>
                    <span className="mt-1.5 text-[10.5px] leading-none text-ink-4">{weekdayShort(e.key)}</span>
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[15px] font-bold leading-[1.55] text-ink transition-colors group-hover:text-accent">{e.title ?? `${withSubject("日报")} ${e.key}`}</span>
                    {!!e.count && (
                      <span className="mt-1 block text-[12px] text-ink-4">
                        <span className="num">{e.count}</span>{local ? " 条精选" : ` ${ENTRIES_UNIT}`}
                      </span>
                    )}
                  </span>
                </IntentLink>
              )}
            </Rows>
          </SectionPage>
        ))}
      </div>
    </ReportLayout>
  );
}
