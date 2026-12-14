import { Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/home";
import type { TimelineResponse } from "@aihot/contracts/site";
import type { MerchantAgenda } from "@aihot/contracts/merchant-agenda";
import { beijingDate, beijingStamp, beijingWeekday } from "@aihot/contracts/time";
import type { CommerceAIApplication } from "../../../../modules/commerce-desk/types";
import { apiGet, cachedPage, loadOr404 } from "../lib/api.server";
import { localReaderApiPath } from "../lib/personal-reader.server";
import { recentPractices } from "../lib/commerce-library.server";
import { pageReuse } from "../lib/page-reuse";
import { filterParams, hasFeedFilters, itemListLd, listPath, pageMeta, readFilters, siteLd } from "../lib/seo";
import { inNav } from "../components/shell/nav";
import type { Screen } from "../components/shell/screens";
import { IconArrowRight, IconArrowUpRight, IconDoc } from "../components/icons";
import { TrialList, trialPreviews } from "../features/commerce/TrialList";
import { AgendaPreview } from "../features/commerce/MerchantAgendaList";
import { Timeline } from "../features/feed/Timeline";
import { HotTopics } from "../features/feed/HotTopics";
import { ActiveFilters, CategoryTabs, FeedBar, SearchField } from "../features/feed/Filters";
import "../features/feed/commerce-home.css";

export const handle: Screen = { tab: "featured", name: "精选" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const q = url.searchParams.get("q");
  if (q && q.trim()) throw redirect(`/all${url.search}`);
  const filters = readFilters(url.searchParams);
  const upstream = new Headers();
  const [data, archive, agenda] = await Promise.all([
    loadOr404<TimelineResponse>(listPath("/api/site/timeline", filterParams(filters)), { responseHeaders: upstream, signal: request.signal }),
    apiGet<{ items: CommerceAIApplication[] }>("/api/site/commerce-ai", { signal: request.signal })
      .catch((error) => { if (request.signal.aborted) throw error; return null; }),
    hasFeedFilters(filters) ? null : apiGet<MerchantAgenda>("/api/site/merchant-agenda", { signal: request.signal })
      .catch((error) => { if (request.signal.aborted) throw error; return null; }),
  ]);
  const entries = archive?.items ?? [];
  const editionDay = beijingDate(Date.now());
  const todayEntries = entries.filter(item => item.publishedOn === editionDay);
  const today = todayEntries.find(item => item.market === "国内电商") ?? todayEntries[0];
  const applications: CommerceAIApplication[] = today ? [today] : [];
  for (const kind of ["商家案例", "平台已上线", "开源试做"] as const) {
    if (applications.length >= 3) break;
    if (applications.some(item => item.evidenceKind === kind)) continue;
    const candidates = entries.filter(item => item.evidenceKind === kind);
    const choice = candidates.find(item => !applications.some(previous => previous.workflow === item.workflow || previous.market === item.market))
      ?? candidates.find(item => !applications.some(previous => previous.workflow === item.workflow)) ?? candidates[0];
    if (choice) applications.push(choice);
  }
  for (const item of entries) {
    if (applications.length >= 3) break;
    if (!applications.includes(item)) applications.push(item);
  }
  return cachedPage(request.signal, 60, { data, filters, applications, agenda, trials: trialPreviews(entries).slice(0, 2),
    recentPracticeCount: recentPractices(entries, editionDay).length, editionDay, localReader: !!localReaderApiPath("/api/site/timeline") }, upstream);
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (loaderData?.localReader) return [{ title: "电商情报台 · ECHO HOT" }, { name: "robots", content: "noindex, nofollow" }];
  const path = listPath("/", loaderData ? filterParams(loaderData.filters) : {});
  const titles = loaderData?.data.cards.map((c) => c.item.title) ?? [];
  return pageMeta({ path, noindex: hasFeedFilters(loaderData?.filters), jsonLd: path === "/" ? [...siteLd(), itemListLd("/", "精选", titles)] : undefined });
}

function Applications({ items, recentCount }: { items: CommerceAIApplication[]; recentCount: number }) {
  return (
    <aside id="commerce-watch" className="desk-apps" aria-labelledby="desk-apps-heading">
      <div className="desk-apps-head">
        <span className="desk-apps-symbol" aria-hidden="true">AI</span>
        <h2 id="desk-apps-heading">电商 AI 应用档案</h2>
        <Link to="/commerce-ai" aria-label="浏览全部电商 AI 应用" className="desk-apps-open"><IconArrowUpRight size={21} /></Link>
      </div>
      {items.length > 0 && <ul>{items.map(app => <li key={app.slug}>
        <Link to={`/commerce-ai?app=${encodeURIComponent(app.slug)}`}>
          <div className="desk-application-meta"><span>{app.platform}</span><span>{app.workflow}</span></div>
          <h3>{app.title}</h3>
          <p>{app.merchantAction}</p>
          <time dateTime={app.publishedOn}>{app.evidenceKind} · 原文 {app.publishedOn}</time>
        </Link>
      </li>)}</ul>}
      {recentCount > 0 && <Link to="/commerce-ai#recent-ai-applications" className="mb-3 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
        近两日 {recentCount} 项应用 <IconArrowRight size={13} />
      </Link>}
      <Link className="desk-apps-end" to="/commerce-ai">按经营场景查应用 <IconArrowRight size={17} /></Link>
    </aside>
  );
}

export default function Home() {
  const { data, filters, applications, agenda, trials, recentPracticeCount, editionDay, localReader } = useLoaderData<typeof loader>();
  const filtered = hasFeedFilters(filters);
  const retail = data.coverage?.retail;
  return (
    <div className="commerce-home">
      <FeedBar base="/" category={filters.category} channel={filters.channel} />
      {!filtered && <header className="desk-mast">
        <div className="desk-mast-art" aria-hidden="true" />
        <div className="desk-mast-copy">
          <time dateTime={editionDay} className="desk-dateline">{editionDay.replaceAll("-", ".")}<span>{beijingWeekday(editionDay)}</span></time>
          <h1>电商情报台</h1>
          <p>平台规则、经营变化与 AI 应用</p>
          <div className="desk-mast-links">
            {inNav("/daily") && <Link className="desk-report-link" to="/daily"><IconDoc size={16} /> 查看电商日报</Link>}
            <Link className="desk-ai-link" to="/calendar">经营日历 <IconArrowUpRight size={15} /></Link>
            <Link className="desk-ai-link" to="/commerce-ai">浏览 AI 应用 <IconArrowUpRight size={15} /></Link>
          </div>
        </div>
      </header>}
      {filtered && <h1 className="desk-filter-title">{filters.tag ? `#${filters.tag}` : "经营情报"}</h1>}
      <div className="desk-edition">
        <section aria-labelledby="desk-news-heading" className="desk-news">
          <header className="desk-section-head">
            <h2 id="desk-news-heading">经营精选</h2>
            <div className="desk-search"><SearchField keep={{ category: filters.category }} /></div>
          </header>
          {!filtered && data.coverage && data.coverage.checked < data.coverage.subscriptions && <p role="status" className="mb-3 text-sm leading-relaxed text-ink-3">
            有 {data.coverage.subscriptions - data.coverage.checked} 个栏目最近一次读取失败，当前内容覆盖不完整。
          </p>}
          {!filtered && data.coverage && <details className="mb-3 text-xs leading-relaxed text-ink-3">
            <summary className="w-fit cursor-pointer">最近更新 {beijingStamp(data.coverage.checkedAt)} · 查看来源覆盖</summary>
            <p className="mt-1">本机订阅 {data.coverage.subscriptions} 个栏目，其中 {data.coverage.checked} 个最近一次读取成功。{typeof data.coverage.checkedToday === "number" && `今天成功读过 ${data.coverage.checkedToday} 个栏目。`}合并各来源和官方核对记录后共 {data.coverage.unique} 篇。
              {data.coverage.pending ? "这批材料正在等待完整评分。" : `这批中有 ${data.coverage.scored} 篇完成两轮评分。`}</p>
            <Link to="/daily/archive#updates" className="mt-1 inline-block text-accent hover:underline">查看每日最近一次检查了多少栏目 →</Link>
          </details>}
          {!filtered && localReader && <Link to="/platform-originals" className="mb-2 inline-flex items-center gap-1 text-sm font-medium text-accent hover:underline">国内平台官方原文 <IconArrowRight size={15}/></Link>}
          {!filtered && localReader && retail && <section aria-label="亿邦未来零售平台原文" className="mb-4 border-y border-line py-3">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <Link className="inline-flex items-center gap-1 text-sm font-medium text-accent hover:underline" to="/retail-desks">亿邦未来零售 · 按平台看原文 <IconArrowRight size={15} /></Link>
              <span className="text-xs text-ink-2">共 {retail.unique} 篇 · {retail.ok === false ? "本次读取未完成" : <>
                <Link className="underline" to="/retail-desks?range=today">{retail.checkedToday === false ? "今天的栏目尚待核对" : `今天刊发 ${retail.today} 篇`}</Link>
                {typeof retail.week === "number" && <> · <Link className="underline" to="/retail-desks?range=week">近 7 天{retail.checkedToday === false ? "已收录" : "刊发"} {retail.week} 篇</Link></>}
              </>}</span>
            </div>
            {retail.flash && <Link to="/retail-desks?section=flash" className="mt-2 inline-block text-sm text-accent hover:underline">亿邦电商快讯 · {!retail.flash.ok ? "本次读取未完成" : retail.flash.checkedToday === false ? "今天的快讯尚待核对" : `今天刊发 ${retail.flash.today} 篇`} <span aria-hidden="true">→</span></Link>}
            <nav aria-label="按国内平台查看原文" className="mt-2 flex flex-wrap gap-x-4 gap-y-2 text-sm text-ink-2">
              {retail.platformWeek && <span className="text-ink-3">各栏近 7 天已收录</span>}
              {retail.platforms.map(name => <Link key={name} to={"/retail-desks?platform="+encodeURIComponent(name)+"&range=week"} className="hover:text-accent hover:underline">{name}{retail.platformWeek?.[name] !== undefined && " "+retail.platformWeek[name]+" 篇"}</Link>)}
            </nav>
          </section>}
          <div className="desk-categories">
            <CategoryTabs base="/" category={filters.category} channel={filters.channel} layoutId="home-cat-desk" className="min-w-0" />
          </div>
          <ActiveFilters base="/" category={filters.category} channel={filters.channel} tag={filters.tag} />
          <Timeline initial={data} filters={data.filters} publishedNewsOnly={localReader} />
        </section>
        <div className="desk-rail">
          <AgendaPreview agenda={agenda} />
          {!filtered && <TrialList items={trials} />}
          <Applications items={applications} recentCount={filtered ? 0 : recentPracticeCount} />
          {data.hot && inNav("/hot") && <HotTopics entries={data.hot} />}
        </div>
      </div>
    </div>
  );
}
