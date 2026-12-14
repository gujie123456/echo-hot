import { Link } from "react-router";
import type { CommerceAIApplication } from "../../../../../modules/commerce-desk/types";

export function RecentPracticeList({ items }: { items: CommerceAIApplication[] }) {
  if (!items.length) return null;
  return <section id="recent-ai-applications" className="my-4 scroll-mt-20 border-y border-line py-4" aria-label="近两日 AI 应用">
    <header className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-lg font-semibold text-ink">近两日 AI 应用</h2>
      <Link to="/commerce-ai#cases" className="text-xs text-accent hover:underline">查看全部应用 →</Link>
    </header>
    <ul className="divide-y divide-line">
      {items.map(item => <li key={item.slug} className="py-3">
        <p className="text-xs text-ink-3">{item.platform} · {item.market} · {item.evidenceKind} · 原文 <time dateTime={item.publishedOn}>{item.publishedOn}</time></p>
        <h3 className="my-1 font-medium text-ink"><Link to={`/commerce-ai?app=${encodeURIComponent(item.slug)}#application`} className="hover:text-accent hover:underline">{item.title}</Link></h3>
        <p className="text-sm leading-relaxed text-ink-2">{item.merchantAction}</p>
        <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-xs text-accent hover:underline">{item.sourceName} <span aria-hidden="true">↗</span></a>
      </li>)}
    </ul>
  </section>;
}
