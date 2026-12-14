import { ITEM_COPY } from "@aihot/site";

/**
 * The AI score as a small pill, tinted by tier instead of drawn as a bar: strong picks (85+) in a wash of
 * warm red, solid ones (70+) in the accent, the rest as quiet text. The score itself is unchanged.
 */
const TIERS = [
  { min: 85, className: "bg-hot/10 text-hot ring-hot/25" },
  { min: 70, className: "bg-accent-soft text-accent ring-accent/20" },
  { min: 0, className: "text-ink-4 ring-line-soft" },
];

/** The score readers see: none when the site keeps scores from them. */
export function shownScore(score: number | null): number | null {
  return ITEM_COPY.showScore ? score : null;
}

interface ScoreRounds {
  firstScore?: number | null;
  secondScore?: number | null;
  threshold?: number | null;
}

function roundSummary(rounds?: ScoreRounds): string | null {
  if (rounds?.firstScore == null || rounds.secondScore == null) return null;
  const threshold = rounds.threshold == null ? "" : `，精选门槛 ${rounds.threshold} 分`;
  return `第一轮 ${rounds.firstScore} 分，第二轮 ${rounds.secondScore} 分${threshold}。`;
}

/** "AI 评分 · 88" on desktop cards; `compact` keeps only the number (phones). */
export function ScoreLabel({ score, compact = false, rounds }: { score: number | null; compact?: boolean; rounds?: ScoreRounds }) {
  const shown = shownScore(score);
  if (shown === null) return null;
  const value = Math.floor(shown);
  const summary = roundSummary(rounds);
  const tier = TIERS.find((t) => value >= t.min)!;
  return (
    <span
      title={summary ?? `关注度 ${value}/100：同一模型串行两次评分的平均值向下取整。当前公开记录没有逐次分数或维度分项，无法展开；不是事实真伪或法律有效性的判定。`}
      aria-label={`关注度 ${value} 分，${summary ?? "评分说明见提示"}`}
      className={`inline-flex h-[20px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 ring-1 ring-inset ${tier.className}`}
    >
      {!compact && (
        <>
          <span className="text-[11px] font-medium leading-none opacity-80">关注度</span>
          <span className="h-2.5 w-px bg-current opacity-25" aria-hidden="true" />
        </>
      )}
      <span className="mono text-[12.5px] font-bold leading-none tabular-nums">{value}</span>
    </span>
  );
}

export function ScoreExplanation({ rounds }: { rounds?: ScoreRounds }) {
  const summary = roundSummary(rounds);
  if (summary) return <details className="mt-4 text-[12.5px] leading-relaxed text-ink-3"><summary className="cursor-pointer text-accent">评分如何得出？</summary><p className="mt-2">{summary} 展示分取两轮平均值后向下取整。</p></details>;
  return <details className="mt-4 text-[12.5px] leading-relaxed text-ink-3"><summary className="cursor-pointer text-accent">评分如何得出？</summary><p className="mt-2">关注度不是准确性或合规性认证。当前评分流程由同一模型串行评估两次，展示分为平均值向下取整，精选判断使用分数和与两倍门槛比较。当前公开记录未提供逐次原始分数、维度分项、模型标识或阈值版本，因此不生成分项图表；历史记录的评分过程也无法仅凭总分还原。推荐理由只展示已有文字。</p></details>;
}
