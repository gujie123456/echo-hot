import { data, Form, Link, useLoaderData } from "react-router";
import { beijingDate, beijingTime } from "@aihot/contracts/time";
import type { PlatformOriginals } from "../../../../modules/local-reader/platform-originals";
import type { Route } from "./+types/platform-originals";
import { PhoneBar } from "../components/shell/PhoneBar";
import { cachedPage, loadOr404 } from "../lib/api.server";
import { practiceForPlatform, relatedLibrary } from "../lib/commerce-library.server";
import { hasLocalReader } from "../lib/personal-reader.server";
import { platformOriginalsPath as path, statuses } from "../lib/local-reader";

export { pageHeaders as headers } from "../lib/api.server";
export const handle = { tab: "featured", name: "平台官方原文" };
export const meta = () => [{title:"国内平台官方原文 · ECHO HOT"}, {name:"robots", content:"noindex, nofollow"}];
export async function loader({request}: Route.LoaderArgs) {
  if (!hasLocalReader()) throw data({message:"not_found"}, {status:404});
  const [result, archive] = await Promise.all([
    loadOr404<PlatformOriginals>("/api/site/platform-originals"+new URL(request.url).search, {signal:request.signal}),
    relatedLibrary(request.signal),
  ]);
  const items = result.items.map(row => ({...row, practices: archive
    .filter(app => app.sourceUrl === row.url || app.guideUrl === row.url)
    .map(({slug,title}) => ({slug,title}))}));
  return cachedPage(request.signal, 0, {...result, items, practice: practiceForPlatform(archive,result.platform)});
}

export default function OfficialPlatformPage() {
  const d = useLoaderData<typeof loader>();
  const link = (platform: string, range: string, query = "", page = 1) => path(platform,range,query,page,d.kind);
  const auto = d.channels.filter(c => c.mode === "auto").length;
  return <div className="mx-auto max-w-4xl pb-12">
    <PhoneBar title="平台官方原文" />
    <header className="border-b-2 border-ink py-4">
      <Link to="/" className="text-sm text-accent hover:underline">← 经营精选</Link>
      <h1 data-page-title className="my-3 font-serif text-3xl font-semibold text-ink">国内平台官方原文</h1>
      <p className="text-sm leading-relaxed text-ink-2">查看本机收录的平台公告、规则和集团新闻。可按原刊日或已核实的生效日查找。</p>
    </header>
    <nav aria-label="官方原文平台" className="my-4 flex flex-wrap gap-2">
      {["", ...d.platforms].map(p => <Link key={p} to={link(p,d.range,d.query)} aria-current={d.platform === p ? "page" : undefined}
        className="rounded-control border border-line px-3 py-1.5 text-sm aria-[current=page]:bg-ink aria-[current=page]:text-surface">{p || "全部平台"}</Link>)}
    </nav>
    {d.practice && <Link to={d.practice.href} className="mb-2 mr-4 inline-block text-sm text-accent hover:underline">{d.practice.name} AI 实践 · {d.practice.count} 份 →</Link>}
    {(!d.platform || d.platform === "抖音") && d.kind !== "news" &&
      <a href="https://school.jinritemai.com/doudian/web/rules/11691" target="_blank" rel="noopener noreferrer"
        className="mb-2 inline-block text-sm text-accent hover:underline">到抖音电商官网查看规则公示 ↗</a>}
    <Form method="get" action="/platform-originals" role="search" aria-label="查官方原文" className="my-3 flex flex-wrap gap-2">
      {d.platform && <input type="hidden" name="platform" value={d.platform}/>}
      {d.kind !== "all" && <input type="hidden" name="kind" value={d.kind}/>}
      {d.range !== "week" && <input type="hidden" name="range" value={d.range}/>}
      <input type="search" name="q" key={d.query} defaultValue={d.query} aria-label="官方原文关键词" maxLength={200}
        placeholder="搜索标题、平台或来源" className="min-w-0 flex-1 rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink"/>
      <button className="rounded-control bg-ink px-4 py-2 text-sm text-surface">搜索</button>
      {d.query && <Link to={link(d.platform,d.range)} className="self-center text-sm text-accent">清除关键词</Link>}
    </Form>
    <details className="my-4 border-y border-line py-3 text-sm">
      <summary className="w-fit cursor-pointer text-accent">来源与检查时间 · 自动订阅 {auto} 个，逐次核对 {d.channels.length-auto} 个</summary>
      <ul className="mt-2 divide-y divide-line">{d.channels.map(c => <li key={c.name} className="py-2">
        <a href={c.url} target="_blank" rel="noopener noreferrer" className="font-medium text-ink hover:underline">{c.name} ↗</a>
        <p className="mt-1 text-xs text-ink-3">{c.mode === "auto" ? "自动订阅" : "逐次核对"} · {c.checkedAt ? "上次读到 "+beijingDate(c.checkedAt)+" "+beijingTime(c.checkedAt) : "暂无成功记录"}{c.status !== "ok" && " · 最近读取失败"}</p>
      </li>)}</ul>
    </details>
    <nav aria-label="官方原文类型" className="my-4 flex flex-wrap gap-4 text-sm">
      {([["all","全部类型"],["rules","规则与公告"],["news","企业新闻"]] as const).map(([key,label]) =>
        <Link key={key} to={path(d.platform,d.range,d.query,1,key)} aria-current={key === d.kind ? "page" : undefined}
          className="text-ink-2 aria-[current=page]:font-semibold aria-[current=page]:text-accent aria-[current=page]:underline">{label} · {d.kinds[key]}</Link>)}
    </nav>
    <nav aria-label="官方原文日期" className="mb-3 flex flex-wrap gap-4 text-sm">
      {([["week","近 7 天"],["today","今天"],["all","全部日期"]] as const).map(([key,label]) =>
        <Link key={key} to={link(d.platform,key,d.query)} aria-current={key === d.range ? "page" : undefined}
          className="text-ink-2 aria-[current=page]:font-semibold aria-[current=page]:text-accent aria-[current=page]:underline">{label} · {d.periods[key]}</Link>)}
    </nav>
    {d.jdAmendments.length > 0 && <details className="my-4 rounded-control border border-line px-4 py-3 text-sm" open>
      <summary className="w-fit cursor-pointer font-semibold text-ink">京东规则更新公示 · {d.jdAmendments.length} 条待核对</summary>
      <p className="my-2 leading-relaxed text-ink-2">来自京东规则中心首屏，{beijingDate(d.jdAmendments[0]!.checkedAt)} 核对。日期由公示目录列出，实施情况以正式规则为准。</p>
      <ul className="divide-y divide-line">{d.jdAmendments.map(r => <li key={r.url} className="py-2">
        <p className="mb-1 text-xs text-ink-3">公示所列生效日 {r.effectiveDay}</p>
        <a href={r.url} target="_blank" rel="noopener noreferrer" className="leading-relaxed text-accent hover:underline">{r.title} ↗</a>
      </li>)}</ul>
    </details>}
    <h2 className="border-b border-line pb-2 text-lg font-semibold text-ink">{d.platform || "全部平台"} · {d.total} 篇{d.query && "匹配原文"}</h2>
    {!d.total && <p className="py-4 text-sm text-ink-2">当前范围暂无已收录的原文。{d.range !== "all" && d.periods.all > 0 && <Link to={link(d.platform,"all",d.query)} className="text-accent">查看全部日期的 {d.periods.all} 篇 →</Link>}</p>}
    <ul className="divide-y divide-line">{d.items.map(r => <li key={r.url} className="py-3">
      <p className="mb-1 text-xs leading-relaxed text-ink-3">{r.source} · {r.kind === "news" ? "企业新闻" : "规则与公告"} · {r.publishedDay ? "原刊 "+r.publishedDay+(r.publishedAt ? " "+beijingTime(r.publishedAt) : "") : "原站未列刊发日期"}
        {r.phase === "effective" && " · "+r.effectiveDay+" 生效"}{r.phase === "announced" && (r.effectiveExpected ? " · 预计生效，待正式通知 " : " · 公告所列生效日 ")+r.effectiveDay}</p>
      <a href={r.url} target="_blank" rel="noopener noreferrer" className="font-medium leading-relaxed text-ink hover:text-accent hover:underline">{r.title} ↗</a>
      {r.decision && <p className="mt-1 text-xs text-ink-3">{statuses[r.decision.status]} · {r.decision.score} 分{r.decision.threshold !== null && " / 入选线 "+r.decision.threshold+" 分"}</p>}
      {r.practices.map(app => <Link key={app.slug} className="mt-1 block text-sm text-accent hover:underline" to={"/commerce-ai?app="+encodeURIComponent(app.slug)}>相关实操 · {app.title} →</Link>)}
      {r.selectedId && <Link className="mt-1 block text-xs text-accent" to={"/items/"+r.selectedId}>阅读入选报道 →</Link>}
    </li>)}</ul>
    {d.pages > 1 && <nav aria-label="官方原文分页" className="my-4 flex gap-4 text-sm">
      {d.page > 1 && <Link to={link(d.platform,d.range,d.query,d.page-1)}>上一页</Link>}<span>{d.page} / {d.pages}</span>
      {d.page < d.pages && <Link to={link(d.platform,d.range,d.query,d.page+1)}>下一页</Link>}</nav>}
  </div>;
}
