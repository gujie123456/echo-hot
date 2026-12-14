import { SITE } from "@aihot/site";
import { Form, Link, data, useSearchParams } from "react-router";
import type { LocalReaderView, LocalStatus } from "../../../../../modules/local-reader/types";
import type { Route } from "./+types/local-reader";
import { bj, num } from "../../features/admin/format";
import { AdminPage, Badge, Button, Card, Empty, Input, Pager, Select, Stat } from "../../features/admin/ui";
import { articleDate, statuses } from "../../lib/local-reader";
import { adminGet } from "../../lib/admin.server";
import { hasLocalReader } from "../../lib/personal-reader.server";

export async function loader({ request }: Route.LoaderArgs) {
  if (!hasLocalReader()) throw data({ message: "not_found" }, { status: 404 });
  return adminGet<LocalReaderView>(request, `/api/admin/local-reader${new URL(request.url).search}`);
}

export const meta: Route.MetaFunction = () => [{ title: `真实信源与评分 · ${SITE.name} 后台` }];
function Article({ row }: { row: LocalReaderView["rows"][number] }) {
  return (
    <article className="border-b border-line px-4 py-4 last:border-b-0 sm:px-5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-3">
        <Badge tone={row.status === "selected" ? "accent" : row.status === "failed" ? "bad" : "muted"}>{statuses[row.status]}</Badge>
        <span>{row.channels.join("、") || row.source}</span>
        <span>{articleDate(row)}</span>
      </div>
      {row.correction && <p className="mt-2 text-[12px] text-ink-2">
        编辑核对 {row.correction.checkedOn} · <a href={row.correction.evidenceUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">{row.correction.source}</a>
      </p>}
      <h3 className="mt-2 break-words text-[15px] font-semibold leading-relaxed text-ink">
        <a href={row.url} target="_blank" rel="noopener noreferrer" className="hover:text-accent hover:underline">{row.title}</a>
      </h3>
      {row.officialEvent && <div className="mt-2 text-[13px] leading-relaxed text-ink-2">
        <p>{row.officialEvent.summary}</p>
        <p className="text-[12px] text-ink-3">
          {row.officialEvent.phase === "announced" ? "正式公布" : "规则生效"} · {row.officialEvent.eventDay}
          {row.officialEvent.phase === "announced" && ` · ${row.officialEvent.effectiveExpected ? "预计生效日" : "主要调整生效日"} ${row.officialEvent.effectiveDay}`}
        </p>
        {row.officialEvent.relatedUrls.length > 0 && <details className="mt-1">
          <summary className="cursor-pointer">同一事件的报道（{row.officialEvent.relatedUrls.length} 篇）</summary>
          <ul className="pl-3">{row.officialEvent.relatedUrls.map(url => <li key={url} className="break-all">
            <a href={url} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">{url}</a>
          </li>)}</ul>
        </details>}
      </div>}
      {(row.firstScore !== null || row.secondScore !== null || row.score !== null) && (
        <div className="num mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[13px] text-ink-3">
          <strong className="text-ink">综合 {row.score ?? "—"} 分</strong>
          <span>第一轮 {row.firstScore ?? "—"}</span><span>第二轮 {row.secondScore ?? "—"}</span>
          {row.threshold !== null && <span>入选门槛 {row.threshold}{row.tier && `（${row.tier}）`}</span>}
        </div>
      )}
      {row.reason && <p className="mt-2 text-[13px] leading-relaxed text-ink-2">{row.reason}</p>}
      {row.toolReviewQuote && <div className="mt-3 border-l-2 border-amber/50 pl-3 text-[13px] leading-relaxed text-ink-2">
        <p className="font-semibold">商家功能待复核</p>
        <blockquote className="mt-1"><span className="font-medium">官方原句　</span>{row.toolReviewQuote}</blockquote>
        {row.modelReviewReason && <p className="mt-1"><span className="font-medium">模型落选理由　</span>{row.modelReviewReason}</p>}
        {row.checkedToolScope && <p className="mt-1"><span className="font-medium">原文交叉核对 · {row.checkedToolScope.checkedOn}　</span>
          {row.checkedToolScope.finding} <a href={row.checkedToolScope.reference} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">核对出处</a></p>}
      </div>}
      {row.evidence && <blockquote className="mt-2 border-l-2 border-accent/40 pl-3 text-[13px] leading-relaxed text-ink-2"><span className="font-medium">依据摘录　</span>{row.evidence}</blockquote>}
      {row.excerpt && row.excerpt !== row.evidence && (
        <details className="mt-2 text-[12.5px] text-ink-3">
          <summary className="w-fit cursor-pointer hover:text-ink">查看来源摘要</summary>
          <p className="mt-1.5 max-w-prose break-words text-[13px] leading-relaxed">{row.excerpt}</p>
        </details>
      )}
    </article>
  );
}

export default function LocalReader({ loaderData: view }: Route.ComponentProps) {
  const [sp] = useSearchParams();
  const { totals, channels, rows } = view;
  const failed = channels.filter((channel) => channel.status === "error").length;
  const reviewed = channels.filter((channel) => channel.refreshMode != null).length;
  const filtered = ["q", "channel", "status"].some((key) => sp.get(key));
  return (
    <AdminPage title="真实信源与评分" subtitle={view.checkedAt ? `最近同步 ${bj(view.checkedAt, true)}（北京时间）` : "本机采集记录"}>
      {view.notice && <p role="status" className="mb-4 rounded-control bg-amber/10 px-4 py-3 text-[13px] text-ink">{view.notice}</p>}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="真实信源" value={num(totals.sources)} hint={`${totals.channels} 个栏目`} />
        <Stat label="去重原文" value={num(totals.articles)} />
        <Stat label="已完成两轮评分" value={num(totals.scored)} />
        <Stat label="已入选" value={num(totals.selected)} tone="ok" />
      </div>
      {!!channels.length && <details className="mb-5 rounded-panel bg-surface px-4 ring-1 ring-line">
        <summary className="cursor-pointer py-3 text-[14px] font-medium text-ink">栏目与同步情况
          <span className="ml-2 text-[12px] font-normal text-ink-3">{channels.length - reviewed} 个订阅栏目{reviewed > 0 && ` · ${reviewed} 个核对快照`}{failed > 0 && ` · ${failed} 个读取失败`}</span>
        </summary>
        <p className="border-t border-line py-2 text-[12px] text-ink-3">最新原刊按已收录条目统计。有时刻的换算为北京时间；仅有日期的保留原文日期。核对、更新、生效时间及未来日期不计入。</p>
        <ul className="grid divide-y divide-line border-t border-line">
          {channels.map((channel) => <li key={channel.name} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5 text-[13px]">
            <div className="flex flex-wrap items-baseline gap-2">
              <Link to={`?channel=${encodeURIComponent(channel.name)}`} className="font-medium text-ink hover:text-accent">{channel.name}</Link>
              <span className="num text-ink-3">{num(channel.count)} 条</span>
              <span className="text-[12px] text-ink-3">{channel.latestPublicationDay ? `最新原刊 ${channel.latestPublicationDay}` : channel.count ? "原刊日期缺失或无有效日期" : "最新原刊：尚无条目"}</span>
              {channel.sourcePage && <a href={channel.sourcePage} target="_blank" rel="noopener noreferrer" className="text-accent">来源主页</a>}
            </div>
            <div className="flex flex-wrap gap-2 text-[12px] text-ink-3">
              <Badge tone={channel.status === "error" ? "bad" : channel.browserObservedAt ? "muted" : "ok"}>{channel.status === "error" ? "本次读取失败" : channel.browserObservedAt ? "自动读取失败，已在浏览器核对" : channel.refreshMode === "verified" ? "已核对官方原文" : channel.refreshMode === "reviewed" ? "本机已核对" : "正常"}</Badge>
              {channel.browserObservedAt && <span>浏览器核对于 {bj(channel.browserObservedAt, true)}</span>}
              {channel.lastAttemptAt && <span>检查于 {bj(channel.lastAttemptAt, true)}</span>}
              {channel.status === "error" && <span>{channel.lastSuccessAt ? `上次成功 ${bj(channel.lastSuccessAt, true)}` : "尚未读取成功"}</span>}
            </div>
          </li>)}
        </ul>
      </details>}
      {view.ruleReview && <details className="mb-5 rounded-panel bg-surface px-4 ring-1 ring-line" open={view.ruleReview.candidates.length > 0}>
        <summary className="cursor-pointer py-3 text-[14px] font-medium text-ink">今天生效的国内规则线索 · 待核对（{view.ruleReview.candidates.length}）</summary>
        <p className="border-t border-line py-3 text-[13px] leading-relaxed text-ink-2">{view.ruleReview.day}（北京时间）。从当前保留的报道摘要中提取；原报道可能较早，须核对官方原文是否仍有效。此清单不代表入选，不影响评分和首页。已关联官方核对记录的报道不再列出。</p>
        {view.ruleReview.candidates.length ? <ul className="divide-y divide-line">{view.ruleReview.candidates.map(row => <li key={row.url} className="py-3 text-[13px] leading-relaxed">
          <a href={row.url} target="_blank" rel="noopener noreferrer" className="font-medium text-ink hover:text-accent hover:underline">{row.title}</a>
          <p className="mt-1 text-[12px] text-ink-3">{row.source} · 原文发布于 {row.publicationDay ? `${row.publicationDay}（仅有日期）` : bj(row.publishedAt!, true)}</p>
          <blockquote className="mt-2 border-l-2 border-amber/50 pl-3 text-ink-2">原文线索　{row.quote}</blockquote>
          {row.inferredYear && <p className="mt-1 text-[12px] text-ink-3">原句未写年份，按报道发布年份列为待核线索。</p>}
        </li>)}</ul> : <p className="pb-3 text-[13px] text-ink-3">当前保留的摘要中没有尚待核对的明确线索；这不表示今天没有规则生效。</p>}
      </details>}
      <Card pad={false} title="文章与评分" right={<span>共 {num(view.filteredCount)} 篇 · <Link to="/admin/local-reader?status=tool-review" className="text-accent hover:underline">商家功能复核（{num(view.toolReviewCount)}）</Link></span>}>
        {sp.get("status") === "tool-review" && <p className="border-b border-line px-4 py-3 text-[13px] text-ink-2">本批一手原文提到了已开放的商家功能，两轮综合分达标，但模型复核未入选。核对原文的开放范围、版本和重复报道后再作判断。</p>}
        <Form method="get" key={sp.toString()} className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <Input name="q" type="search" defaultValue={sp.get("q") ?? ""} placeholder="搜索文章" aria-label="搜索文章" className="min-w-0 sm:!w-52" />
          <Select aria-label="筛选栏目" name="channel" defaultValue={sp.get("channel") ?? ""} className="min-w-0 sm:!w-56">
            <option value="">全部栏目</option>
            {channels.map((channel) => <option key={channel.name} value={channel.name}>{channel.name}</option>)}
          </Select>
          <Select aria-label="筛选评分状态" name="status" defaultValue={sp.get("status") ?? ""} className="min-w-0 sm:!w-44">
            <option value="">全部评分状态</option>
            <option value="scored">已完成两轮评分（{totals.scored}）</option>
            <option value="tool-review">商家功能待复核（{view.toolReviewCount}）</option>
            {Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}（{view.statusCounts[key as LocalStatus] ?? 0}）</option>)}
          </Select>
          <Button type="submit" tone="primary">筛选</Button>
          {filtered && <Link to="/admin/local-reader" className="px-1 text-[13px] text-ink-3 hover:text-accent">清除筛选</Link>}
        </Form>
        {view.modelId && <p className="break-words border-b border-line bg-bg-sunk/50 px-4 py-2 text-[12px] text-ink-3">评分模型 {view.modelId}{view.scoredAt && ` · 评分时间 ${bj(view.scoredAt, true)}`}</p>}
        {rows.length ? rows.map((row) => <Article key={row.url} row={row} />) : <Empty>{filtered ? "没有符合这些条件的文章" : "还没有可查看的本机条目"}</Empty>}
      </Card>
      <Pager page={view.page} hasMore={view.page * view.pageSize < view.filteredCount} />
    </AdminPage>
  );
}
