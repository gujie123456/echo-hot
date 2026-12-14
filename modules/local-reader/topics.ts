import { merchantBrief } from "./merchant-briefs.ts";
import { readerSnapshot } from "./reports.ts";
// The local archive has source titles rather than the published edition's editorial tags.
// Use the title and explicitly scoped columns. An incidental mention in a summary is insufficient.
import { canonicalPlatformName, ENTITIES, matchesNamedPlatform } from "@aihot/industry/taxonomy";
import type { TopicLink, TopicPage, TopicSummary, TopicsResponse } from "@aihot/contracts/site";
import { TOPICS, TOPIC_GROUPS, TOPIC_PAGE_SIZE, findTopic, type Topic } from "@aihot/backend/publication/topics";
import { agendaFromArticles } from "./agenda.ts";
import { articleSummary, articleTags, titlePatterns } from "./article.ts";
import { newsAnchor } from "./official-event.ts";
import { isPublishedNews, isRecentPublishedNews } from "./publication.ts";
import { latestFirst } from "./snapshot.ts";
import type { LocalArticle } from "./types.ts";

export function articleTopics(row: LocalArticle, now = new Date()): TopicLink[] {
  if (!isPublishedNews(row, now)) return [];
  const platforms = articleTags(row);
  return TOPICS.filter(t => {
    if (t.entityId) {
      const tag = ENTITIES[t.entityId]?.displayTag;
      return tag != null && platforms.includes(tag);
    }
    if (t.slug === row.columnCategory) return true;
    if (t.slug === "cross-border" && row.market === "cross_border") return true;
    return titlePatterns[t.slug]?.test(row.title);
  }).map(({ name, slug }) => ({ name, slug }));
}

async function localTopicIndex(dir: string, now: Date) {
  const { articles, checkedAt } = await readerSnapshot(dir, now);
  const bySlug = new Map<string, LocalArticle[]>();
  // Sort once, then preserve the same order in card previews, counts, and archives.
  for (const row of articles.sort(latestFirst)) {
    if (!isRecentPublishedNews(row, now)) continue;
    for (const { slug } of articleTopics(row, now)) {
      if (!bySlug.has(slug)) bySlug.set(slug, []);
      bySlug.get(slug)!.push(row);
    }
  }
  return { bySlug, checkedAt, articles };
}

function topicSummary(t: Topic, rows: LocalArticle[], now: Date): TopicSummary {
  const start = now.getTime() - 30 * 86400_000;
  const latest = rows[0];
  return {
    slug: t.slug, name: t.name, group: t.group, definition: t.definition,
    brand: t.group === "company" ? { src: null, raster: false, monogram: Array.from(t.name)[0]!.toUpperCase() } : null,
    indexable: false, total: rows.length,
    recent: rows.filter(it => Date.parse(newsAnchor(it) ?? "") > start).length,
    latest: latest?.publishedAt && !latest.publicationDay && !latest.publicationMonth ? { title: merchantBrief(latest.url, latest.excerpt)?.title ?? latest.title, at: latest.publishedAt } : null,
  };
}

export async function nativeTopics(dir: string, now: Date, practicePlatforms: readonly string[] = []): Promise<TopicsResponse> {
  const { bySlug, articles } = await localTopicIndex(dir, now);
  const { active, upcoming } = agendaFromArticles(articles, now);
  const scheduledPlatforms = new Set([...active, ...upcoming].map(date => canonicalPlatformName(date.platform)));
  const topics = TOPICS.filter(t => bySlug.has(t.slug)
    || (t.group === "company" && (scheduledPlatforms.has(canonicalPlatformName(t.name))
      || practicePlatforms.some(platform => matchesNamedPlatform(platform, t.name))))
    || (t.slug === "ai-commerce" && practicePlatforms.length > 0))
    .map(t => topicSummary(t, bySlug.get(t.slug) ?? [], now));
  return { groups: TOPIC_GROUPS.filter(group => topics.some(t => t.group === group.key)), topics };
}

export async function nativeTopic(dir: string, slug: string, page: number, now = new Date()): Promise<TopicPage | null> {
  const t = findTopic(slug);
  if (!t || !Number.isSafeInteger(page) || page < 1) return null;
  const { bySlug, checkedAt } = await localTopicIndex(dir, now);
  const rows = bySlug.get(slug) ?? [];
  const pageCount = Math.max(1, Math.ceil(rows.length / TOPIC_PAGE_SIZE));
  if (page > pageCount) return null;
  const groupName = TOPIC_GROUPS.find(g => g.key === t.group)!.name;
  return {
    topic: { ...topicSummary(t, rows, now), groupName, poolTotal: rows.length }, modules: {}, page, pageCount, pageSize: TOPIC_PAGE_SIZE,
    items: rows.slice((page - 1) * TOPIC_PAGE_SIZE, page * TOPIC_PAGE_SIZE).map(it => articleSummary(it, checkedAt!)),
  };
}
