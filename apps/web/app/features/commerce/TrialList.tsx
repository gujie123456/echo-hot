import { Link } from "react-router";
import { beijingDate } from "@aihot/contracts/time";
import type { trialPreviews } from "../../../../../modules/commerce-desk/editions";
export { trialPreviews } from "../../../../../modules/commerce-desk/editions";

export function TrialList({items, issue}: {items: ReturnType<typeof trialPreviews>; issue?: string}) {
  if (!items.length) return null;
  return <section className="my-4 border-y border-line py-4" aria-label="电商 AI 实测">
    <header className="mb-3 flex items-baseline justify-between gap-3">
      <h2 className="text-lg font-semibold text-ink">电商 AI 实测{issue && <small className="ml-2 font-normal text-ink-3">{issue}</small>}</h2>
      <div className="flex shrink-0 gap-3 text-xs text-accent"><Link className="hover:underline" to="/commerce-ai?tested=1#cases">全部实测 →</Link><a className="hover:underline" href="/feed/commerce-trials.xml" aria-label="订阅电商 AI 实测 RSS">RSS</a></div>
    </header>
    <ul className="space-y-3">{items.map(item => <li key={item.slug} id={"trial-" + item.slug}>
      <time className="text-xs text-ink-3" dateTime={item.reportedAt}>本站实测 · {beijingDate(item.reportedAt)}</time>
      <h3 className="my-1 font-medium text-ink"><Link to={"/commerce-ai?app=" + item.slug + "#field-test"} className="hover:text-accent hover:underline">{item.question}</Link></h3>
      <p className="text-sm leading-relaxed text-ink-2">{item.result}</p>
    </li>)}</ul>
  </section>;
}
