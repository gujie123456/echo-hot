import { checkedOnBeijingDay, retailHeadlinesCoverage } from "./retail-desks.ts";
import { merchantBrief, reviewedRuleQuote } from "./merchant-briefs.ts";
import { readerSnapshot } from "./reports.ts";
// Read-only projections for the local copy of the standard reader. The supplied
// excerpts, scores and source dates all come from the same checked snapshot.
import { isCategoryKey, isChannelKey } from "@aihot/contracts/taxonomy";
import type { ItemAvailability, PoolResponse, SiteItemDetail, TimelineFilters, TimelineResponse } from "@aihot/contracts/site";
import { beijingDate } from "@aihot/contracts/time";
import { isPublishedNews, isRecentPublishedNews } from "./publication.ts";
import { articleCategory, articleSummary, articleTags, localArticleId, sourceDate } from "./article.ts";
import { localHotStrip, storyForArticle } from "./hot.ts";
import { articleTopics } from "./topics.ts";
import { decodeCursor, encodeCursor, InvalidCursorError, queryBinding } from "@aihot/backend/lib/cursor";
import { POOL_MAX_PAGES, POOL_PAGE_SIZE } from "@aihot/backend/publication/pool";
import { latestFirst, scoreFirst, subscriptionArticles } from "./snapshot.ts";
import { keywordSearch } from "@aihot/contracts/keyword-search";
import type { LocalArticle } from "./types.ts";

export type NativeQuery = Record<string, string | undefined>;
function filters(query: NativeQuery): TimelineFilters {
  const channel = query.channel ?? "all", category = query.category ?? null;
  if (!isChannelKey(channel) || (category !== null && !isCategoryKey(category))) throw new RangeError("Invalid feed filter");
  return { channel, category, tag: query.tag?.trim().slice(0, 60) || null };
}

function matches(row: LocalArticle, filter: TimelineFilters) {
  return filter.channel !== "x" && (filter.channel !== "firstParty" || row.tier === "T1")
    && (!filter.category || articleCategory(row) === filter.category) && (!filter.tag || articleTags(row).includes(filter.tag));
}

export async function nativeTimeline(dir: string, query: NativeQuery, now = new Date()): Promise<TimelineResponse> {
  const snapshot = await readerSnapshot(dir, now);
  const filter = filters(query);
  const selected = snapshot.articles.filter(row => isRecentPublishedNews(row, now) && matches(row, filter)).sort(latestFirst);
  // Group the timeline by the date readers see. Yesterday's rule verified today
  // belongs below today's events even when it was the last item we checked.
  const rows = selected.map(row => articleSummary(row, snapshot.checkedAt!))
    .sort((a, b) => (b.readerDay ?? "").localeCompare(a.readerDay ?? ""));
  const limit = Math.max(1, Math.min(40, Math.trunc(Number(query.limit)) || 20));
  const bind = queryBinding({ filter, ids: rows.map(item => item.id) });
  let start = 0;
  if (query.cursor) {
    const cursor = decodeCursor("local-tl", query.cursor);
    if (cursor.b !== bind || typeof cursor.id !== "string") throw new InvalidCursorError("The local selection changed");
    start = rows.findIndex(row => row.id === cursor.id) + 1;
    if (!start) throw new InvalidCursorError("Unknown local selection");
  }
  const page = rows.slice(start, start + limit);
  const dayCounts: Record<string, number> = {};
  for (const row of rows) if (row.readerDay) dayCounts[row.readerDay] = (dayCounts[row.readerDay] ?? 0) + 1;
  const unfiltered = filter.channel === "all" && !filter.category && !filter.tag && !query.cursor;
  const feeds = snapshot.channels.filter(channel => !channel.refreshMode);
  const coverage = unfiltered && snapshot.checkedAt ? {
    checkedAt: snapshot.checkedAt, subscriptions: feeds.length, checked: feeds.filter(c => c.status === "ok").length,
    checkedToday: feeds.filter(c => checkedOnBeijingDay(c.lastSuccessAt, now)).length, retail: retailHeadlinesCoverage(snapshot, now),
    unique: snapshot.totals.articles, scored: snapshot.totals.scored, pending: snapshot.scoreState !== "complete",
  } : undefined;
  return { coverage, filters: filter, cards: page.map(item => ({ key: item.id, item, anchorAt: item.timelineAt, group: null })), hot: unfiltered ? localHotStrip(snapshot, now.getTime()) : null, dayCounts,
    nextCursor: start + page.length < rows.length ? encodeCursor("local-tl", { b: bind, id: page[page.length - 1]!.id }) : null };
}

export async function nativePool(dir: string, query: NativeQuery, now = new Date()): Promise<PoolResponse> {
  const snapshot = await readerSnapshot(dir, now);
  const filter = filters(query);
  const q = query.q?.trim().slice(0, 200) || null;
  const search = keywordSearch(q ?? "");
  const tab = query.tab === "relevance" ? "relevance" : "time";
  const rows = subscriptionArticles(snapshot, { q: q ?? undefined, channel: query.column, source: query.source, status: query.status })
    .filter(row => isRecentPublishedNews(row, now) && matches(row, filter));
  const rank = (row: LocalArticle) => {
    const title = row.title.normalize("NFKC").toLowerCase();
    return title === search.query.normalize("NFKC").toLowerCase() ? search.terms.length + 1
      : search.terms.filter(term => title.includes(term)).length;
  };
  rows.sort(query.sort === "score" ? scoreFirst
    : (a, b) => (q && tab === "relevance" ? rank(b) - rank(a) : 0) || latestFirst(a, b));
  const page = Math.max(1, Math.min(POOL_MAX_PAGES, Math.trunc(Number(query.page)) || 1));
  const today = beijingDate(now);
  return { filters: { ...filter, q, tab }, page, total: rows.length, pageCount: Math.max(1, Math.ceil(rows.length / POOL_PAGE_SIZE)),
    todayCount: rows.filter(row => sourceDate(row).readerDay === today).length, freshness: snapshot.checkedAt ?? now.toISOString(),
    items: rows.slice((page - 1) * POOL_PAGE_SIZE, page * POOL_PAGE_SIZE).map(row => articleSummary(row, snapshot.checkedAt!)) };
}

export async function nativeDetail(dir: string, id: string, now = new Date()): Promise<SiteItemDetail | null> {
  const snapshot = await readerSnapshot(dir, now);
  const row = snapshot.articles.find(row => localArticleId(row.url) === id);
  if (!row || !isPublishedNews(row, now)) return null;
  const officialEvidence = row.officialEvent && { quote: reviewedRuleQuote(row.url, row.excerpt) ?? row.evidence,
    effectiveDate: { day: row.officialEvent.effectiveDay, ...(row.officialEvent.effectiveExpected ? {expected: true as const} : {}), phase: row.officialEvent.phase, checkedAt: row.officialEvent.checkedAt },
    reports: snapshot.articles.filter(r => r.feedActive && !r.correction?.held
      && row.officialEvent!.relatedUrls.includes(r.url)
      && ((r.status === "historical" && r.source !== row.source) || (r.status === "duplicate" && r.duplicateOf === row.url)))
      .map(r => ({ sourceName: r.source, url: r.url, publishedAt: r.publishedAt })) };
  return { ...articleSummary(row, snapshot.checkedAt!), officialEvidence, x: null, originalTitle: merchantBrief(row.url, row.excerpt) ? row.title : null, links: { original: row.url }, correction: row.correction,
    discoveredAt: snapshot.checkedAt!, story: storyForArticle(snapshot, row, now.getTime()), readingMode: "summary-only", author: null, body: null, outline: [],
    relatedStories: [], topics: articleTopics(row, now), indexable: false, markdownAvailable: false, group: null, hasTranslation: false, bodyLanguage: "original" };
}

export async function nativeAvailability(dir: string, ids: string[], now = new Date()): Promise<Record<string, ItemAvailability>> {
  const snapshot = await readerSnapshot(dir, now);
  const articles = new Map(snapshot.articles.filter(row => isPublishedNews(row, now)).map(row => [localArticleId(row.url), row]));
  return Object.fromEntries(ids.map(id => {
    const row = articles.get(id);
    const brief = row && merchantBrief(row.url, row.excerpt);
    return [id, row ? { status: "summary-only", sourceName: row.source,
      currentArticle: { title: brief?.title ?? row.title, summary: brief?.summary || row.officialEvent?.summary || row.excerpt || null, publishedAt: row.publishedAt } } : { status: "unavailable" }];
  }));
}
