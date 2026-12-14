import { Link, useLoaderData } from "react-router";
import type { Route } from "./+types/report-latest";
import { REPORT_NAMES, reportDateLabel, type ReportLatestPage } from "@aihot/contracts/site";
import { EDITION_TIMES, EDITION_WHEN, REPORTS, subjectAfter, withSubject } from "@aihot/site";
import type { MerchantAgenda } from "@aihot/contracts/merchant-agenda";
import { recentPractices, relatedLibrary } from "../lib/commerce-library.server";
import { editionTrials } from "../../../../modules/commerce-desk/editions";
import { RecentPracticeList } from "../features/commerce/RecentPracticeList";
import { TrialList, trialPreviews } from "../features/commerce/TrialList";
import { AgendaPreview } from "../features/commerce/MerchantAgendaList";
import { apiGet, cachedPage, loadOr404 } from "../lib/api.server";
import { localReaderApiPath } from "../lib/personal-reader.server";
import { pageReuse } from "../lib/page-reuse";
import { pageMeta, reportLd } from "../lib/seo";
import { beijingDate, beijingTime, dailyEditionKey } from "@aihot/contracts/time";
import { ReportLayout } from "../features/report/ReportLayout";
import { ReportPaper, reportOutline } from "../features/report/ReportPaper";
import { feedLink, kindFromPath } from "../features/report/format";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { tab: "daily", name: "日报" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

const localDailyMessages = {
  waiting: "本机还没有可核对的订阅批次。",
  source_incomplete: "最近一轮信源读取未完成，当前资讯覆盖不完整。",
  scoring_incomplete: "最近一轮资讯筛选尚未完成。",
  complete: "最近一次可核对的订阅批次已完成筛选，目前还没有可阅读的本机日报。",
} satisfies Record<NonNullable<ReportLatestPage["localDailyState"]>, string>;

export async function loader({ request }: Route.LoaderArgs) {
  const kind = kindFromPath(new URL(request.url).pathname);
  const upstream = new Headers();
  const [{ index, report, pendingSelections, localDailyState }, agenda, library] = await Promise.all([
    loadOr404<ReportLatestPage>(`/api/site/reports/${kind}/latest-page`, { signal: request.signal, responseHeaders: upstream }),
    kind === "daily" ? apiGet<MerchantAgenda>("/api/site/merchant-agenda", { signal: request.signal })
      .catch(e => { if (request.signal.aborted) throw e; return null; }) : null,
    relatedLibrary(request.signal),
  ]);
  const now = new Date();
  const today = beijingDate(now);
  const entries = trialPreviews(library);
  const trials = report ? editionTrials(entries, kind, report.key) : [];
  const upcomingTrials = kind === "daily" ? editionTrials(entries, kind, dailyEditionKey(now, EDITION_TIMES.daily)) : [];
  const recentTrials = kind === "daily" ? entries.filter((entry, i) => (i < 2 || upcomingTrials.includes(entry)) && !trials.includes(entry)) : [];
  const practices = kind === "daily" ? recentPractices(library, today) : [];
  return cachedPage(request.signal, 600, { local: !!localReaderApiPath(`/api/site/reports/${kind}/latest-page`), kind, report, index, pendingSelections, localDailyState, agenda, today, trials, recentTrials, practices }, upstream);
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const kind = loaderData?.kind ?? "daily";
  if (loaderData?.local) return [{ title: withSubject(REPORT_NAMES[kind]) }, { name: "robots", content: "noindex, nofollow" }];
  const report = loaderData?.report;
  // What this issue says, so a search result shows today's date and news rather than what the page is.
  const lead = report?.lead?.leadParagraph ?? report?.overview?.slice(0, 150);
  const description = report && lead ? `${reportDateLabel(kind, report.key)} ${withSubject("资讯")}：${lead}` : `${REPORTS.descriptions[kind]}。`;
  return [...pageMeta({
    title: withSubject(REPORT_NAMES[kind]),
    description,
    path: location.pathname,
    image: `/og/pages/${kind}.png`,
    // The latest issue, described at this page's own address (its canonical).
    jsonLd: report ? reportLd(report, location.pathname, lead ?? description) : undefined,
  }), feedLink(kind)];
}

export default function ReportLatestPage() {
  const { kind, report, index, today, local, pendingSelections, localDailyState, agenda, trials, recentTrials, practices } = useLoaderData<typeof loader>();
  const pending = pendingSelections?.items.length ? pendingSelections : null;
  const judged = pendingSelections?.judgedReports ?? 0;
  const nextCutoff = pendingSelections?.cutoffAt;
  const IssueHeading = report ? "h2" : "h1";
  return (
    <ReportLayout kind={kind} index={index} current={report?.key ?? null} today={today} outline={report ? reportOutline(report) : []}>
      {pending && <section aria-label="本期已入选" className="echo-issue">
        <header className="echo-issue-head">
          <div>
            <p className="echo-issue-state"><span aria-hidden="true" />本期已入选 · 待截稿</p>
            <IssueHeading className="echo-issue-title">{withSubject(REPORT_NAMES[kind])}</IssueHeading>
            {judged > 0 && <p className="mt-1 text-sm text-ink-2">本期已对 {judged} 篇公开资料评分。</p>}
          </div>
          <div className="echo-issue-cutoff">
            <span>截稿时间 · 北京时间</span>
            <time dateTime={pending.cutoffAt}>{beijingDate(pending.cutoffAt)} <b>{beijingTime(pending.cutoffAt)}</b></time>
          </div>
        </header>
        <ul className="echo-issue-stories">{pending.items.map(item =>
          <li key={item.sourceUrl}>
            <div className="echo-issue-source">
              <strong>{item.sourceName}</strong>
              {item.firstParty && <span>一手来源</span>}
            </div>
            <div className="min-w-0">
              <h2>{item.available !== false && item.itemId ? <Link to={`/items/${item.itemId}`}>{item.title}</Link> : item.title}</h2>
              {item.summary && <p>{item.summary}</p>}
              <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer" className="echo-source-link">阅读{item.sourceName}原文 <span aria-hidden="true">↗</span></a>
            </div>
          </li>)}</ul>
      </section>}
      {!pending && judged > 0 && nextCutoff && <p className="mb-3 text-sm leading-relaxed text-ink-2">
        本期已对 {judged} 篇公开资料评分，目前暂无入选。北京时间 <time dateTime={nextCutoff}>{beijingDate(nextCutoff)} {beijingTime(nextCutoff)}</time> 截稿。
      </p>}
      <RecentPracticeList items={practices} />
      <TrialList items={recentTrials} issue="最近完成" />
      {local && kind === "daily" && <section aria-label="其他平台原文" className="border-b border-line py-5 text-[14px]">
        <h2 className="font-bold text-ink">查看其他平台原文</h2>
        <p className="mb-3 mt-2 text-ink-3">亿邦「未来零售」的八个平台栏目保留原刊日期。未入选的报道和历史资料不计入本期日报，规则变更也可查平台自己的公告。</p>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          <Link to="/retail-desks" className="echo-source-link">按平台查看原文 <span aria-hidden="true">→</span></Link>
          <Link to="/retail-desks?range=week" className="echo-source-link">近 7 天刊发的原文 <span aria-hidden="true">→</span></Link>
          <Link to="/platform-originals" className="echo-source-link">国内平台官方公告 <span aria-hidden="true">→</span></Link>
        </div>
      </section>}
      {report ? <ReportPaper report={report} index={index} /> : !pending && (
        <section className="echo-issue">
          <header className="echo-issue-head">
            <h1 className="echo-issue-title">{withSubject(REPORT_NAMES[kind])}</h1>
            <span className="text-[13px] text-ink-3">{EDITION_WHEN[kind]} · 北京时间</span>
          </header>
          <div className="border-b border-line py-7">
            <h2 className="text-lg font-bold">{subjectAfter("还没有发布", REPORT_NAMES[kind])}</h2>
            <p className="mb-2 mt-2 text-[14px] text-ink-3">{local && localDailyState ? localDailyMessages[localDailyState] : "第一期发布后会出现在这里。"}</p>
            <Link to={kind === "daily" ? "/" : "/daily"} className="echo-source-link">{kind === "daily" ? "查看最新精选" : "查看当前电商日报"} <span aria-hidden="true">→</span></Link>
          </div>
        </section>
      )}
      <TrialList items={trials} issue={report?.key + " 刊"} />
      {kind === "daily" && <AgendaPreview agenda={agenda} />}
    </ReportLayout>
  );
}
