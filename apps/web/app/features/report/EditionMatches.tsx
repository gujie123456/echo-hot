import { Link } from "react-router";
import type { EditionSearch } from "../../../../../modules/local-reader/reports";

export function EditionMatches({ result, preview = false }: { result: EditionSearch; preview?: boolean }) {
  const items = preview ? result.items.slice(0, 4) : result.items;
  return <section aria-label="日报中的报道" className="my-5 border-t border-line pt-4">
    <h2 className="text-lg font-semibold text-ink">已出刊日报 <span className="text-sm font-normal text-ink-3">{result.total} 条匹配</span></h2>
    {items.length === 0 && <p className="my-3 text-sm text-ink-2">已收录的日报里暂无匹配报道。</p>}
    <ul className="divide-y divide-line">{items.map(item => <li key={item.url} className="py-3">
      <p className="mb-1 text-xs text-ink-3">{item.edition} 日报 · {item.source}</p>
      <Link className="font-semibold text-ink hover:text-accent hover:underline" to={`/daily/${item.edition}#${item.anchor}`}>{item.title}</Link>
      {item.summary && <p className="my-1 line-clamp-2 text-sm leading-relaxed text-ink-2">{item.summary}</p>}
      <a href={item.url} target="_blank" rel="noopener noreferrer" className="text-xs text-accent hover:underline" aria-label={item.source+"原文："+item.title}>查看原文 ↗</a>
    </li>)}</ul>
    {preview && result.total > items.length && <Link className="text-sm text-accent hover:underline"
      to={"/daily/archive?" + new URLSearchParams({q: result.query})}>查看全部匹配日报 →</Link>}
  </section>;
}
