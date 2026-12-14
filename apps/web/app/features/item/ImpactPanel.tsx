import type { ImpactAnalysis, ImpactClaim, ImpactEvidence } from "@aihot/contracts/impact";

const CONFIDENCE = { high: "高", medium: "中", low: "低" };
const DATE_KIND = { occurrence: "发生", effective: "生效", deadline: "截止" };

function EvidenceList({ evidence }: { evidence: ImpactEvidence[] }) {
  if (!evidence.length) return <p className="mt-1 text-[12px] text-ink-4">未提供可匹配引句</p>;
  return <details className="mt-2 text-[12px] leading-relaxed text-ink-3">
    <summary className="cursor-pointer text-accent">查看原文依据（{evidence.length}）</summary>
    {evidence.map((e, i) => <blockquote key={i} className="mt-2 border-l-2 border-line-strong pl-3">
      {e.quote.trim() ? <p className="whitespace-pre-wrap break-words">{e.quote}</p> : <p>此处不公开原文引句，请通过原文链接核对。</p>}
      {/^https?:\/\//i.test(e.sourceUrl) && <a href={e.sourceUrl} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-accent hover:underline">打开对应原文 ↗</a>}
    </blockquote>)}
  </details>;
}

function Claims({ title, claims, advisory = false }: { title: string; claims: ImpactClaim[]; advisory?: boolean }) {
  return <section className="mt-4">
    <h3 className="text-[13px] font-semibold text-ink">{title}</h3>
    {advisory && <p className="mt-1 text-[12px] text-ink-4">仅供参考，非行动指令，不构成法律、税务或经营收益保证。</p>}
    {!claims.length ? <p className="mt-1 text-[12px] text-ink-4">原始记录未提供</p> : <ul className="mt-2 space-y-3">
      {claims.map((claim, i) => <li key={i} className="rounded-control border border-line-soft px-3 py-2">
        <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink-2">{claim.text}</p>
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11.5px] text-ink-4">
          <span>{claim.status === "verified" ? "原文引句已匹配" : "待核实"}</span>
          <span>模型自述置信度：{CONFIDENCE[claim.confidence]}</span>
          {claim.highRisk && <span className="text-hot">高风险 · 需人工复核</span>}
          {(claim.informational || advisory) && <span>参考信息，不是已确认事实</span>}
        </p>
        {claim.failedReasons.length > 0 && <p className="mt-1 break-words text-[11.5px] text-ink-4">未核实原因：{claim.failedReasons.join("；")}</p>}
        <EvidenceList evidence={claim.evidence} />
      </li>)}
    </ul>}
  </section>;
}

/** Only stored, backend-verified fields are displayed; missing historical data stays missing. */
export function ImpactPanel({ impact }: { impact?: ImpactAnalysis | null }) {
  return <section aria-labelledby="impact-heading" className="mt-7 border-t border-line pt-5">
    <h2 id="impact-heading" className="text-[16px] font-semibold text-ink">影响分析</h2>
    {!impact ? <p className="mt-2 text-[13px] leading-relaxed text-ink-4">本条暂无影响分析，历史记录可能未提供。不会根据标题或评分补造影响、日期或建议。</p> : <>
      <p className="mt-2 text-[12px] leading-relaxed text-ink-4">{impact.status === "verified" ? "原文引句已匹配" : "待核实"} · 引句匹配仅说明原文存在，不代表结论、规则适用性或法律效力已获确认。</p>
      {impact.failedReasons.length > 0 && <p className="mt-1 break-words text-[12px] text-ink-4">{impact.failedReasons.join("；")}</p>}
      <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[12.5px] leading-relaxed">
        <dt className="text-ink-4">影响维度</dt><dd className="break-words text-ink-2">{impact.dimensions.join("、") || "未提供"}</dd>
        <dt className="text-ink-4">相关平台</dt><dd className="break-words text-ink-2">{impact.platforms.join("、") || "未提供"}</dd>
        <dt className="text-ink-4">适用对象</dt><dd className="break-words text-ink-2">{impact.objects.join("、") || "未提供"}</dd>
      </dl>
      <section className="mt-4"><h3 className="text-[13px] font-semibold text-ink">关键日期</h3>
        {!impact.dates.length ? <p className="mt-1 text-[12px] text-ink-4">原文未提供明确日期</p> : <ul className="mt-2 space-y-2">{impact.dates.map((date, i) => <li key={i} className="rounded-control bg-bg-sunk px-3 py-2 text-[12.5px] leading-relaxed text-ink-2">
          <p><strong>{DATE_KIND[date.kind]}：</strong>{date.value ?? "日期未明确"} · {date.text}</p>
          <p className="mt-1 text-[11.5px] text-ink-4">{date.status === "verified" ? "原文引句已匹配" : "待核实"}{date.failedReasons.length ? ` · ${date.failedReasons.join("；")}` : ""}</p>
          <EvidenceList evidence={date.evidence} />
        </li>)}</ul>}
      </section>
      <Claims title="事实" claims={impact.facts} />
      <Claims title="推断" claims={impact.inferences} advisory />
      <Claims title="建议" claims={impact.recommendations} advisory />
      {impact.risks.length > 0 && <section className="mt-4"><h3 className="text-[13px] font-semibold text-hot">风险与限制</h3><ul className="mt-1 list-inside list-disc space-y-1 break-words text-[12.5px] leading-relaxed text-ink-3">{impact.risks.map((risk, i) => <li key={i}>{risk}</li>)}</ul></section>}
    </>}
  </section>;
}
