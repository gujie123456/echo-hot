import { Link } from "react-router";
import type { LocalEditionCycle, LocalPublicationCycle } from "@aihot/contracts/admin";
import { bj, duration, num } from "./format";
import { Badge, Card, Empty } from "./ui";

const MODEL_STATUS: Partial<Record<string, string>> = {
  idle: "本轮无需评分",
  ran: "本轮评分已完成",
  reader_busy: "个人版正在使用模型",
  batch_time_limit: "已到本轮处理时限",
  price_expired_or_missing: "模型计费设置待核对",
  incomplete: "本轮仍有稿件待处理",
  failed: "本轮有稿件处理失败",
};

const PHASE: Partial<Record<string, string>> = {
  startup: "启动运行",
  collect: "采集信源",
  plan: "检查待处理稿件",
  analysis: "处理稿件",
  report: "检查日报",
  periods: "检查周报和月报",
  hot: "更新热点榜",
  status: "核对信源状态",
};

const COLLECTION_STATUS = {
  ok: { tone: "ok", label: "读取成功" },
  failed: { tone: "bad", label: "读取失败" },
  skipped: { tone: "muted", label: "跳过" },
} as const;

function EditionResult({ title, result }: { title: string; result: LocalEditionCycle | null }) {
  const statuses = result ? [
    { label: "已出刊", keys: result.issued, tone: "ok" },
    { label: "等待", keys: result.waiting, tone: "warn" },
    { label: "无入选", keys: result.quiet, tone: "muted" },
  ] as const : [];
  return (
    <div className="min-w-0 rounded-control bg-bg-sunk p-3">
      <h3 className="font-medium text-ink">{title}</h3>
      {!result ? <p className="mt-1 text-ink-3">本轮没有刊期检查结果</p> : (
        <>
          <p className="mt-1 text-ink-3">最新到期刊期 {result.due}</p>
          {statuses.some(({ keys }) => keys.length) || result.refused.length > 0 ? (
            <ul className="mt-2 flex flex-wrap gap-2">
              {statuses.flatMap(({ label, keys, tone }) => keys.map(key => <li key={`${label}-${key}`}><Badge tone={tone}>{label} {key}</Badge></li>))}
              {result.refused.map(({ key, reason }) => (
                <li key={key} className="break-words"><Badge tone="warn">未出刊 {key}</Badge><span className="ml-2 text-ink-3">{reason}</span></li>
              ))}
            </ul>
          ) : <p className="mt-1 text-ink-3">本轮无新出刊</p>}
        </>
      )}
    </div>
  );
}

export function LocalPublicationPanel({ cycle }: { cycle: LocalPublicationCycle | null }) {
  const collections = cycle?.collections ?? [];
  const sources = cycle?.unresolvedSources ?? [];
  const collectionInterrupted = cycle?.errors.some(error => error.phase === "startup" || (error.phase === "collect" && !error.sourceId));
  return (
    <section aria-label="本机正式版定时更新" className="mb-5">
      <Card title="本机正式版定时更新" right={<Link className="whitespace-nowrap text-accent" to="/admin/editions">查看刊期</Link>}>
        {!cycle ? <Empty>还没有本机定时运行记录</Empty> : (
          <div className="space-y-4 text-[13px]">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Badge tone={cycle.errors.length ? "bad" : "ok"}>{cycle.errors.length ? "本轮有失败" : "本轮已完成"}</Badge>
              <span className="text-ink-3">最近完成 <time dateTime={cycle.finishedAt}>{bj(cycle.finishedAt, true)}</time>（北京时间）</span>
              <span className="text-ink-3">用时 {duration(cycle.startedAt, cycle.finishedAt)}</span>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="min-w-0">
                <h3 className="font-medium text-ink">本轮信源</h3>
                {collections.length ? (
                  <ul className="mt-1.5 divide-y divide-line">
                    {collections.map(row => (
                      <li key={row.sourceId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                        <Link className="min-w-0 break-words text-accent" to={`/admin/sources/${encodeURIComponent(row.sourceId)}`}>{row.sourceId}</Link>
                        <Badge tone={COLLECTION_STATUS[row.status].tone}>{COLLECTION_STATUS[row.status].label}</Badge>
                        {row.status === "ok" && <span className="text-ink-3">读到 {num(row.found)} 条 · 新增 {num(row.created)} 条</span>}
                      </li>
                    ))}
                  </ul>
                ) : <p className="mt-1 text-ink-3">{collectionInterrupted ? "本轮没有完成信源采集" : "本轮没有到期信源"}</p>}
              </div>
              <div className="min-w-0">
                <h3 className="font-medium text-ink">稿件处理</h3>
                <p className="mt-1 text-ink-3">{cycle.remaining === null ? "待处理数量未确认" : `本轮结束时待处理 ${num(cycle.remaining)} 条`}</p>
                {(cycle.remaining !== null || cycle.model !== "idle") && (
                  <p className="text-ink-3">
                    {cycle.remaining !== null && `本轮计划处理 ${num(cycle.planned)} 条 · `}
                    {MODEL_STATUS[cycle.model] ?? "模型状态待核对"}
                  </p>
                )}
              </div>
            </div>
            <div>
              <h3 className="font-medium text-ink">待恢复信源</h3>
              {sources.length ? (
                <ul className="mt-1 space-y-2">
                  {sources.map(source => (
                    <li key={source.sourceId} className="flex flex-wrap items-center gap-x-3 gap-y-1 break-all text-ink-3">
                      <Link className="text-accent" to={`/admin/sources/${encodeURIComponent(source.sourceId)}`}>{source.sourceId}</Link>
                      <Badge tone="warn">连续失败 {num(source.failCount)} 次</Badge>
                      <span>上次尝试 {bj(source.lastAttemptAt)}</span>
                      <span>上次成功 {bj(source.lastOkAt)}</span>
                      <span>下次检查 {bj(source.nextFetchAt)}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-1 text-ink-3">{cycle.unresolvedSources === null ? "本轮未能核对待恢复信源" : "没有待恢复信源"}</p>}
            </div>
            {cycle.errors.some(error => !error.sourceId) && (
              <p className="break-words text-hot">未完成的步骤 {cycle.errors.filter(error => !error.sourceId).map(error => PHASE[error.phase] ?? "待核对").join("、")}</p>
            )}
            <div className="grid gap-3 sm:grid-cols-3">
              <EditionResult title="日报" result={cycle.daily} />
              <EditionResult title="周报" result={cycle.weekly} />
              <EditionResult title="月报" result={cycle.monthly} />
            </div>
          </div>
        )}
      </Card>
    </section>
  );
}
