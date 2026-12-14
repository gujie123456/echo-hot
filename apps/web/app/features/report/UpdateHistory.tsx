import { Link } from "react-router";
import { beijingTime } from "@aihot/contracts/time";
import type { ReaderUpdateHistory, UpdateObservation } from "../../../../../modules/local-reader/update-history";

function stateLabel(row: UpdateObservation) {
  if (row.interrupted === "collection") return "采集未完成";
  if (row.state === "source_interrupted") return "有栏目中断";
  return row.state === "complete" ? "已完成评分" : "评分未完成";
}

export function UpdateHistory({history, editions}: {history: ReaderUpdateHistory; editions: string[]}) {
  return <section id="updates" aria-label="每日更新记录" className="my-5 border-y border-line py-4">
    <h2 className="text-lg font-semibold text-ink">每日更新记录</h2>
    <p className="mt-1 text-sm leading-relaxed text-ink-3">按北京时间自然日记录最近一次实际处理结果，不代表全天持续覆盖。出刊与更新状态分别显示；无刊不等于没有新闻。</p>
    {history.unavailable && <p role="status" className="mt-2 text-sm text-ink-2">更新记录暂时无法读取，不能据此判断这些天是否查过。</p>}
    {history.days.length > 0 && <details className="mt-3">
      <summary className="cursor-pointer text-sm text-accent">查看最近 14 天</summary>
      <ul className="mt-2 divide-y divide-line">{history.days.map(day => <li key={day.day} className="py-3 text-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <time className="font-semibold text-ink">{day.day}</time>
          {editions.includes(day.day) ? <Link to={`/daily/${day.day}`} className="text-accent hover:underline">已出刊 →</Link> : <span className="text-ink-3">暂无已出刊日报</span>}
        </div>
        {!day.latest ? <p className="mt-1 text-ink-3">无可核对记录</p> : <>
          <p className="mt-1 text-ink-2">最近一次 {beijingTime(day.latest.observedAt)} · {stateLabel(day.latest)}</p>
          {day.latest.interrupted !== "collection" && <p className="mt-1 text-xs leading-relaxed text-ink-3">
            本轮实际检查 {day.latest.readChannels}/{day.latest.channels} 个栏目，沿用 {day.latest.channels - day.latest.readChannels} 个；{day.latest.failedChannels} 个栏目读取异常。
            {!day.latest.scoringComplete && "本批评分尚未完整完成。"}
          </p>}
          {day.lastComplete && <p className="mt-1 text-xs text-ink-3">当天最近一次成功完整评分：{beijingTime(day.lastComplete.observedAt)}</p>}
          {day.lastIssue && day.lastIssue.observedAt !== day.latest.observedAt && <p className="mt-1 text-xs text-ink-3">当天也曾异常：{beijingTime(day.lastIssue.observedAt)} · {stateLabel(day.lastIssue)}</p>}
        </>}
      </li>)}</ul>
    </details>}
  </section>;
}
