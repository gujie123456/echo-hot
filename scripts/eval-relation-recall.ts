// Replays the text-only step before the relationship judge, using a frozen candidate pool per query.
// Usage: node scripts/eval-relation-recall.ts <frozen-cases.jsonl>
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { lexicalSimilarity, reportText } from "@aihot/backend/events/relate";
import { nonEmpty, nullableString, parseCasesJsonl } from "./eval-tools.ts";

const MAX_CANDIDATES = 10;
const BASELINE_MIN_SIMILARITY = 0.25;
const ANCHOR_MIN_SIMILARITY = 0.10;

const report = z.object({ title: nonEmpty, summary: nullableString });
const poolRow = report.extend({ id: nonEmpty, relation: z.enum(["same", "different", "unjudged"]) });
const replay = z.object({ caseId: nonEmpty, split: nonEmpty, query: report, pool: z.array(poolRow).min(1) })
  .refine(({ pool }) => new Set(pool.map(row => row.id)).size === pool.length, "Duplicate candidate ID");

function namedTerms(text: string) {
  const terms = text.normalize("NFKC").match(/\b(?:[A-Z]{2,}[ \t]+[A-Z][a-z]{3,}|[A-Z][a-z]{3,})\b/g) ?? [];
  return new Set(terms.map(term => term.toLowerCase().replace(/[ \t]+/g, " ")));
}

function compare(input: z.infer<typeof replay>) {
  const query = reportText(input.query.title, input.query.summary);
  const queryTerms = namedTerms(query);
  const pool = input.pool.map(({ id, relation, title, summary }) => {
    const text = reportText(title, summary);
    return { id, relation, score: lexicalSimilarity(query, text), terms: namedTerms(text) };
  }).sort((a, b) => b.score - a.score);
  const baseline = pool.filter(row => row.score >= BASELINE_MIN_SIMILARITY).slice(0, MAX_CANDIDATES);
  const frequency = new Map<string, number>();
  for (const row of pool) for (const term of row.terms) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  const extra = baseline.length < MAX_CANDIDATES && pool.find(row =>
    row.score >= ANCHOR_MIN_SIMILARITY && row.score < BASELINE_MIN_SIMILARITY &&
    [...row.terms].some(term => queryTerms.has(term) && frequency.get(term) === 1));
  const shortlist = extra ? [...baseline, extra] : baseline;
  return {
    caseId: input.caseId, split: input.split, poolSize: pool.length,
    expected: pool.filter(row => row.relation === "same").map(({ id, score }) => ({ id, score })),
    baseline: baseline.map(({ id, relation, score }) => ({ id, relation, score })),
    shortlist: shortlist.map(({ id, relation, score }) => ({ id, relation, score })),
  };
}

const file = process.argv[2];
if (!file || process.argv.length !== 3) throw new Error("Usage: node scripts/eval-relation-recall.ts <frozen-cases.jsonl>");
const material = readFileSync(file, "utf8");
const results = parseCasesJsonl(material, replay).map(compare);
if (!results.length) throw new Error("No frozen cases");
const splits = Object.fromEntries([...Map.groupBy(results, row => row.split)].map(([split, rows]) => {
  const metrics = (key: "baseline" | "shortlist") => ({
    eventsRecalled: rows.filter(row => row[key].some(candidate => candidate.relation === "same")).length,
    unrelatedCandidates: rows.flatMap(row => row[key]).filter(candidate => candidate.relation === "different").length,
    unjudgedCandidates: rows.flatMap(row => row[key]).filter(candidate => candidate.relation === "unjudged").length,
    candidateCount: rows.reduce((sum, row) => sum + row[key].length, 0),
  });
  return [split, { cases: rows.length, eventsWithPriorReport: rows.filter(row => row.expected.length).length,
    baseline: metrics("baseline"), shortlist: metrics("shortlist") }];
}));
console.log(JSON.stringify({ inputSha256: createHash("sha256").update(material).digest("hex"), splits, results }, null, 2));
