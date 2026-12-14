// Deterministic grounding for the existing structure call; no model or database access here.
import { z } from "zod";
import type { ImpactAnalysis, ImpactClaim, ImpactDate, ImpactEvidence } from "@aihot/contracts/impact";
import { collapseWhitespace } from "../lib/text.ts";
import { MAX_BODY_CHARS } from "./writing.ts";

const EvidenceSchema = z.object({
  location: z.enum(["body", "excerpt", "post", "quoted"]), quote: z.string().trim().min(1).max(1200), sourceUrl: z.string().max(2048),
});
const ClaimSchema = z.object({
  text: z.string().trim().min(1).max(1000), confidence: z.enum(["high", "medium", "low"]).default("low"),
  // Missing risk classification is not a declaration of safety.
  highRisk: z.boolean().default(true), evidence: z.array(EvidenceSchema).max(6).default([]),
});
const DateSchema = z.object({
  kind: z.enum(["occurrence", "effective", "deadline"]), value: z.string().nullable().default(null),
  text: z.string().trim().min(1).max(600), evidence: z.array(EvidenceSchema).max(6).default([]),
});
const strings = z.array(z.string().trim().min(1).max(300)).max(30).default([]);
const RawImpactSchema = z.object({
  schemaVersion: z.literal(1).default(1), dates: z.array(DateSchema).max(12).default([]), dimensions: strings,
  platforms: strings, objects: strings, facts: z.array(ClaimSchema).max(12).default([]),
  inferences: z.array(ClaimSchema).max(12).default([]), recommendations: z.array(ClaimSchema).max(12).default([]), risks: strings,
});

export interface ImpactMaterial {
  url: string;
  bodyText: string | null;
  excerpt: string | null;
  xPost: Record<string, any> | null;
}
const unique = (values: string[]) => [...new Set(values)];
function emptyImpact(failedReasons: string[]): ImpactAnalysis {
  return { schemaVersion: 1, dates: [], dimensions: [], platforms: [], objects: [], facts: [], inferences: [], recommendations: [], risks: [], status: "unverified", failedReasons };
}
function httpUrl(value: string): boolean {
  try { return ["http:", "https:"].includes(new URL(value).protocol); } catch { return false; }
}
function groundEvidence(input: ImpactEvidence[], a: ImpactMaterial) {
  const failedReasons: string[] = [];
  const evidence = input.filter((e) => {
    const original = e.location === "body" ? a.bodyText : e.location === "excerpt" ? a.excerpt
      : e.location === "post" ? a.xPost?.text : a.xPost?.quoted?.text;
    const sourceUrl = e.location === "quoted" ? a.xPost?.quoted?.url ?? a.url : a.url;
    // The structure material sends body OR excerpt, never both. Titles and translations are not evidence.
    const visible = e.location === "body" ? !a.xPost && a.bodyText !== null
      : e.location === "excerpt" ? !a.xPost && a.bodyText === null : !!a.xPost;
    const quote = collapseWhitespace(e.quote);
    if (!httpUrl(e.sourceUrl) || e.sourceUrl !== sourceUrl) { failedReasons.push("evidence_source_mismatch"); return false; }
    if (!visible || typeof original !== "string" || !quote || !collapseWhitespace(original.slice(0, MAX_BODY_CHARS)).includes(quote)) {
      failedReasons.push("evidence_quote_not_in_original_material"); return false;
    }
    return true;
  });
  if (!evidence.length) failedReasons.push("missing_evidence");
  return { evidence, failedReasons: unique(failedReasons) };
}
/** A calendar date must name its year in the quote; no year, timezone or publication-date inference. */
function explicitDate(value: string, evidence: ImpactEvidence[]): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return false;
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const numeric = new RegExp(`(?<!\\d)${year}[-/.年]0?${month}[-/.月]0?${day}(?:日)?(?!\\d)`);
  const name = new Intl.DateTimeFormat("en", { month: "long", timeZone: "UTC" }).format(date);
  const english = new RegExp(`\\b(?:(?:${name}|${name.slice(0, 3)})\\.?\\s+${day}(?:st|nd|rd|th)?[,]?\\s+${year}|${day}\\s+(?:${name}|${name.slice(0, 3)})\\.?[,]?\\s+${year})(?!\\d)`, "i");
  return evidence.some((e) => numeric.test(e.quote) || english.test(e.quote));
}

/** Undefined means a legacy analysis, not an invented empty verified analysis. Model statuses are ignored. */
export function normalizeImpact(raw: unknown, a: ImpactMaterial): ImpactAnalysis | null {
  if (raw === undefined || raw === null) return null;
  const parsed = RawImpactSchema.safeParse(raw);
  if (!parsed.success) return emptyImpact(["invalid_impact"]);
  const data = parsed.data;
  const claim = (c: z.infer<typeof ClaimSchema>, informational: boolean): ImpactClaim => {
    const { evidence, failedReasons } = groundEvidence(c.evidence, a);
    if (c.confidence !== "high") failedReasons.push("confidence_not_high");
    // A matched quote does not independently verify policy, legal or other high-risk conclusions.
    if (c.highRisk) failedReasons.push("high_risk_requires_review");
    return { ...c, evidence, informational, status: failedReasons.length ? "unverified" : "verified", failedReasons: unique(failedReasons) };
  };
  const dates: ImpactDate[] = data.dates.map((d) => {
    const grounded = groundEvidence(d.evidence, a);
    let value = d.value;
    if (value === null) grounded.failedReasons.push("date_not_explicit");
    else if (!explicitDate(value, grounded.evidence)) { value = null; grounded.failedReasons.push("date_not_supported_by_quote"); }
    return { ...d, value, ...grounded, status: grounded.failedReasons.length ? "unverified" : "verified" };
  });
  const facts = data.facts.map((c) => claim(c, false));
  const inferences = data.inferences.map((c) => claim(c, true));
  const recommendations = data.recommendations.map((c) => claim(c, true));
  const failedReasons = unique([...dates.flatMap((d) => d.failedReasons), ...[...facts, ...inferences, ...recommendations].flatMap((c) => c.failedReasons)]);
  if (data.dimensions.length > 3) failedReasons.push("too_many_dimensions");
  if (facts.some((c) => c.highRisk && c.status !== "verified")) failedReasons.push("needs_review");
  return { ...data, dimensions: unique(data.dimensions).slice(0, 3), platforms: unique(data.platforms), objects: unique(data.objects),
    dates, facts, inferences, recommendations, status: failedReasons.length ? "unverified" : "verified", failedReasons: unique(failedReasons) };
}

/** A human review can replace structured model output only with material-verified evidence. */
export function verifiedImpactReview(raw: unknown, material: ImpactMaterial): ImpactAnalysis | null {
  const impact = normalizeImpact(raw, material);
  return impact?.status === "verified" && impact.facts.length ? impact : null;
}

/** Unknown optional dates do not suppress an item; explicit unreviewed high-risk facts do. */
export function isImpactPublishable(impact: unknown): boolean {
  if (impact === null || impact === undefined) return true;
  if (typeof impact !== "object" || !impact || !("schemaVersion" in impact) || impact.schemaVersion !== 1) return false;
  const value = impact as Partial<ImpactAnalysis>;
  return Array.isArray(value.facts) && Array.isArray(value.failedReasons) && !value.failedReasons.includes("invalid_impact")
    && value.facts.every((fact) => fact !== null && typeof fact === "object" && typeof fact.highRisk === "boolean" && (fact.status === "verified" || fact.status === "unverified"))
    && !value.facts.some((fact) => fact.highRisk && fact.status !== "verified");
}
