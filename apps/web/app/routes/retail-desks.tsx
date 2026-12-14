import { data, Form, Link, useLoaderData } from "react-router";
import { beijingTime, beijingDate } from "@aihot/contracts/time";
import type { RetailDesks } from "../../../../modules/local-reader/retail-desks";
import type { Route } from "./+types/retail-desks";
import { PhoneBar } from "../components/shell/PhoneBar";
import { cachedPage, loadOr404 } from "../lib/api.server";
import { platformOriginalsPath, statuses } from "../lib/local-reader";
import { hasLocalReader } from "../lib/personal-reader.server";
import { practiceForPlatform, relatedLibrary } from "../lib/commerce-library.server";

export { pageHeaders as headers } from "../lib/api.server";
export const handle = { tab: "featured", name: "平台原文" };
function sourceTitle(section?: string) {
  if (section === "flash") return "亿邦电商快讯";
  if (section === "related") return "亿邦其他报道";
  return "亿邦未来零售";
}
export const meta = ({ loaderData }: Route.MetaArgs) => [{ title: sourceTitle(loaderData?.section) + " · ECHO HOT" }, { name: "robots", content: "noindex, nofollow" }];
export async function loader({ request }: Route.LoaderArgs) {
  if (!hasLocalReader()) throw data({message: "not_found"}, {status: 404});
  const url = new URL(request.url);
  const [result, library] = await Promise.all([
    loadOr404<RetailDesks>("/api/site/retail-desks" + url.search, {signal: request.signal}),
    url.searchParams.get("platform") ? relatedLibrary(request.signal) : [],
  ]);
  return cachedPage(request.signal, 0, {...result, practice: practiceForPlatform(library, result.platform)});
}

function deskPath(platform: string, range = "all", page = 1, section = "retail", query = "") {
  const params = new URLSearchParams();
  if (section !== "retail") params.set("section", section);
  if (platform) params.set("platform", platform);
  if (range !== "all") params.set("range", range);
  if (page > 1) params.set("page", String(page));
  if (query) params.set("q", query);
  return "/retail-desks" + (params.size ? "?" + params.toString() : "");
}

// Destinations of the publisher's “查看更多资讯” links on each desktop homepage tab.
const publisherDesks: Record<string, string> = {
  淘宝天猫: "taobaotianmao", 抖音: "douyin", 京东: "jingdong", 视频号: "tengxun",
  美团: "meituan", 快手: "kuaishou", 拼多多: "pinduoduo", 小红书: "xiaohongshu",
};

export default function RetailDesk() {
  const d = useLoaderData<typeof loader>();
  const isFlash = d.section === "flash";
  const isRelated = d.section === "related";
  const isRetail = d.section === "retail";
  const listingPath = (platform: string, range = "all", page = 1) => deskPath(platform,range,page,d.section,d.query);
  const active = d.platforms.find(p => p.name === d.platform);
  const publisherDesk = isRetail && active ? publisherDesks[active.name] : undefined;
  const allCheckedToday = isRetail ? d.platforms.length > 0 && d.platforms.every(p => p.checkedToday) : d.checkedToday && !d.readFailed;
  return <div className="mx-auto max-w-4xl pb-12"><PhoneBar title="平台原文" />
    <header className="border-b-2 border-ink pb-4 pt-4">
      <Link to="/" className="text-sm text-accent hover:underline">← 经营精选</Link>
      <h1 data-page-title className="my-3 font-serif text-3xl font-semibold text-ink">{sourceTitle(d.section)}</h1>
      <p className="text-sm text-ink-2">{isFlash ? <>从亿邦电商快讯列表读到 {d.total} 篇。选择平台可查看标题提到该平台的快讯。</>
        : isRelated ? <>从亿邦「未来零售总栏」和「每日精选」按标题找出平台相关报道，共 {d.total} 篇。各平台已在本栏或快讯列出的同一篇文章会合并。</>
        : <>本机订阅了 {d.platforms.length} 个平台栏目，跨栏合并后共 {d.total} 篇原文。这里也可查看历史报道和未入选的文章。</>}</p>
    </header>
    <Link to={platformOriginalsPath(d.platform,d.range,d.query)} className="mt-3 inline-block text-sm text-accent hover:underline">{d.platform || "国内平台"}官方原文 →</Link>
    {publisherDesk && <a href={`https://www.ebrun.com/information/retail-${publisherDesk}`} target="_blank" rel="noopener noreferrer"
      className="ml-4 mt-3 inline-block text-sm text-accent hover:underline">去亿邦看更多{d.platform}报道 ↗</a>}
    {d.practice && <Link to={d.practice.href} className="ml-4 mt-3 inline-block text-sm text-accent hover:underline">{d.practice.name} AI 实践 · {d.practice.count} 份 →</Link>}
    {(d.flashStatus || d.hasRelated) && <nav aria-label="亿邦来源" className="my-3 flex flex-wrap gap-x-4 gap-y-2 text-sm font-medium">
      <Link to={deskPath(d.platform,d.range,1,"retail",d.query)} aria-current={isRetail ? "page" : undefined} className="text-accent aria-[current=page]:underline">未来零售栏目</Link>
      {d.flashStatus && <Link to={deskPath(d.platform,d.range,1,"flash",d.query)} aria-current={isFlash ? "page" : undefined} className="text-accent aria-[current=page]:underline">电商快讯</Link>}
      {d.hasRelated && <Link to={deskPath(d.platform,d.range,1,"related",d.query)} aria-current={isRelated ? "page" : undefined} className="text-accent aria-[current=page]:underline">其他栏目提及</Link>}
    </nav>}
    {isFlash && !active && <p className="text-xs text-ink-3">{!d.flashStatus || d.flashStatus.status === "error" ? "本次快讯读取未成功。" : ""}{d.flashStatus?.checkedAt && "最近读到快讯 " + beijingDate(d.flashStatus.checkedAt) + " " + beijingTime(d.flashStatus.checkedAt)}</p>}
    <nav aria-label="亿邦平台栏目" className="my-4 flex flex-wrap gap-2">
      {[{name:"",count:d.allCount,checkedToday:allCheckedToday}, ...d.platforms].map(p => <Link key={p.name} to={listingPath(p.name,d.range)} aria-current={p.name === d.platform ? "page" : undefined}
        className="rounded-control border border-line px-3 py-1.5 text-sm aria-[current=page]:bg-ink aria-[current=page]:text-surface">{p.name || "全部"} · {d.range === "today" && !p.checkedToday && p.count === 0 ? "待核对" : p.count}</Link>)}
    </nav>
    <Form method="get" action="/retail-desks" role="search" aria-label="搜索亿邦原文" className="my-4 flex flex-wrap items-center gap-2">
      {d.platform && <input type="hidden" name="platform" value={d.platform}/>}
      {!isRetail && <input type="hidden" name="section" value={d.section}/>}
      {d.range !== "all" && <input type="hidden" name="range" value={d.range}/>}
      <input key={d.query} type="search" name="q" aria-label="亿邦原文关键词" maxLength={200} defaultValue={d.query} placeholder="搜索标题和摘要，如海澜之家、巨量引擎"
        className="min-w-0 flex-1 rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink"/>
      <button className="rounded-control bg-ink px-4 py-2 text-sm text-surface">搜索原文</button>
      {d.query && <Link to={deskPath(d.platform,d.range,1,d.section)} className="text-sm text-accent hover:underline">清除关键词</Link>}
    </Form>
    {d.officialNews.length > 0 && <section className="my-5 border-y border-line py-3" aria-label="近期平台官方公告">
      <h2 className="mb-2 text-lg font-semibold text-ink">近期平台官方公告</h2>
      <ul className="space-y-3">{d.officialNews.map(item => <li key={item.id}>
        <p className="text-xs text-ink-3">{item.source} · {item.phase === "effective" ? item.effectiveDay + " 生效" : item.phase === "announced" ? item.eventDay + " 公布 · " + item.effectiveDay + (item.effectiveExpected ? " 预计生效" : " 生效") : item.eventDay + " 发布"}</p>
        <Link className="font-medium text-accent hover:underline" to={"/items/"+item.id}>{item.title}</Link>
      </li>)}</ul>
    </section>}
    <h2 className="border-b border-line pb-2 text-xl font-semibold text-ink">{d.platform ? d.platform + (isFlash ? " · 相关快讯" : isRelated ? " · 其他栏目提及" : " · 亿邦原文") : isFlash ? "全部快讯" : "全部原文"} <small className="text-sm font-normal text-ink-3">{d.query ? `“${d.query}”匹配 ` : ""}{d.filtered} 篇</small></h2>
    {(d.checkedToday === false || d.readFailed) && <p className="text-sm text-ink-2">{d.readFailed ? "本次读取未完成。下方显示上次读到的原文。" : "今天的栏目尚待核对。下方显示此前已收录的原文。"}</p>}
    <nav aria-label="按亿邦原文发布日期筛选" className="my-3 flex flex-wrap gap-2">
      {([["all","全部日期"],["today","今天"],["week","近 7 天"]] as const).map(([range,label]) =>
        <Link key={range} to={listingPath(d.platform,range)} aria-current={range === d.range ? "page" : undefined}
          className="rounded-control px-3 py-1 text-sm text-ink-2 hover:text-accent aria-[current=page]:text-accent aria-[current=page]:underline aria-[current=page]:font-semibold">{label} · {range === "today" && d.checkedToday === false ? "待核对" : d.periods[range]}</Link>)}
    </nav>
    {d.scoreState !== "unavailable" && d.filtered > 0 && <p className="mt-2 text-sm text-ink-2" aria-label="本栏筛选结果">
      {Object.entries(statuses).flatMap(([status, label]) => {
        const count = d.byStatus[status as keyof typeof statuses];
        return count ? [`${label} ${count} 篇`] : [];
      }).join(" · ")}
    </p>}
    {active && <p className="mt-2 text-xs text-ink-3">{active.latestDay && "最近一篇刊于 " + active.latestDay + "。"}{active.status === "error" ? "本次读取失败。" : ""}{!isRelated && active.checkedAt && "上次读到栏目 " + beijingDate(active.checkedAt) + " " + beijingTime(active.checkedAt)}</p>}
    {d.scoreState !== "complete" && <p className="mt-2 text-sm text-ink-3">本批评分暂未完成，可先阅读原文。</p>}
    {!d.items.length && <p className="py-5 text-sm text-ink-3">{d.range !== "all" && d.periods.all ? <>{d.range === "today" ? "今天" : "近 7 天"}该栏暂无{d.query ? "匹配" : "已收录的"}原文。 {d.range === "today" && d.periods.week > 0 && <><Link to={listingPath(d.platform,"week")} className="text-accent hover:underline">查看近 7 天已收录的 {d.periods.week} 篇{d.query ? "匹配原文" : "原文"}</Link> · </>}<Link to={listingPath(d.platform)} className="text-accent hover:underline">查看全部日期的 {d.periods.all} 篇{d.query ? "匹配原文" : "原文"}</Link></>
      : d.query ? <>当前范围没有找到与“{d.query}”匹配的已收录原文，可换个关键词或清除关键词再试。</> : "当前栏目暂无已读取原文。"}</p>}
    <ul>{d.items.map(a => <li key={a.url} className="border-b border-line py-3">
      <p className="mb-1 text-xs text-ink-3">{a.publishedAt ? beijingDate(a.publishedAt)+" "+beijingTime(a.publishedAt) : a.publicationDay ?? "原站未列日期"}{a.platforms.length > 0 && " · " + a.platforms.join("、")}</p>
      <a href={a.url} target="_blank" rel="noopener noreferrer" className="font-medium leading-relaxed text-ink hover:text-accent hover:underline">{a.title} ↗</a>
      {a.excerpt && <p className="my-1 text-sm leading-relaxed text-ink-2">{a.excerpt}</p>}
      <p className="mt-1 text-xs text-ink-3">{statuses[a.status]}{a.score !== null && " · "+a.score+" 分"}{a.score !== null && a.threshold !== null && " / 入选线 "+a.threshold+" 分"}</p>
      {a.selectionNote && <details className="mt-1 text-xs leading-relaxed text-ink-2">
        <summary className="w-fit cursor-pointer">查看评分理由</summary><p className="mt-1">{a.selectionNote}</p>
      </details>}
      {a.selectedItemId && <Link className="mt-1 inline-block text-xs text-accent hover:underline" to={"/items/"+a.selectedItemId}>阅读入选报道 →</Link>}
      {a.relatedItemId && <Link className="mt-1 inline-block text-xs text-accent hover:underline" to={"/items/"+a.relatedItemId}>查看同一事件的官方进展 →</Link>}
    </li>)}</ul>
    {d.pages > 1 && <nav aria-label="原文分页" className="mt-4 flex items-center gap-4 text-sm">
      {d.page > 1 && <Link to={listingPath(d.platform,d.range,d.page-1)}>上一页</Link>}<span>{d.page} / {d.pages}</span>
      {d.page < d.pages && <Link to={listingPath(d.platform,d.range,d.page+1)}>下一页</Link>}</nav>}
  </div>;
}
