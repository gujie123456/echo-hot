import { addDays, beijingDate, isValidDate } from "@aihot/contracts/time";
import { localArticleId } from "./article.ts";
import { isHistoricalSourceReport, isRecentPublishedNews } from "./publication.ts";
import { readerSnapshot } from "./reports.ts";
import { latestFirst, type Snapshot } from "./snapshot.ts";
import { keywordSearch } from "@aihot/contracts/keyword-search";
import type { LocalArticle, LocalStatus } from "./types.ts";

const deskPublishers: Record<string, readonly string[]> = {
  "淘宝天猫": ["淘宝", "天猫", "淘宝天猫"], "抖音": ["抖音电商", "抖音生活服务"], "京东": ["京东", "京东集团"],
  "视频号": ["视频号", "微信小店"], "美团": ["美团"], "快手": ["快手电商"], "拼多多": ["拼多多"], "小红书": ["小红书"],
};

const flashDesk = "亿邦动力 · 电商快讯";
const otherDesks = ["亿邦动力 · 未来零售总栏", "亿邦动力 · 每日精选"];
const platformMentions: Record<string, readonly string[]> = {
  "淘宝天猫": ["淘宝", "天猫"], "抖音": ["抖音", "巨量引擎"], "京东": ["京东"],
  "视频号": ["视频号", "微信小店"], "美团": ["美团"], "快手": ["快手"], "拼多多": ["拼多多"], "小红书": ["小红书"],
};
const prefix = "亿邦动力 · 未来零售 · ";
const titlePlatforms = (title: string) => Object.keys(platformMentions).filter(name => platformMentions[name]!.some(word => title.includes(word)));

// Count the publisher's original Beijing day, even if a later check or edit happened today.
function originalDay(row: LocalArticle, now: Date, today: string) {
  if (row.publicationDay) return isValidDate(row.publicationDay) && row.publicationDay <= today ? row.publicationDay : null;
  const instant = Date.parse(row.publishedAt ?? "");
  return instant <= now.getTime() ? beijingDate(instant) : null;
}

function originalPeriods(rows: {day: string | null}[], today: string) {
  const firstDay = addDays(today, -6);
  return {all: rows.length, today: rows.filter(r => r.day === today).length,
    week: rows.filter(r => r.day && r.day >= firstDay).length};
}

function retailIndex(snapshot: Snapshot, now: Date) {
  const today = beijingDate(now);
  const desks = snapshot.channels.filter(c => c.source === "亿邦动力" && c.name.startsWith(prefix));
  const names = new Set(desks.map(c => c.name));
  const flash = snapshot.channels.find(c => c.source === "亿邦动力" && c.name === flashDesk);
  const otherChannels = snapshot.channels.filter(c => c.source === "亿邦动力" && otherDesks.includes(c.name));
  const otherNames = new Set(otherChannels.map(c => c.name));
  const indexed = snapshot.articles.filter(a => a.channels.some(c => names.has(c) || c === flash?.name || otherNames.has(c))).map(article =>
    ({article, day: originalDay(article, now, today)}));
  const rows = indexed.filter(r => r.article.channels.some(c => names.has(c)));
  const flashes = indexed.filter(r => flash && r.article.channels.includes(flash.name));
  const others = indexed.filter(r => r.article.channels.some(c => otherNames.has(c)) && !r.article.channels.includes(flashDesk));
  const platforms = desks.map(c => {
    const entries = rows.filter(r => r.article.channels.includes(c.name));
    const days = entries.flatMap(r => r.day ? [r.day] : []);
    return {name: c.name.slice(prefix.length), periods: originalPeriods(entries, today),
      status: c.status, checkedAt: c.lastSuccessAt, latestDay: days.sort().at(-1) ?? null};
  });
  return {today, rows, platforms, names, flashes, flash, others, otherChannels};
}

export function checkedOnBeijingDay(checkedAt: string | null, now: Date, today = beijingDate(now)) {
  const instant = Date.parse(checkedAt ?? "");
  return instant <= now.getTime() && beijingDate(instant) === today;
}

export function retailHeadlinesCoverage(snapshot: Snapshot, now: Date) {
  const {rows, platforms, today, flashes, flash} = retailIndex(snapshot, now);
  if (!platforms.length) return undefined;
  const periods = originalPeriods(rows, today);
  const ok = platforms.every(p => p.status === "ok");
  return {unique: periods.all, today: periods.today, ...(ok ? {week: periods.week} : {}), ok, checkedToday: platforms.every(p => checkedOnBeijingDay(p.checkedAt, now, today)), platforms: platforms.map(p => p.name),
    platformWeek: Object.fromEntries(platforms.map(p => [p.name, p.periods.week])),
    flash: flash ? {count: flashes.length, today: flashes.filter(r => r.day === today).length, ok: flash.status === "ok", checkedToday: checkedOnBeijingDay(flash.lastSuccessAt, now, today)} : undefined};
}

export async function retailDesks(dir: string, platform: string, requestedPage: string, now = new Date(), range = "all", section = "retail", keywords = "") {
  const {query, matches: matchesText} = keywordSearch(keywords);
  const snapshot = await readerSnapshot(dir, now);
  const {rows, platforms, names, today, flashes, flash, others, otherChannels} = retailIndex(snapshot, now);
  if (platform && !platforms.some(p => p.name === platform)) return null;
  if (range !== "all" && range !== "today" && range !== "week") throw new RangeError("Invalid retail date range");
  if (section !== "retail" && section !== "flash" && section !== "related") throw new RangeError("Invalid retail section");
  const isFlash = section === "flash";
  const isRelated = section === "related";
  const platformNames = new Set(platforms.map(p => p.name));
  const articlePlatforms = (a: LocalArticle) => {
    if (section === "retail") return a.channels.filter(c => names.has(c)).map(c => c.slice(prefix.length));
    const mentioned = titlePlatforms(a.title);
    return isRelated ? mentioned.filter(name => platformNames.has(name) && !a.channels.includes(prefix + name)) : mentioned;
  };
  const listing = (isFlash ? flashes : isRelated ? others : rows).map(r => ({...r, platforms: articlePlatforms(r.article)}))
    .filter(r => !isRelated || r.platforms.length > 0);
  const hits = listing.filter(r => !query || matchesText([r.article.title, r.article.excerpt].join(" ")));
  const firstDay = addDays(today, -6);
  const inRange = (r: {day: string | null}) => range === "all" || (r.day && r.day >= (range === "today" ? today : firstDay));
  const inDesk = platform ? hits.filter(r => r.platforms.includes(platform)) : hits;
  const periods = originalPeriods(inDesk, today);
  const matching = inDesk.filter(inRange)
    .map(({article, platforms}) => ({platforms, article: snapshot.scoreState === "pending" && article.status === "unscored" && article.feedActive
      && !article.officialEvent && isHistoricalSourceReport(article.publishedAt, now)
      ? {...article, status: "historical" as const} : article})).sort((a,b) => latestFirst(a.article, b.article));
  const byStatus: Partial<Record<LocalStatus, number>> = {};
  for (const {article} of matching) byStatus[article.status] = (byStatus[article.status] ?? 0) + 1;
  const pages = Math.max(1, Math.ceil(matching.length / 25));
  const page = Math.min(pages, Math.max(1, Number.isSafeInteger(+requestedPage) ? +requestedPage : 1));
  const related = new Map<string, string>();
  const officialNews: {id: string; title: string; source: string; eventDay: string; effectiveDay: string | null; effectiveExpected?: true; phase: "effective" | "announced" | "published"}[] = [];
  for (const article of snapshot.articles) {
    if (article.tier !== "T1" || !isRecentPublishedNews(article, now)) continue;
    const event = article.officialEvent;
    const eventDay = event?.eventDay ?? originalDay(article, now, today);
    if (eventDay && platform && deskPublishers[platform]?.includes(article.source)
        && (!query || matchesText([article.title, article.excerpt].join(" ")))) {
      officialNews.push({id: localArticleId(article.url), title: article.title, source: article.source,
        eventDay, effectiveDay: event?.effectiveDay ?? null, effectiveExpected: event?.effectiveExpected, phase: event?.phase ?? "published"});
    }
    for (const url of event?.relatedUrls ?? []) related.set(url, localArticleId(article.url));
  }
  const items = matching.slice((page-1)*25, page*25).map(({article:a, platforms}) => ({
    title: a.title, excerpt: a.excerpt, url: a.url, publishedAt: a.publishedAt, publicationDay: a.publicationDay, score: a.score,
    selectionNote: a.score !== null ? (a.modelReviewReason || a.reason) : null,
    selectedItemId: isRecentPublishedNews(a, now) ? localArticleId(a.url) : null,
    relatedItemId: !a.correction?.held && a.feedActive ? related.get(a.url) ?? null : null,
    status: a.status, threshold: a.threshold, platforms,
  }));
  const extraChannels = (isFlash ? (flash ? [flash] : []) : otherChannels).map(c => ({status: c.status, checkedAt: c.lastSuccessAt}));
  const extraFailed = extraChannels.some(c => c.status === "error");
  const extraCheckedToday = extraChannels.length > 0 && extraChannels.every(c => checkedOnBeijingDay(c.checkedAt, now, today));
  const columns = platforms.map(({periods: _periods, ...p}) => {
    const entries = hits.filter(r => r.platforms.includes(p.name));
    const channel = section === "retail" ? p : {status: extraFailed ? "error" : "ok", checkedAt: extraChannels[0]?.checkedAt ?? null};
    return {...p, ...channel, checkedToday: section === "retail" ? p.status === "ok" && checkedOnBeijingDay(p.checkedAt, now, today) : extraCheckedToday && !extraFailed,
      latestDay: section === "retail" ? p.latestDay : entries.flatMap(r => r.day ? [r.day] : []).sort().at(-1) ?? null,
      count: entries.filter(inRange).length};
  });
  const displayedChannels = section === "retail" ? columns.filter(c => !platform || platform === c.name) : extraChannels;
  const checkedToday = displayedChannels.length > 0 && displayedChannels.every(c => checkedOnBeijingDay(c.checkedAt, now, today));
  const readFailed = displayedChannels.some(c => c.status === "error");
  return { platforms: columns, platform, section, range, query, periods, checkedToday, readFailed, total: listing.length,
    flashStatus: flash ? {status: flash.status, checkedAt: flash.lastSuccessAt} : null, hasRelated: otherChannels.length > 0,
    allCount: hits.filter(inRange).length, filtered: matching.length, pages, page, items, byStatus,
    officialNews: officialNews.sort((a,b) => b.eventDay.localeCompare(a.eventDay)), scoreState: snapshot.scoreState };
}

export type RetailDesks = NonNullable<Awaited<ReturnType<typeof retailDesks>>>;
