import { addDays, beijingDate, isValidDate } from "@aihot/contracts/time";
import stockScript from "../../../../modules/commerce-desk/trials/m5-forecast.py?url&no-inline";
import searchScript from "../../../../modules/commerce-desk/trials/product-search.py?url&no-inline";
import repeatScript from "../../../../modules/commerce-desk/trials/repeat-purchase.py?url&no-inline";
import categoryScript from "../../../../modules/commerce-desk/trials/product-category.py?url&no-inline";
import receiptScript from "../../../../modules/commerce-desk/trials/receipt-total-vision.py?url&no-inline";
import { RecentPracticeList } from "../features/commerce/RecentPracticeList";
import { TrialList, trialPreviews } from "../features/commerce/TrialList";
import { Link, useLoaderData, useSearchParams } from "react-router";
import type { TimelineResponse } from "@aihot/contracts/site";
import type { CommerceAIApplication, CommerceAIResponse } from "../../../../modules/commerce-desk/types";
import type { Route } from "./+types/commerce-ai";
import type { Screen } from "../components/shell/screens";
import { PhoneBar } from "../components/shell/PhoneBar";
import { apiGet, cachedPage } from "../lib/api.server";
import { recentPractices } from "../lib/commerce-library.server";
import { pageReuse } from "../lib/page-reuse";
import { localReaderApiPath } from "../lib/personal-reader.server";
import { pageMeta } from "../lib/seo";
import { matchesNamedPlatform } from "@aihot/industry/taxonomy";
import { matchApplications } from "../features/commerce/related-apps";
import { SavingsCalculator } from "../features/commerce/SavingsCalculator";
import cover from "../features/commerce/field-guide.svg";
import "../features/commerce/guide.css";

const trialScripts = {
  "m5-forecast": stockScript, "product-search": searchScript, "repeat-purchase": repeatScript,
  "product-category": categoryScript, "receipt-total-vision": receiptScript,
};
const guideFilters = ["platform", "market", "workflow", "compare", "q", "kind", "tested"];

export const handle: Screen = { tab: "commerce-ai", name: "电商 AI" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>(url => url.pathname);

export async function loader({request}: Route.LoaderArgs) {
  const upstream = new Headers();
  const [library, news] = await Promise.all([
    apiGet<CommerceAIResponse>("/api/site/commerce-ai", {signal: request.signal}),
    apiGet<TimelineResponse>("/api/site/timeline?category=ai-commerce&limit=12", {signal: request.signal, responseHeaders: upstream}),
  ]);
  const now = Date.now(), today = beijingDate(now), earliestDay = addDays(today, -2);
  const recent = news.cards.flatMap(({item}) => {
    if (!item.selected || (item.readerDay && !isValidDate(item.readerDay))) return [];
    const milestone = item.readerDate?.startsWith("规则生效于 ") || item.readerDate?.startsWith("已公布于 ");
    const dateOnly = item.readerDate === `${item.readerDay}（原文日期）` || !item.publishedAt;
    if (item.readerDay && (milestone || (dateOnly && !item.readerDate?.startsWith("更新于 ")))) {
      const day = item.readerDay;
      return day >= earliestDay && day <= today ? [{item, dateTime: day, label: milestone ? item.readerDate : day}] : [];
    }
    if (!item.publishedAt) return [];
    const publishedAt = Date.parse(item.publishedAt);
    return publishedAt >= now - 48 * 3_600_000 && publishedAt <= now
      ? [{item, dateTime: item.publishedAt, label: beijingDate(publishedAt)}] : [];
  }).slice(0, 3);
  return cachedPage(request.signal, 60, { items: library.items, news: recent, practices: recentPractices(library.items, today),
    privateReader: !!localReaderApiPath("/api/site/timeline") }, upstream);
}

export function meta({loaderData, location}: Route.MetaArgs) {
  const params = new URLSearchParams(location.search);
  const app = loaderData?.items.find(a => a.slug === params.get("app"));
  return [...pageMeta({ title: app ? app.title + " · 电商 AI" : "电商 AI 应用手册", path: app ? "/commerce-ai?app=" + app.slug : "/commerce-ai",
    description: app?.summary ?? "按市场与经营环节查找、对照电商 AI 应用，核对商家能做什么、适用条件和官方原文。",
    noindex: loaderData?.privateReader || guideFilters.some(k => params.has(k)) }), { tagName: "link", rel: "alternate", type: "application/rss+xml", title: "电商 AI 实测", href: "/feed/commerce-trials.xml" }] as ReturnType<typeof pageMeta>;
}

function pathFor(current: URLSearchParams, changes: Record<string, string | null>, anchor = "") {
  const next = new URLSearchParams(current);
  for (const [key, value] of Object.entries(changes)) {
    if (value) next.set(key, value);
    else next.delete(key);
  }
  return "/commerce-ai" + (next.size ? "?" + next.toString() : "") + (anchor ? "#" + anchor : "");
}

function Source({app}: {app: CommerceAIApplication}) {
  return <a className="field-source" href={app.sourceUrl} target="_blank" rel="noopener noreferrer">{app.sourceName}<span aria-hidden="true"> ↗</span></a>;
}

function Filter({label, field, options, params}: {label: string; field: string; options: string[]; params: URLSearchParams}) {
  const current = params.get(field) ?? "";
  return <div className="field-filter"><span>{label}</span><nav aria-label={label}>
    {["", ...options].map(value => <Link key={value} to={pathFor(params, {[field]:value, app:null}, "cases")} preventScrollReset
      aria-current={current === value ? "true" : undefined}>{value || "全部"}</Link>)}
  </nav></div>;
}

function ComparedTrials({items, params}: {items: CommerceAIApplication[]; params: URLSearchParams}) {
  if (!items.some(item => item.editorialTrial)) return null;
  return <section className="field-compare-proof" aria-labelledby="compare-proof-heading">
    <h3 id="compare-proof-heading">本站实测</h3>
    <div className="field-compare-proof-grid">{items.map(item => {
      const trial = item.editorialTrial;
      return <article key={item.slug} aria-label={item.title}>
        <h4>{item.title}</h4>
        {trial ? <>
          <p className="field-compare-proof-date">实测日期 <time dateTime={trial.reportedAt}>{beijingDate(trial.reportedAt)}</time></p>
          <dl>
            <div><dt>样本</dt><dd>{trial.sample}</dd></div>
            <div><dt>实测结果</dt><dd>{trial.result}</dd></div>
            <div><dt>适用范围</dt><dd>{trial.limitation}</dd></div>
          </dl>
          <Link aria-label={`查看「${item.title}」的实测详情`} to={pathFor(params,{app:item.slug},"field-test")}>
            查看实测详情 <span aria-hidden="true">→</span>
          </Link>
        </> : <p>暂无本站实测</p>}
      </article>;
    })}</div>
  </section>;
}

function Compare({items, params}: {items: CommerceAIApplication[]; params: URLSearchParams}) {
  if (!items.length) return null;
  const fields = [["资料依据","evidenceKind"],["经营环节","workflow"],["适用市场","market"],["商家可以怎么用","merchantAction"],["怎样判断有效","evaluation"],["适用条件与限制","limitation"]] as const;
  return <section id="compare" className="field-panel" aria-labelledby="compare-heading">
    <div className="field-section-title"><h2 id="compare-heading">应用对照</h2><Link to={pathFor(params,{compare:null},"cases")}>清空对照</Link></div>
    {items.length === 1 ? <p>已选「{items[0].title}」。再选一项，即可比较使用方式和适用条件。</p> : <>
      <ComparedTrials items={items} params={params}/>
      <table className="field-table"><caption className="sr-only">两项电商 AI 应用的使用条件与资料来源</caption>
        <thead><tr><td></td>{items.map(a => <th key={a.slug} scope="col"><span>{a.platform}</span>{a.title}</th>)}</tr></thead>
        <tbody>{fields.map(([label,key]) => <tr key={key}><th scope="row">{label}</th>{items.map(a => <td key={a.slug}>{a[key]}</td>)}</tr>)}
          <tr><th scope="row">官方原文</th>{items.map(a => <td key={a.slug}><time>{a.publishedOn}</time><Source app={a}/></td>)}</tr>
        </tbody>
      </table>
    </>}
  </section>;
}

export default function CommerceAI() {
  const {items, news, practices} = useLoaderData<typeof loader>();
  const [params] = useSearchParams();
  const markets = [...new Set(items.map(a => a.market))].sort();
  const workflows = [...new Set(items.map(a => a.workflow))];
  const active = items.find(a => a.slug === params.get("app"));
  const showRecent = !params.has("app") && !guideFilters.some(key => params.get(key));
  const platform = params.get("platform");
  const filters = { market: params.get("market"), workflow: params.get("workflow") };
  const tested = params.get("tested") === "1";
  const filtered = items.filter(a => (!tested || !!a.editorialTrial) && (!params.get("kind") || a.evidenceKind === params.get("kind"))
    && (!filters.market || a.market === filters.market) && (!filters.workflow || a.workflow === filters.workflow)
    && (!platform || matchesNamedPlatform(a.platform, platform)));
  const platforms = new Set(items.map(a => a.platform));
  if (platform && items.some(a => matchesNamedPlatform(a.platform, platform))) platforms.add(platform);
  const matches = matchApplications(filtered, params.get("q") ?? "");
  const compared = [...new Set((params.get("compare") ?? "").split(","))].flatMap(slug => items.find(a => a.slug === slug) ?? []).slice(0,2);
  const compareSlugs = compared.map(a => a.slug);
  return <div className="commerce-field">
    <PhoneBar title="电商 AI"/>
    {!active && <header className="field-mast">
      <div><h1 data-page-title>电商 AI<br/>应用手册</h1>
        <p>按经营环节，查平台已推出的 AI 功能、使用条件和商家可以试做的第一步。</p>
        <a href="#cases">查阅应用 <span aria-hidden="true">↓</span></a>
      </div><img src={cover} width="960" height="640" alt="" />
    </header>}
    {showRecent && <RecentPracticeList items={practices} />}
    {!active && <section className="field-news" aria-label="电商 AI 精选动态"><h2>近期电商 AI 动态</h2>
      {news.length === 0 && <p>近期暂无通过评分的电商 AI 动态。</p>}
      {news.map(({item, dateTime, label}) => <Link key={item.id} to={"/items/"+item.id}>
        <span>{item.source.name} · <time dateTime={dateTime}>{label}</time></span>{item.title}
      </Link>)}
      <Link to="/all?category=ai-commerce">查看电商 AI 资讯库 <span aria-hidden="true">→</span></Link>
    </section>}
    {!active && <TrialList items={trialPreviews(items).slice(0, 2)} />}
    {active && <section id="application" className="field-panel" aria-labelledby="app-heading">
      <Link className="field-breadcrumb" to={pathFor(params,{app:null},"cases")}>← 电商 AI 应用手册</Link>
      <div className="field-kicker">{active.evidenceKind} <span>／</span> {active.platform} <span>／</span> {active.market} <span>／</span> {active.workflow}</div>
      <h1 id="app-heading" data-page-title>{active.title}</h1><p>{active.summary}</p>
      <dl className="field-facts"><div><dt>商家可以怎么用</dt><dd>{active.merchantAction}</dd></div>
        <div><dt>怎样判断有效</dt><dd>{active.evaluation}</dd></div>
        <div><dt>适用条件与限制</dt><dd>{active.limitation}</dd></div></dl>
      <div className="field-foot"><span>原文发布 <time>{active.publishedOn}</time></span><Source app={active}/>{active.guideUrl && <a href={active.guideUrl} target="_blank" rel="noopener noreferrer">操作说明 ↗</a>}</div>
      {active.editorialTrial && <section id="field-test" className="mt-5 scroll-mt-20 border-t border-line pt-4" aria-label="本站实测">
        <h2 className="mb-2 text-lg font-semibold text-ink">{active.editorialTrial.question}</h2>
        <p className="text-sm text-ink-3">本站实测 · <time dateTime={active.editorialTrial.reportedAt}>{beijingDate(active.editorialTrial.reportedAt)}</time></p>
        <dl className="field-facts">
          <div><dt>样本</dt><dd>{active.editorialTrial.sample}</dd></div>
          <div><dt>比较方法</dt><dd>{active.editorialTrial.method}</dd></div>
          <div><dt>结果</dt><dd>{active.editorialTrial.result}</dd></div>
          <div><dt>适用范围</dt><dd>{active.editorialTrial.limitation}</dd></div>
        </dl><a className="text-sm text-accent hover:underline" href={active.editorialTrial.dataUrl} target="_blank" rel="noopener noreferrer">查看样本出处 ↗</a>
        <a className="ml-4 text-sm text-accent hover:underline" href={trialScripts[active.editorialTrial.script]} download={active.editorialTrial.script + ".py"}>下载复现实验脚本</a>
      </section>}
      <SavingsCalculator key={active.slug} workflow={active.workflow} />
    </section>}
    {params.has("app") && !active && <p className="field-missing">这项应用暂未收录。<Link to={pathFor(params,{app:null},"cases")}>查看目录</Link></p>}
    <Compare items={compared} params={params}/>
    <section id="cases" className="field-index" aria-labelledby="case-heading">
      <div className="field-section-title"><h2 id="case-heading">应用目录</h2><span>{matches.length} 份档案</span></div>
      <form method="get" action="/commerce-ai#cases" role="search" aria-label="搜索电商 AI 应用" className="my-3 flex flex-wrap gap-2">
        {["market","workflow","kind","compare","tested"].map(k => params.get(k) && <input key={k} type="hidden" name={k} value={params.get(k)!} />)}
        <select key={platform} name="platform" defaultValue={platform ?? ""} aria-label="平台或工具" className="w-full rounded-control border border-line bg-surface px-2 py-2 text-sm sm:w-auto sm:max-w-60">
          <option value="">全部平台与工具</option>
          {[...platforms].sort((a,b) => a.localeCompare(b,"zh-CN")).map(name => <option key={name} value={name}>{name}</option>)}
        </select>
        <input key={params.get("q")} className="min-w-0 flex-1 rounded-control border border-line bg-surface px-3 py-2 text-sm" type="search" name="q" defaultValue={params.get("q") ?? ""} aria-label="案例关键词" placeholder="搜索用法、权限或实测结果" maxLength={200}/>
        <button className="rounded-control border border-line px-4 text-sm">搜索</button>
      </form>
      <div className="field-controls"><Filter label="市场" field="market" options={markets} params={params}/>
        <Filter label="环节" field="workflow" options={workflows} params={params}/>
        <Filter label="依据" field="kind" options={[...new Set(items.map(a => a.evidenceKind))]} params={params}/>
        {items.some(a => a.editorialTrial) && <div className="field-filter"><span>本站实测</span><nav aria-label="按本站实测筛选">
          <Link to={pathFor(params,{tested:null,app:null},"cases")} aria-current={!tested ? "true" : undefined}>全部</Link>
          <Link to={pathFor(params,{tested:"1",app:null},"cases")} aria-current={tested ? "true" : undefined}>有实测结果</Link>
        </nav></div>}</div>
      {matches.length===0 && <p className="field-missing">这个组合暂时没有已核对的案例。 <Link to={pathFor(params,{market:null,workflow:null,platform:null,kind:null,q:null,tested:null,app:null},"cases")}>查看全部应用</Link></p>}
      {matches.map(a => {
        const selected = compareSlugs.includes(a.slug);
        const canCompare = selected || compared.length < 2;
        const selection = selected ? compareSlugs.filter(s => s!==a.slug) : [...compareSlugs,a.slug];
        return <article className="field-entry" key={a.slug}>
          <div className="field-index-meta"><strong>{a.platform}</strong><span>{a.market}</span></div>
          <div><div className="field-kicker">{a.workflow} · {a.evidenceKind}</div><h3><Link to={pathFor(params,{app:a.slug},"application")}>{a.title}</Link></h3><p>{a.summary}</p>
            <div className="field-foot"><span>原文发布 <time>{a.publishedOn}</time></span><Link to={pathFor(params,{app:a.slug},"application")}>用法与限制 <span aria-hidden="true">↗</span></Link>
            {canCompare && <Link aria-label={(selected ? "移出对照：" : "加入对照：")+a.title} className="field-compare-link" to={pathFor(params,{compare:selection.join(",")},selection.length===2 ? "compare" : "cases")} preventScrollReset>{selected?"移出对照":"加入对照"}</Link>}
            </div></div>
        </article>;
      })}
    </section>
  </div>;
}
