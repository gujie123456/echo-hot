import { merchantBrief } from "./merchant-briefs.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { CATEGORY_KEYS } from "@aihot/contracts/taxonomy";
import { keywordSearch } from "@aihot/contracts/keyword-search";
import { beijingDate, isValidDate } from "@aihot/contracts/time";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import type { LocalArticle, LocalReaderView, LocalStatus } from "./types.ts";
import { checkedDay, jdAmendment, type JdAmendment } from "./review-date.ts";
import { newsAnchor, officialEventSchema } from "./official-event.ts";
import { checkedToolScope, toolReviewQuote } from "./tool-review.ts";
import { correctedExcerpt, correctionFor } from "./corrections.ts";
import { ruleReview } from "./rule-review.ts";

const optionalText = z.string().nullish();
const grade = z.number().int().min(0).max(100).nullable();
const item = z.object({
  dates: z.array(checkedDay).optional(),
  officialEvent: officialEventSchema.optional(),
  title: z.string().min(1), url: z.string(), excerpt: optionalText,
  publishedAt: optionalText, publicationDay: optionalText, publicationMonth: optionalText, updatedAt: optionalText,
});
const subscriptions = z.object({
  checkedAt: z.iso.datetime({ offset: true }),
  channels: z.array(z.object({
    name: z.string().min(1), source: z.string().min(1), sourcePage: optionalText, tier: optionalText,
    status: z.enum(["ok", "error"]), refreshMode: z.enum(["reviewed", "verified"]).optional(), category: z.enum(CATEGORY_KEYS).optional(),
    market: z.literal("cross_border").optional(),
    jdAmendments: z.object({checkedAt: z.iso.datetime({offset: true}), items: z.array(jdAmendment).max(10)}).optional(),
    lastAttemptAt: optionalText, lastSuccessAt: optionalText, browserObservedAt: z.iso.datetime({ offset: true }).optional(), items: z.array(item),
  })),
});
const status = z.enum(["selected", "below_threshold", "irrelevant", "insufficient", "historical", "duplicate", "no_new_value", "failed", "unscored", "needs_review"] satisfies LocalStatus[]);
const decision = z.object({
  officialEvent: officialEventSchema.optional(), duplicateOf: z.string().optional(),
  url: z.string(), title: z.string(), source: z.string(), excerpt: optionalText, tier: optionalText, feedActive: z.boolean().optional(),
  publishedAt: optionalText, publicationDay: optionalText, publicationMonth: optionalText, reviewNote: z.boolean().optional(), confirmedOccurrence: z.boolean().optional(),
  firstScore: grade, secondScore: grade, score: grade, threshold: grade, status, reason: z.string(), evidence: optionalText, reviewReason: optionalText,
});
const report = z.object({
  checkedAt: z.string(), modelId: z.string(), scoredAt: optionalText, stage: z.string(), results: z.array(decision),
});

export type LocalQuery = { q?: string; channel?: string; source?: string; status?: string; page?: string; sort?: string };
export type Snapshot = Omit<LocalReaderView, "rows" | "page" | "pageSize" | "filteredCount" | "toolReviewCount" | "ruleReview"> & {
  articles: LocalArticle[];
  jdAmendments: (JdAmendment & {checkedAt: string})[];
};
type Item = z.infer<typeof item>;
type Channel = z.infer<typeof subscriptions>["channels"][number];
type Decision = z.infer<typeof decision>;

function safeUrl(value: string | null | undefined): string | null {
  if (!value || !/^https?:\/\//i.test(value) || /[\s\\]/.test(value) || !URL.canParse(value)) return null;
  const url = new URL(value);
  return !url.username && !url.password ? value : null;
}

// Keep missing files distinct from unreadable files without exposing a local path.
export async function readJson(dir: string, name: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(join(dir, name), "utf8"));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null;
  }
}

function validDecision(row: Decision): boolean {
  if (row.score !== null && (row.firstScore === null || row.secondScore === null || row.score !== Math.floor((row.firstScore + row.secondScore) / 2))) return false;
  if (row.status === "selected" || row.status === "below_threshold") {
    if (row.score === null || row.threshold === null) return false;
    return (row.score >= row.threshold) === (row.status === "selected");
  }
  return true;
}

type Appearance = { item: Item; channel: Channel; excerpt: string };
type Original = { primary: Appearance; channels: Set<string> };

function scoreExcerpt(item: Item): string {
  const text = item.excerpt?.trim() ?? "";
  return text.replace(/\s+/g, " ") === item.title.trim().replace(/\s+/g, " ") ? "" : text;
}

function officialMaterial({ item, channel }: Appearance) {
  return channel.refreshMode === "verified" && channel.tier === "T1" ? item.officialEvent : undefined;
}

// Match the scorer's choice for identical URLs before matching any decision.
function preferred(next: Appearance, current: Appearance): boolean {
  if (next.channel.status !== current.channel.status) return next.channel.status === "ok";
  const nextNote = next.channel.refreshMode === "reviewed", currentNote = current.channel.refreshMode === "reviewed";
  if (nextNote !== currentNote) return !nextNote;
  if (Boolean(officialMaterial(next)) !== Boolean(officialMaterial(current))) return Boolean(officialMaterial(next));
  return [...next.excerpt].length > [...current.excerpt].length;
}

function sameMaterial(appearance: Appearance, result: Decision): boolean {
  const { item, channel, excerpt } = appearance;
  return JSON.stringify(officialMaterial(appearance)) === JSON.stringify(result.officialEvent)
    && channel.source === result.source && item.title === result.title && excerpt === (result.excerpt ?? "")
    && Boolean(result.reviewNote) === (channel.refreshMode === "reviewed")
    && (!channel.tier || channel.tier === result.tier)
    && (result.feedActive === undefined || result.feedActive === (channel.status === "ok"))
    && (item.publishedAt ?? null) === (result.publishedAt ?? null)
    && (item.publicationDay ?? null) === (result.publicationDay ?? null)
    && (item.publicationMonth ?? null) === (result.publicationMonth ?? null);
}

function asArticle({ primary: { channel, item }, channels }: Original, result?: Decision): LocalArticle {
  const correction = correctionFor(item.url);
  const sourceExcerpt = result?.excerpt ?? item.excerpt ?? "";
  const excerpt = correctedExcerpt(item.url, sourceExcerpt);
  // A saved selection made from a now-redacted passage needs a fresh score on the remaining text.
  if (excerpt !== sourceExcerpt) result = undefined;
  return {
    title: item.title, url: item.url, source: channel.source, excerpt,
    officialEvent: officialMaterial({ channel, item, excerpt }), duplicateOf: result?.duplicateOf,
    publishedAt: item.publishedAt ?? null, updatedAt: item.updatedAt ?? null,
    publicationDay: item.publicationDay ?? null, publicationMonth: item.publicationMonth ?? null,
    confirmedOccurrence: result?.confirmedOccurrence, feedActive: channel.status === "ok" && channel.refreshMode !== "reviewed",
    ...(channel.refreshMode === "reviewed" && channel.status === "ok" && item.dates && { reviewDates: item.dates }),
    channels: [...channels], columnCategory: channel.category, market: channel.market,
    ...(channel.refreshMode === "reviewed" && channel.lastSuccessAt ? { reviewedAt: channel.lastSuccessAt } : {}),
    tier: result?.tier ?? channel.tier ?? null, threshold: result?.threshold ?? null,
    firstScore: result?.firstScore ?? null, secondScore: result?.secondScore ?? null, score: result?.score ?? null,
    status: result?.status ?? "unscored", reason: result?.status === "failed" ? "本机评分未完成，可重新核对。" : result?.reason ?? "尚无本批评分结果",
    evidence: result?.evidence ?? "",
    ...(result?.reviewReason && {modelReviewReason: result.reviewReason}),
    ...(result?.status === "selected" && result.confirmedOccurrence !== true && {
      status: "needs_review", reason: "旧评分尚未确认报道中的事件已经发生。",
    }),
    ...(correction && { correction }),
    ...(correction?.held && { status: "needs_review", reason: "编辑已更正并撤回推荐。", evidence: "", score: null, firstScore: null, secondScore: null }),
  };
}

function timeKey(row: LocalArticle): number {
  return Date.parse((row.officialEvent && newsAnchor(row)) ?? row.updatedAt ?? row.publishedAt ?? row.publicationDay ?? row.publicationMonth ?? "") || 0;
}

function latestPublicationDay(items: Item[], now: Date): string | null {
  const today = beijingDate(now);
  let latest: string | null = null;
  for (const item of items) {
    // Source calendar days keep their precision; checks, updates and effective dates are not publication dates.
    const { publishedAt, publicationTime } = readPublicationDate(item.publicationDay ?? item.publishedAt);
    if (!publishedAt || !publicationTime) continue;
    const dateOnly = isValidDate(publicationTime);
    if (dateOnly ? publicationTime > today : publishedAt.getTime() > now.getTime()) continue;
    const day = dateOnly ? publicationTime : beijingDate(publishedAt);
    if (!latest || day > latest) latest = day;
  }
  return latest;
}

// During a new collection, the last completed score file can be newer than the daily
// archive (e.g. if the refresh stopped just before retention). Its decisions take precedence.
// A historical result only confirms age; the caller still needs unchanged archived proof.
export async function priorPublicationDecisions(dir: string, checkedAt: string) {
  const parsed = report.safeParse(await readJson(dir, "scores.json"));
  if (!parsed.success || parsed.data.stage !== "complete" || !parsed.data.scoredAt ||
      !(Date.parse(parsed.data.checkedAt) < Date.parse(checkedAt)) ||
      !(Date.parse(parsed.data.scoredAt) <= Date.parse(checkedAt))) return new Map<string, Decision>();
  const rows = parsed.data.results;
  if (new Set(rows.map(row => row.url)).size !== rows.length) return new Map<string, Decision>();
  return new Map(rows.filter(row => validDecision(row) && ((row.status === "selected" && row.confirmedOccurrence)
    || (row.status === "historical" && row.feedActive === true && !row.reviewNote && !row.duplicateOf)))
    .map(row => [row.url, row]));
}

export async function readLocalSnapshot(dir: string, now = new Date()): Promise<Snapshot> {
  const [raw, scores] = await Promise.all([readJson(dir, "subscriptions.json"), readJson(dir, "scores.json")]);
  const view: Snapshot = {
    checkedAt: null, scoredAt: null, modelId: null, scoreState: "unavailable", notice: null,
    channels: [], articles: [], jdAmendments: [], statusCounts: {},
    totals: { sources: 0, channels: 0, articles: 0, scored: 0, selected: 0 },
  };
  const snapshot = subscriptions.safeParse(raw);
  if (!snapshot.success) {
    view.notice = raw === undefined ? "本机尚未生成订阅资料。" : "本机订阅资料无法读取，等下次刷新后再查看。";
    return view;
  }
  view.checkedAt = snapshot.data.checkedAt;
  const originals = new Map<string, Original>();
  for (const channel of snapshot.data.channels) {
    const items = channel.items.filter(item => safeUrl(item.url));
    if (channel.source === "京东" && channel.sourcePage === "https://learn-jdm.jd.com/knowledge/rule"
      && !channel.refreshMode && channel.status === "ok" && channel.jdAmendments) {
      const {checkedAt, items: amendments} = channel.jdAmendments;
      view.jdAmendments = amendments.map(row => ({...row, checkedAt}));
    }
    view.channels.push({
      name: channel.name, source: channel.source, sourcePage: safeUrl(channel.sourcePage), tier: channel.tier ?? null,
      status: channel.status, lastAttemptAt: channel.lastAttemptAt ?? null, lastSuccessAt: channel.lastSuccessAt ?? null, count: items.length,
      latestPublicationDay: latestPublicationDay(items, now),
      refreshMode: channel.refreshMode,
      browserObservedAt: channel.browserObservedAt,
    });
    for (const item of items) {
      const entry = { channel, item, excerpt: scoreExcerpt(item) };
      const original = originals.get(item.url);
      if (!original) originals.set(item.url, { primary: entry, channels: new Set([channel.name]) });
      else {
        original.channels.add(channel.name);
        if (preferred(entry, original.primary)) original.primary = entry;
      }
    }
  }

  const parsed = report.safeParse(scores);
  let results = new Map<string, Decision>();
  if (scores === undefined || (parsed.success && (parsed.data.checkedAt !== view.checkedAt || parsed.data.stage !== "complete"))) {
    view.scoreState = "pending";
    view.notice = "本批订阅尚无完成的评分结果。";
  } else if (parsed.success) {
    const rows = parsed.data.results.filter(row => safeUrl(row.url));
    const byUrl = new Map(rows.map(row => [row.url, row]));
    // Both files are independently replaced during refresh. Pair only complete,
    // matching batches, including their original URLs and source materials.
    const matches = rows.length === byUrl.size && byUrl.size === originals.size && rows.every(row => {
      const original = originals.get(row.url);
      return original && validDecision(row) && sameMaterial(original.primary, row);
    });
    if (matches) {
      results = byUrl;
      view.scoreState = "complete";
      view.scoredAt = parsed.data.scoredAt ?? null;
      view.modelId = parsed.data.modelId;
    }
  }
  if (view.scoreState === "unavailable") view.notice = "评分文件无法与本批订阅核对，暂时只展示原文。";

  const articles = Array.from(originals, ([url, original]) => asArticle(original, results.get(url)));
  view.totals = {
    sources: new Set(view.channels.map(c => c.source)).size, channels: view.channels.length, articles: articles.length,
    scored: articles.filter(a => a.score !== null).length, selected: articles.filter(a => a.status === "selected").length,
  };
  for (const row of articles) view.statusCounts[row.status] = (view.statusCounts[row.status] ?? 0) + 1;
  view.articles = articles;
  return view;
}

export const latestFirst = (a: LocalArticle, b: LocalArticle) => timeKey(b) - timeKey(a) || a.url.localeCompare(b.url);
export const scoreFirst = (a: LocalArticle, b: LocalArticle) => Number(b.status === "selected") - Number(a.status === "selected")
  || (b.score ?? -1) - (a.score ?? -1) || latestFirst(a, b);

export function subscriptionArticles(snapshot: Snapshot, query: LocalQuery) {
  const search = keywordSearch(typeof query.q === "string" ? query.q : "");
  const sourceChannels = new Set(snapshot.channels.filter(ch => ch.source === query.source).map(ch => ch.name));
  return snapshot.articles.filter(row => (!query.channel || row.channels.includes(query.channel))
    && (!query.source || (query.channel ? sourceChannels.has(query.channel) : row.channels.some(name => sourceChannels.has(name))))
    && (!query.status || (query.status === "scored" ? row.score !== null : row.status === query.status))
    && (!search.query || matchesText(row)));

  function matchesText(row: LocalArticle) {
    if (/^https?:\/\//i.test(search.query)) return row.url.toLowerCase().includes(search.query.toLowerCase());
    const brief = merchantBrief(row.url, row.excerpt);
    return search.matches([row.title, row.officialEvent?.summary, row.excerpt, row.source, row.url,
      ...row.channels, brief?.title, brief?.summary].join(" "));
  }
}

function pageArticles(snapshot: Snapshot, query: LocalQuery, order: typeof latestFirst) {
  const filtered = subscriptionArticles(snapshot, query).sort(order);
  const pageSize = 25;
  const requested = Number(query.page);
  const page = Math.max(1, Math.min(Number.isSafeInteger(requested) ? requested : 1, Math.ceil(filtered.length / pageSize)));
  return { page, pageSize, filteredCount: filtered.length, rows: filtered.slice((page - 1) * pageSize, page * pageSize) };
}

export async function localReaderView(dir: string, query: LocalQuery, now = new Date()): Promise<LocalReaderView> {
  const snapshot = await readLocalSnapshot(dir, now);
  const { articles, jdAmendments: _jdAmendments, ...info } = snapshot;
  const review = new Map<string, string>();
  for (const article of articles) {
    const quote = toolReviewQuote(article, snapshot.checkedAt);
    if (quote) review.set(article.url, quote);
  }
  const onlyReview = query.status === "tool-review";
  const page = onlyReview
    ? pageArticles({...snapshot, articles: articles.filter(row => review.has(row.url))}, {...query, status: undefined}, scoreFirst)
    : pageArticles(snapshot, query, scoreFirst);
  return { ...info, ...page, toolReviewCount: review.size, ruleReview: ruleReview(articles, now),
    rows: page.rows.map(row => review.has(row.url) ? {...row, toolReviewQuote: review.get(row.url), checkedToolScope: checkedToolScope(row)} : row) };
}
