import { Link } from "react-router";
import { keywordSearch } from "@aihot/contracts/keyword-search";
import type { CommerceAIApplication } from "../../../../../modules/commerce-desk/types";

export function matchApplications(items: CommerceAIApplication[], query: string) {
  const search = keywordSearch(query);
  if (!search.query) return items;
  const matches = items.flatMap(item => {
    const trial = item.editorialTrial;
    const heading = [item.platform, item.title, item.workflow, trial?.question].join(" ").normalize("NFKC").toLowerCase();
    const text = [heading, item.market, item.sourceName, item.summary, item.merchantAction, item.evidenceKind,
      item.evaluation, item.limitation, trial?.sample, trial?.method, trial?.result, trial?.limitation].join(" ");
    if (!search.matches(text)) return [];
    return [{item, headingHits: search.terms.filter(term => heading.includes(term)).length}];
  });
  // The archive already orders ties by original publication date.
  return matches.sort((a,b) => b.headingHits - a.headingHits).map(match => match.item);
}

export function RelatedApplications({items, query, total, browsePath}: {
  items: CommerceAIApplication[]; query?: string | null; total?: number; browsePath?: string;
}) {
  if (!items.length) return null;
  const href = browsePath ?? (query ? "/commerce-ai?" + new URLSearchParams({q:query}) + "#cases" : null);
  return <section className="my-5 border-y border-line py-3" aria-label="相关电商 AI 实践">
    <h2 className="mb-2 text-base font-semibold text-ink">相关电商 AI 实践</h2>
    <ul className="space-y-2">{items.slice(0, 4).map(item => <li key={item.slug}>
      <Link className="text-sm font-medium text-accent hover:underline" to={"/commerce-ai?app="+encodeURIComponent(item.slug)}>{item.title}</Link>
      <span className="ml-2 text-xs text-ink-3">{item.platform} · {item.workflow} · 原文 {item.publishedOn}</span>
    </li>)}</ul>
    {href && total !== undefined && total > 4 && <Link className="mt-3 inline-block text-sm text-accent hover:underline"
      to={href}>查看全部 {total} 份匹配实践 →</Link>}
  </section>;
}
