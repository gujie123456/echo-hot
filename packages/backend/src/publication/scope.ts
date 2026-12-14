// Public scope at read time. Every query that decides whether a report is public now,
// listed, selected, or evidence of its fact uses these predicates over `publications p` (and, for
// evidence, `fact_articles fa`); no other module spells visibility, the release time or the composite
// rule in SQL, and grouping takes the composite rule from here too. What a publication holds is
// derived once, at publish time, by publish.ts and rules.ts.
import { SELECTION } from "@aihot/industry/selection";
import { sql } from "../db.ts";
import { sourceAccessCondition, sourceAccessEnabled, sourceBodyRetentionCondition } from "../modules.ts";
import { independentSelectedSources } from './rules.ts';

/** These reports share their fact's display slot; independent sources keep their own selected card. */
export function foldableSelectionCondition() {
  return sql`(NOT p.selected OR p.source_id <> ALL(${independentSelectedSources()}::text[]))`;
}

/**
 * Only confirmed news enters p.selected (publish.ts). The release timestamp also supports
 * historical imports and ensures every outlet uses the same actual publication time.
 */
export function releasedCondition(now: Date) {
  return sql`(NOT p.selected OR p.visible_after <= ${now})`;
}

/** Only explicitly versioned, valid impact projections are public; legacy null is not invented verification. */
export function impactCondition(alias = "p") {
  const impact = sql.unsafe(`${alias}.impact`);
  return sql`(${impact} IS NULL OR (jsonb_typeof(${impact}) = 'object' AND ${impact}->>'schemaVersion' = '1'
    AND jsonb_typeof(${impact}->'facts') = 'array' AND jsonb_typeof(${impact}->'failedReasons') = 'array'
    AND NOT (coalesce(${impact}->'failedReasons', '[]'::jsonb) ? 'invalid_impact')
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${impact}->'facts') = 'array' THEN ${impact}->'facts' ELSE '[]'::jsonb END) fact
      WHERE jsonb_typeof(fact) IS DISTINCT FROM 'object' OR jsonb_typeof(fact->'highRisk') IS DISTINCT FROM 'boolean'
         OR coalesce(fact->>'status', '') NOT IN ('verified', 'unverified')
         OR (fact->>'highRisk' = 'true' AND fact->>'status' IS DISTINCT FROM 'verified'))))`;
}

export function publicRightsCondition(now = new Date()) {
  return sql`${sourceAccessCondition(sql`p.source_id`, "publish_summary", now)} AND ${impactCondition()}`;
}

export function fulltextCondition(capability: "site_fulltext" | "syndicate_fulltext", now = new Date()) {
  return sql`${sourceAccessCondition(sql`p.source_id`, capability, now)} AND ${sourceBodyRetentionCondition(sql`p.source_id`, sql`(SELECT discovered_at FROM articles body_article WHERE body_article.id = p.article_id)`, now)}`;
}

/** Quoted text is licensed by the original source, not the account embedding it. Unknown means no quote. */
export function quotedFulltextCondition(capability: "site_fulltext" | "syndicate_fulltext", now = new Date()) {
  if (!sourceAccessEnabled()) return sql`TRUE`;
  return sql`EXISTS (SELECT 1 FROM articles q WHERE (q.url = a.x_post->'quoted'->>'url' OR q.x_post->>'tweetId' = substring(a.x_post->'quoted'->>'url' from '/status/([0-9]+)'))
    AND ${sourceAccessCondition(sql`q.source_id`, capability, now)} AND ${sourceAccessCondition(sql`q.source_id`, "publish_summary", now)}
    AND ${sourceBodyRetentionCondition(sql`q.source_id`, sql`q.discovered_at`, now)})`;
}

export function publicXPost(capability: "site_fulltext" | "syndicate_fulltext", now = new Date()) {
  const post = sourceAccessEnabled() ? sql`(a.x_post - 'quoted') || CASE WHEN ${quotedFulltextCondition(capability, now)} AND a.x_post->'quoted' IS NOT NULL
    THEN jsonb_build_object('quoted', (a.x_post->'quoted') - 'media') ELSE '{}'::jsonb END` : sql`a.x_post`;
  return sql`CASE WHEN ${sourceAccessCondition(sql`p.source_id`, "use_images", now)} THEN (${post}) ELSE (${post}) - 'media' - 'avatarUrl' END`;
}

/** A historical issue can narrow its release cutoff; current publishing rights always apply. */
export function listedCondition(now: Date, releasedBy = now) {
  return sql`p.visibility = 'public' AND p.eligible AND ${releasedCondition(releasedBy < now ? releasedBy : now)} AND ${publicRightsCondition(now)}`;
}

/**
 * Browsing 全部动态 on every exit (web list, v1 / MCP / Agent, the all RSS): listed and scoring at least
 * the industry's browse floor; searches reach every listed item. An unscored item (the model declined to score it) stays, as it does in the pool.
 */
export function browsedCondition(now: Date) {
  return sql`${listedCondition(now)} AND (p.score IS NULL OR p.score >= ${SELECTION.browseFloor})`;
}

/** Story reports include older editorial material outside the pool, but never withdrawn or not yet released content. */
export function storyReportCondition(now: Date) {
  return sql`p.visibility = 'public' AND s.participation_mode = 'editorial' AND ${releasedCondition(now)} AND ${publicRightsCondition(now)}`;
}

/** Selected set as the website shows it (home timeline, reading groups, topics): every selected report. */
export function selectedCondition(now: Date) {
  return sql`p.visibility = 'public' AND p.selected AND p.visible_after <= ${now} AND ${publicRightsCondition(now)}`;
}

/**
 * The selected set as machines receive it (v1, RSS, the sync ledger): the representative of ordinary
 * reports of each fact, plus any independently displayed selected articles (publish.ts settleSeats).
 */
export function seatedCondition(now: Date) {
  return sql`p.visibility = 'public' AND p.selected AND p.seat AND p.visible_after <= ${now} AND ${publicRightsCondition(now)}`;
}

/** The report was published from a composite (multi-topic) analysis: it only mentions facts. */
export function compositeCondition() {
  return sql`EXISTS (SELECT 1 FROM analyses evidence_an WHERE evidence_an.id = p.analysis_id AND evidence_an.output->>'scope' = 'composite')`;
}

/**
 * The same rule over the latest analysis of report `article`, for grouping (recall, story roots,
 * consolidation) and for publish.ts when it picks a publication's fact. They decide from the newest
 * analysis, which `p.analysis_id` only points to once the publication is rebuilt from it, and recall
 * also meets reports without a publication. Missing scope is unknown, never composite.
 */
export function latestCompositeCondition(article: ReturnType<typeof sql>) {
  return sql`(SELECT scope_analysis.output->>'scope' = 'composite' FROM analyses scope_analysis
    WHERE scope_analysis.article_id = ${article}
    ORDER BY scope_analysis.input_revision DESC, scope_analysis.id DESC LIMIT 1) IS TRUE`;
}

/**
 * Evidence for a later identity decision: not a composite and not explicitly withdrawn.
 * A summary-only report or one awaiting publication keeps its existing eligibility.
 * Historical memberships and judgements are retained independently of this predicate.
 */
export function groupingEvidenceCondition(article: ReturnType<typeof sql>) {
  return sql`EXISTS (SELECT 1 FROM articles evidence_article WHERE evidence_article.id = ${article}
    AND ${sourceAccessCondition(sql`evidence_article.source_id`, "send_model")}
    AND ${sourceAccessCondition(sql`evidence_article.source_id`, "publish_summary")})
    AND NOT ${latestCompositeCondition(article)} AND NOT EXISTS (
    SELECT 1 FROM publications grouping_publication
    WHERE grouping_publication.article_id = ${article} AND grouping_publication.visibility = 'withdrawn')`;
}

/** `fa` links report `p` to a fact as evidence: a primary or report membership, never a composite. */
export function evidenceCondition() {
  return sql`fa.role <> 'mention' AND NOT ${compositeCondition()}`;
}

/**
 * Report `p` is still evidence of its own fact (`publications.fact_id`, written at publish time): a
 * membership removed or turned into a mention since then no longer counts.
 */
export function ownFactEvidenceCondition() {
  return sql`EXISTS (SELECT 1 FROM fact_articles fa WHERE fa.fact_id = p.fact_id AND fa.article_id = p.article_id AND ${evidenceCondition()})`;
}
