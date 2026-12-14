import { addDays, beijingDate, isValidDate } from "@aihot/contracts/time";
import { localArticleId } from "./article.ts";
import { isRecentPublishedNews } from "./publication.ts";
import { readerSnapshot } from "./reports.ts";
import { keywordSearch } from "@aihot/contracts/keyword-search";

// A newsroom or rule centre is the publisher; an article mentioning the company is not.
// Company newsrooms keep their own bylines, including group-wide and global news.
const publishers: Record<string, {platform: string; hosts: string[]; newsroom?: boolean}> = {
  "天猫": {platform: "淘宝天猫", hosts: ["zhaoshang.tmall.com","huodong.taobao.com","rulechannel.tmall.com","terms.alicdn.com"]},
  "阿里巴巴集团": {newsroom: true, platform: "淘宝天猫", hosts: ["home.alibabagroup.com"]},
  "抖音生活服务": {platform: "抖音", hosts: ["www.lifexue.com"]},
  "京东": {platform: "京东", hosts: ["learn-jdm.jd.com"]},
  "京东集团": {newsroom: true, platform: "京东", hosts: ["jdcorporateblog.com"]},
  "微信小店": {platform: "视频号", hosts: ["store.weixin.qq.com"]},
  "美团新闻中心": {newsroom: true, platform: "美团", hosts: ["www.meituan.com"]},
  "快手电商": {platform: "快手", hosts: ["edu.kwaixiaodian.com"]},
  "拼多多": {platform: "拼多多", hosts: ["mms.pinduoduo.com"]},
  "小红书": {platform: "小红书", hosts: ["school.xiaohongshu.com"]},
};

function sourcePlatform(source: string, link: string | null) {
  const publisher = publishers[source];
  const url = link && URL.parse(link);
  return url && url.protocol === "https:" && !url.username && !url.password && publisher?.hosts?.includes(url.hostname) ? publisher.platform : null;
}

export async function platformOriginals(dir: string, filters: {platform?: string; range?: string; q?: string; page?: string; kind?: string}, now = new Date()) {
  const platform = filters.platform ?? "", range = filters.range ?? "week", kind = filters.kind ?? "all";
  const platforms = [...new Set(Object.values(publishers).map(p => p.platform))];
  if (platform && !platforms.includes(platform)) return null;
  if (!["all","week","today"].includes(range)) throw new RangeError("Unknown official date range");
  if (!["all","rules","news"].includes(kind)) throw new RangeError("Unknown official source type");
  const {query, matches} = keywordSearch(filters.q ?? "");
  const snapshot = await readerSnapshot(dir, now);
  const channels = snapshot.channels.flatMap(c => {
    const desk = sourcePlatform(c.source, c.sourcePage);
    return desk ? [{platform: desk, name: c.name, url: c.sourcePage!, mode: c.refreshMode ?? "auto" as const,
      status: c.status, checkedAt: c.lastSuccessAt}] : [];
  });
  const healthy = new Map(channels.filter(c => c.status === "ok").map(c => [c.name, c.platform]));
  const today = beijingDate(now), start = addDays(today, -6);
  const verifiedRules = new Set(snapshot.articles.flatMap(a => a.officialEvent && a.feedActive
    && !a.correction?.held && a.officialEvent.eventDay <= today && Date.parse(a.officialEvent.checkedAt) <= +now
    ? [a.url, ...a.officialEvent.relatedUrls] : []));
  const jdAmendments = platform === "京东" && kind !== "news" ? snapshot.jdAmendments
    .filter(r => Date.parse(r.checkedAt) <= +now && !verifiedRules.has(r.url)
      && (!query || matches([r.title, "京东"].join(" "))))
    .sort((a, b) => b.effectiveDay.localeCompare(a.effectiveDay)) : [];
  const all = snapshot.articles.flatMap(a => {
    const desk = sourcePlatform(a.source, a.url);
    if (!desk || a.correction?.held || !a.channels.some(c => healthy.get(c) === desk)) return [];
    const instant = Date.parse(a.publishedAt ?? "");
    if (a.publishedAt && (!Number.isFinite(instant) || instant > +now)) return [];
    const published = a.publicationDay ?? (Number.isFinite(instant) ? beijingDate(instant) : null);
    if (published && (!isValidDate(published) || published > today)) return [];
    const event = a.officialEvent && Date.parse(a.officialEvent.checkedAt) <= +now && a.officialEvent.eventDay <= today ? a.officialEvent : undefined;
    const date = event?.eventDay ?? null;
    const publishedAt = a.publicationDay ? null : a.publishedAt;
    const selected = isRecentPublishedNews(a, now);
    const sortDay = date && date > (published ?? "") ? date : published ?? "";
    return [{platform: desk, kind: publishers[a.source]!.newsroom ? "news" as const : "rules" as const, source: a.source, url: a.url, title: a.title, publishedDay: published, publishedAt, eventDay: date,
      phase: event?.phase ?? null, effectiveDay: event?.effectiveDay ?? null, effectiveExpected: event?.effectiveExpected,
      selectedId: selected ? localArticleId(a.url) : null,
      decision: (snapshot.scoreState === "complete" || selected) && a.score !== null ? {status:a.status, score:a.score, threshold:a.threshold} : null,
      sortDay, sortTime: publishedAt && sortDay === published ? instant : 0}];
  });
  const forPlatform = all.filter(r => (!platform || r.platform === platform)
    && (!query || matches([r.title, r.source, r.platform].join(" "))));
  const byKind = forPlatform.filter(r => kind === "all" || r.kind === kind);
  const periods = { all: byKind.length, week: byKind.filter(r => r.sortDay >= start).length,
    today: byKind.filter(r => r.sortDay === today).length };
  const byRange = forPlatform.filter(r => range === "all" || r.sortDay >= (range === "week" ? start : today));
  const kinds = {all: byRange.length, rules: byRange.filter(r => r.kind === "rules").length, news: byRange.filter(r => r.kind === "news").length};
  const matching = byRange.filter(r => kind === "all" || r.kind === kind)
    .sort((a,b) => b.sortDay.localeCompare(a.sortDay)
      || b.sortTime - a.sortTime || a.url.localeCompare(b.url));
  const pages = Math.max(1, Math.ceil(matching.length / 20));
  const requestedPage = Number(filters.page);
  const page = Math.min(pages, Math.max(1, Number.isSafeInteger(requestedPage) ? requestedPage : 1));
  return {platform, platforms, range, query, periods, kind, kinds, page, pages, total: matching.length,
    jdAmendments, channels: channels.filter(c => !platform || c.platform === platform), items: matching.slice((page-1)*20, page*20)};
}
export type PlatformOriginals = NonNullable<Awaited<ReturnType<typeof platformOriginals>>>;
