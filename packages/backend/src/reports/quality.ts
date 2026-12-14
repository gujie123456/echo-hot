// Report gates are independent of the industry pack: attribution, original evidence and date identity.
import { sql, type Db, type Tx } from "../db.ts";
import { impactCondition, listedCondition, ownFactEvidenceCondition } from "../publication/scope.ts";
import { isImpactPublishable, normalizeImpact } from "../editorial/impact.ts";
import { emit } from "../modules.ts";
import { logError } from "../lib/log-error.ts";
import { withXArticle } from "../content/posts.ts";

type ReportKind = "daily" | "weekly" | "monthly";
type Content = Record<string, any>;
export interface ReportQuality {
  schemaVersion: 1;
  status: "passed" | "failed";
  failedReasons: string[];
  citationIds: string[];
  /** Legacy material has no structured impact. Passing attribution never declares it verified. */
  uncheckedImpactIds: string[];
  impactCoverage: "complete" | "legacy-unavailable" | "incomplete";
}
interface CitationRow {
  id: string; title: string; summary: string | null; source_id: string; source_name: string; url: string; published_at: Date | null; timeline_at: Date;
  fact_id: string | null; available: boolean; impact: unknown; body_text: string | null; excerpt: string | null; x_post: Record<string, any> | null; x_article: { title?: string; text?: string } | null;
}
export function reportCitations(content: Content): Content[] {
  const main = [...(content.sections ?? []).flatMap((s: Content) => s.items ?? []), ...(content.themes ?? []).flatMap((s: Content) => s.storyRefs ?? []), ...(content.flashes ?? [])];
  return [...main, ...main.flatMap((e: Content) => e.related ?? [])];
}
function validUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try { return ["https:", "http:"].includes(new URL(value).protocol); } catch { return false; }
}
export class ReportQualityError extends Error {
  quality: ReportQuality;
  constructor(quality: ReportQuality) {
    super(`report quality failed: ${quality.failedReasons.join("; ")}`);
    this.name = "ReportQualityError";
    this.quality = quality;
  }
}

/** Called before model writing and again inside the save transaction. Never substitutes timeline for publication. */
export async function checkReportQuality(db: Db, content: Content, { frozen = false } = {}): Promise<ReportQuality> {
  const citations = reportCitations(content);
  const citationIds = [...new Set(citations.map((e) => String(e.itemId ?? "")).filter(Boolean))];
  const rows = citationIds.length ? await db<CitationRow[]>`
    SELECT p.article_id AS id, p.title, p.summary, p.source_id, s.name AS source_name, p.url, p.published_at, p.timeline_at, f.public_id AS fact_id,
      (${listedCondition(new Date())}) AS available, p.impact, a.body_text, a.excerpt, a.x_post, a.x_article
    FROM publications p JOIN articles a ON a.id = p.article_id JOIN sources s ON s.id = p.source_id
    LEFT JOIN facts f ON f.id = p.fact_id AND ${ownFactEvidenceCondition()}
    WHERE p.article_id = ANY(${citationIds}::text[])` : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const failedReasons: string[] = [];
  const uncheckedImpactIds: string[] = [];
  let incompleteImpact = false;
  for (const entry of citations) {
    const id = String(entry.itemId ?? "");
    const row = byId.get(id);
    const fail = (reason: string) => failedReasons.push(`${id || "missing-item"}: ${reason}`);
    if (!row || !row.available) { fail("citation_not_public"); continue; }
    if (!entry.title?.trim() || entry.title !== row.title) fail("title_not_current_source_fact");
    if (!frozen && typeof entry.summary === "string" && entry.summary !== (row.summary ?? "")) fail("summary_not_current_source_fact");
    if (!entry.sourceName?.trim() || entry.sourceName !== row.source_name || entry.sourceId !== row.source_id || !validUrl(entry.sourceUrl) || entry.sourceUrl !== row.url) fail("source_not_traceable");
    if (entry.factId && entry.factId !== row.fact_id) fail("fact_without_current_evidence");
    if (entry.publishedAt !== undefined) {
      const actual = row.published_at?.toISOString() ?? null;
      if (entry.publishedAt !== actual) fail("publication_date_mismatch");
    }
    if (entry.timelineAt !== undefined && entry.timelineAt !== row.timeline_at.toISOString()) fail("timeline_date_mismatch");
    const impact = normalizeImpact(row.impact, { url: row.url, bodyText: row.body_text, excerpt: row.excerpt, xPost: withXArticle(row.x_post, row.x_article) });
    if (!impact) { uncheckedImpactIds.push(id); continue; }
    if (!impact.facts.length) { fail("missing_impact_facts"); incompleteImpact = true; }
    if (!isImpactPublishable(row.impact) || !isImpactPublishable(impact)) fail("high_risk_or_invalid_impact_requires_review");
    const storedReasons = typeof row.impact === "object" && row.impact !== null && "failedReasons" in row.impact && Array.isArray(row.impact.failedReasons) ? row.impact.failedReasons : [];
    if (impact.facts.some((c) => c.status !== "verified" || c.confidence !== "high")) fail("unverified_fact");
    // Unknown dates remain null and informational. An explicit unsupported date may not enter an issue.
    if (impact.dates.some((d) => d.value !== null && d.status !== "verified") || [...storedReasons, ...impact.failedReasons].includes("date_not_supported_by_quote")) fail("date_without_original_evidence");
    if ([...storedReasons, ...impact.failedReasons].includes("too_many_dimensions")) fail("impact_dimensions_exceed_limit");
  }
  const main = [...(content.sections ?? []).flatMap((s: Content) => s.items ?? []), ...(content.themes ?? []).flatMap((s: Content) => s.storyRefs ?? [])];
  const mainIds = main.map((e: Content) => e.itemId);
  if (new Set(mainIds).size !== mainIds.length) failedReasons.push("duplicate_main_citation");
  if (content.leadItemId && !mainIds.includes(content.leadItemId)) failedReasons.push("lead_not_cited");
  const lead = main.find((e: Content) => e.itemId === content.leadItemId);
  if (lead && content.headline !== undefined && content.headline !== lead.title) failedReasons.push("headline_not_lead_fact");
  if ((content.highlights ?? []).some((id: unknown) => !mainIds.includes(id))) failedReasons.push("highlight_not_cited");
  if (content.storyOrder && JSON.stringify([...content.storyOrder].sort()) !== JSON.stringify([...mainIds].sort())) failedReasons.push("story_order_not_cited_set");
  return { schemaVersion: 1, status: failedReasons.length ? "failed" : "passed", failedReasons: [...new Set(failedReasons)], citationIds, uncheckedImpactIds: [...new Set(uncheckedImpactIds)], impactCoverage: incompleteImpact ? "incomplete" : uncheckedImpactIds.length ? "legacy-unavailable" : "complete" };
}

export async function storeReportQuality(tx: Tx, kind: string, key: string, quality: ReportQuality): Promise<void> {
  await tx`INSERT INTO report_checks (kind,key,status,failed_reasons,citation_ids,unchecked_impact_ids,checked_at)
    VALUES (${kind},${key},${quality.status},${tx.json(quality.failedReasons)},${quality.citationIds},${quality.uncheckedImpactIds},now())
    ON CONFLICT (kind,key) DO UPDATE SET status=EXCLUDED.status,failed_reasons=EXCLUDED.failed_reasons,
      citation_ids=EXCLUDED.citation_ids,unchecked_impact_ids=EXCLUDED.unchecked_impact_ids,checked_at=EXCLUDED.checked_at`;
}

/** An unsuccessful rerun blocks the old frozen edition without destroying it or its history. */
export async function recordReportFailure(kind: ReportKind, key: string, error: unknown): Promise<void> {
  const quality = error instanceof ReportQualityError ? error.quality : null;
  const reasons = quality?.failedReasons ?? [`generation_failed: ${logError(error).message}`];
  await sql.begin(async (tx) => {
    await tx`INSERT INTO report_checks (kind,key,status,failed_reasons,citation_ids,unchecked_impact_ids,checked_at)
      VALUES (${kind},${key},'failed',${tx.json(reasons)},${quality?.citationIds ?? []},${quality?.uncheckedImpactIds ?? []},now())
      ON CONFLICT (kind,key) DO UPDATE SET status='failed', failed_reasons=EXCLUDED.failed_reasons || (
        SELECT coalesce(jsonb_agg(value), '[]'::jsonb) FROM jsonb_array_elements(report_checks.failed_reasons)
        WHERE value #>> '{}' LIKE '%: factual_correction_requires_regeneration' AND NOT EXCLUDED.failed_reasons @> jsonb_build_array(value)
      ), checked_at=EXCLUDED.checked_at`;
    await emit("reportsChanged", { reason: `${kind} ${key} quality failed` }, tx);
  });
}

/** Every report outlet uses this, including archive/navigation/sitemap. Missing checks mean legacy, not passed. */
export function reportQualityCondition(alias = "reports") {
  const target = sql(alias);
  return sql`NOT EXISTS (SELECT 1 FROM report_checks qc WHERE qc.kind=${target}.kind AND qc.key=${target}.key
    AND (qc.status='failed' OR EXISTS (SELECT 1 FROM publications p WHERE p.article_id=ANY(qc.citation_ids)
      AND (NOT ${impactCondition()} OR (p.impact IS NOT NULL AND jsonb_array_length(CASE WHEN jsonb_typeof(p.impact->'facts')='array' THEN p.impact->'facts' ELSE '[]'::jsonb END)=0)
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.impact->'facts')='array' THEN p.impact->'facts' ELSE '[]'::jsonb END) claim
        WHERE claim->>'status' IS DISTINCT FROM 'verified')))))`;
}
