// The personal reader checks public subscriptions and named publisher directories on this Mac.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { beijingIso } from "@aihot/contracts/time";
import type { CategoryKey } from "@aihot/contracts/taxonomy";
import { SCORE_CALLS, SCORE_SYSTEM, buildScoreInput, selectionThreshold } from "@aihot/backend/editorial/analyze";
import { PREFILTER_SYSTEM, prefilterUser } from "@aihot/backend/editorial/writing";
import { promptText } from "@aihot/backend/editorial/prompts";
import { STALE_ON_DISCOVERY_MS } from "@aihot/backend/content/materials";
import { config } from "@aihot/backend/config";
import { identityKeyForUrl } from "@aihot/backend/lib/url";
import { fetchRss, type RssRead } from "@aihot/backend/sources/rss";
import { fetchWebList } from "@aihot/backend/sources/web-list";
import { domesticFeeds, readDomestic } from "./domestic.ts";
import { kuaishouFeeds, readKuaishou } from "./kuaishou.ts";
import { jdNotices, readJdNotices } from "./jd-notices.ts";
import { readEbrunRetail } from "./ebrun-retail.ts";
import { enrichEbrunRetail } from "./ebrun-summaries.ts";
import { extraFeeds, isExtraDirectory, readExtraDirectory } from "./extra-feeds.ts";
import { readOfficialEvents } from "./official-events.ts";
import { readPlatformReviews } from "./platform-reviews.ts";
import { regulatoryFeeds, isRegulatoryFeed, readRegulatory } from "../../modules/commerce-desk/regulatory-feeds.ts";
import { checkChwangDates } from "./chwang-dates.ts";
import { newsroomFeeds, readNewsroom } from "./retail-newsrooms.ts";
import { algoliaReleasePreview, bigcommerceUpdates, merchantFeeds, meridianReleases, mabangUpdates, readBigcommerceUpdates, readMabangUpdates } from "./merchant-feeds.ts";
import type { OfficialEvent } from "../../modules/local-reader/official-event.ts";
import type { JdAmendment } from "../../modules/local-reader/review-date.ts";
export type { OfficialEvent } from "../../modules/local-reader/official-event.ts";
import { prepareEditorialItem } from "../../modules/local-reader/corrections.ts";
import { merchantAvailabilityQuote } from "../../modules/local-reader/tool-review.ts";
import type { Candidate, SourceRow } from "@aihot/backend/sources/types";

export interface Feed {
  tier: "T1" | "T2";
  kind: "rss" | "html";
  market?: "cross_border";
  titleIncludes?: readonly string[];
  category?: CategoryKey;
  listConfig?: Record<string, unknown>;
  source: string;
  sourcePage: string;
  name: string;
  feedUrl: string;
}

const ebrun = [
  ["每日精选", "column_calendar"], ["电商数据", "news_data"], ["B2C", "news_b2c"],
  ["B2B", "news_b2b"], ["跨境电商", "news_fto"], ["电商政策", "news_policy"],
  ["传统零售", "news_retail"], ["品牌电商", "news_brands"],
];
// Automatic sources only. Douyin Learning Center's agreement §8.1 restricts
// programmatic monitoring/copying even for local use; its public link is not a feed.
// https://school.jinritemai.com/doudian/web/articlev0/112251
export const feeds: Feed[] = [
  ...ebrun.map(([name, file]) => ({
    kind: "rss" as const, tier: "T2" as const, source: "亿邦动力", sourcePage: "https://www.ebrun.com/rss/",
    name: "亿邦动力 · " + name, feedUrl: "https://www.ebrun.com/rss/" + file + ".xml",
  })),
  { kind: "rss", tier: "T2", source: "中国新闻网", sourcePage: "https://www.chinanews.com.cn/rss/",
    name: "中国新闻网 · 财经新闻", feedUrl: "https://www.chinanews.com.cn/rss/finance.xml" },
  { kind: "rss", tier: "T1", source: "Shopify", sourcePage: "https://changelog.shopify.com/",
    name: "Shopify · 商家产品更新", feedUrl: "https://changelog.shopify.com/feed" },
  { kind: "rss", tier: "T1", market: "cross_border", source: "香港特区政府新闻处（开放数据平台）",
    category: "supply-chain", name: "香港邮政 · 邮递服务通告", sourcePage: "https://data.gov.hk/sc-data/dataset/hk-isd-gnmis-gnmis",
    feedUrl: "https://sc.isd.gov.hk/TuniS/www.info.gov.hk/gia/rss/general_zh.xml",
    titleIncludes: ["邮递服务", "邮件派递", "邮费调整", "调整邮费", "邮政资费", "特快专递服务"] },
  { source: "商务部电子商务司", name: "商务部电子商务司 · 工作通知", kind: "html", tier: "T1",
    sourcePage: "https://dzsws.mofcom.gov.cn/gztz/index.html", feedUrl: "https://dzsws.mofcom.gov.cn/index.html",
    listConfig: {itemSelector: "section.bjgBox:has(> header a[href='/gztz/index.html']) ul.bjgList_01 > li", linkSelector: "a[href]", titleSelector: "a",
      publishedAtSelector: "span", allowUrlPrefixes: ["https://dzsws.mofcom.gov.cn/gztz/art/"]} },
  jdNotices, ...kuaishouFeeds, ...domesticFeeds, ...extraFeeds, ...regulatoryFeeds, ...merchantFeeds, ...newsroomFeeds,
];
export interface ReaderItem {
  officialEvent?: OfficialEvent;
  title: string; url: string; publishedAt: string | null; excerpt: string | null;
  publicationDay?: string; publicationMonth?: string; updatedAt?: string;
}
const day = 24 * 60 * 60 * 1000;
export interface Reading extends Feed {
  jdAmendments?: {checkedAt: string; items: JdAmendment[]};
  browserObservedAt?: string;
  refreshMode?: "reviewed" | "verified";
  excerptVersion: 1;
  listingSignature?: string;
  lastAttemptAt: string;
  lastSuccessAt: string | null;
  status: "ok" | "error";
  error?: string;
  validator?: RssRead["validator"];
  items: ReaderItem[];
}

function articleUrl(value: string): string | null {
  const url = URL.parse(value);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
  if (url.protocol === "http:" && url.hostname === "www.ebrun.com") url.protocol = "https:";
  return url.href;
}

function fromCandidate(candidate: Candidate): ReaderItem {
  return {title: candidate.title, url: candidate.url, excerpt: candidate.excerpt ?? null,
    publishedAt: candidate.publishedAt ? beijingIso(candidate.publishedAt) : null,
    ...(candidate.publicationTime?.length === 10 ? {publicationDay: candidate.publicationTime} : {})};
}

function latestItems(entries: ReaderItem[], keepFragment = false, limit = 50): ReaderItem[] {
  const seen = new Set<string>();
  const items: ReaderItem[] = [];
  for (const candidate of entries) {
    const url = articleUrl(candidate.url);
    if (!url) continue;
    const identity = identityKeyForUrl(url, {keepFragment});
    if (!identity || seen.has(identity)) continue;
    seen.add(identity);
    const text = candidate.excerpt?.trim();
    const excerpt = !text || text === candidate.title ? null : text.length > 600 ? text.slice(0, 599) + "…" : text;
    items.push({...candidate, title: candidate.title.trim(), url, excerpt});
  }
  const date = (item: ReaderItem) => item.publishedAt ?? item.updatedAt ?? item.publicationMonth ?? "";
  return items.sort((a, b) => date(b).localeCompare(date(a))).slice(0, limit);
}

export async function read(feed: Feed, previous?: Reading, fetchExtra = readExtraDirectory): Promise<Reading> {
  const now = new Date();
  const {listConfig, titleIncludes, ...label} = feed;
  const checkArticleDates = feed.source === "出海网" && feed.kind === "rss";
  const hourlyFlash = feed.feedUrl === "https://www.ebrun.com/newest/";
  const intervalMs = hourlyFlash ? 60 * 60_000 : day;
  const listingSignature = JSON.stringify(checkArticleDates ? "chwang-original-dates-v1"
    : feed.feedUrl === regulatoryFeeds[0].feedUrl ? "mofcom-printed-byline-v1"
    : kuaishouFeeds.some(f => f.feedUrl === feed.feedUrl) ? "kuaishou-governance-preview-v1"
    : hourlyFlash ? "ebrun-flash-window-v1" : titleIncludes ?? listConfig);
  if (feed.kind === "rss" && previous?.listingSignature !== listingSignature) previous = undefined;
  if (previous?.excerptVersion === 1 && previous.listingSignature === listingSignature && now.getTime() - Date.parse(previous.lastAttemptAt) < (previous.status === "error" ? 30 * 60_000 : intervalMs)) {
    return {...previous, ...label};
  }
  const attempted = beijingIso(now);
  const source: SourceRow = {
    name: feed.name, id: feed.feedUrl, kind: feed.kind === "rss" ? "rss" : "web_list",
    config: feed.kind === "rss" ? {feedUrl: feed.feedUrl, publishedAtUtcOffset: "+08:00"}
      : {url: feed.feedUrl, publishedAtUtcOffset: "+08:00", ...listConfig},
    tier: feed.tier, participation_mode: "isolated", uses: [], first_party: feed.tier === "T1",
    interval_minutes: intervalMs / 60_000, enabled: true, cursor: previous?.excerptVersion === 1 && previous.validator ? {rss: previous.validator} : null, fail_count: 0,
  };
  try {
    let items: ReaderItem[];
    let validator: Reading["validator"];
    let jdAmendments: Reading["jdAmendments"];
    if (feed.kind === "rss") {
      const result = await fetchRss(source, {force: checkArticleDates && previous?.items.some(i => !i.publishedAt)});
      if (!result.notModified && !result.candidates.length && previous?.items.length) {
        throw new Error("订阅返回空列表，保留上次内容等待复查");
      }
      if (result.notModified) items = previous!.items;
      else if (feed.source === "Google Meridian") items = latestItems(await meridianReleases(result.candidates.map(fromCandidate), previous?.items ?? []));
      else if (titleIncludes) {
        // A general news feed can roll over on days without a matching notice.
        const relevant = result.candidates.filter(c => titleIncludes.some(word => c.title.includes(word)));
        const listed = new Set(result.candidates.map(c => identityKeyForUrl(c.url)));
        const earlier = (previous?.items ?? []).filter(it => !listed.has(identityKeyForUrl(it.url)));
        const fresh = relevant.map(candidate => {
          const item = fromCandidate(candidate);
          return feed.source === "Algolia" ? { ...item, excerpt: algoliaReleasePreview(candidate) } : item;
        });
        items = latestItems([...fresh, ...earlier]);
      } else items = latestItems(result.candidates.map(fromCandidate));
      if (checkArticleDates && !result.notModified) items = await checkChwangDates(items, now.getTime());
      validator = result.validator;
    } else {
      let entries: ReaderItem[];
      if (listConfig) entries = (await fetchWebList(source)).map(fromCandidate);
      else if (feed.feedUrl === mabangUpdates.feedUrl) entries = await readMabangUpdates();
      else if (feed.feedUrl === bigcommerceUpdates.feedUrl) entries = await readBigcommerceUpdates();
      else if (isRegulatoryFeed(feed.feedUrl)) entries = await readRegulatory(feed.feedUrl);
      else if (newsroomFeeds.some(c => c.feedUrl === feed.feedUrl)) entries = await readNewsroom(feed.feedUrl, previous?.items);
      else if (isExtraDirectory(feed.feedUrl)) entries = await fetchExtra(feed.feedUrl);
      else if (kuaishouFeeds.some(f => f.feedUrl === feed.feedUrl)) entries = await readKuaishou(feed.feedUrl);
      else if (feed.feedUrl === jdNotices.feedUrl) {
        const jd = await readJdNotices();
        entries = jd.items;
        jdAmendments = {checkedAt: attempted, items: jd.amendments};
      }
      else entries = await readDomestic(feed.feedUrl);
      if (hourlyFlash) {
        const dates = entries.map(item => Date.parse(item.publishedAt ?? "")).filter(Number.isFinite);
        const oldestVisible = dates.length ? Math.min(...dates) : 0;
        // Only retain items that have naturally rolled beyond the visible directory.
        // A missing item within the current time span may have been withdrawn.
        const rolledOff = (previous?.items ?? []).filter(item => {
          const published = Date.parse(item.publishedAt ?? "");
          return published >= now.getTime() - 2 * day && published <= now.getTime() && published < oldestVisible;
        });
        items = latestItems([...entries, ...rolledOff], true, Infinity);
      } else items = latestItems(entries, true);
      if (entries.length && !items.length) throw new Error("来源目录未返回可识别条目");
    }
    return {...label, listingSignature, excerptVersion: 1, lastAttemptAt: attempted, lastSuccessAt: attempted, status: "ok", validator,
      ...(jdAmendments && {jdAmendments}), items};
  } catch (error) {
    return {...label, listingSignature, excerptVersion: 1, lastAttemptAt: attempted, lastSuccessAt: previous?.lastSuccessAt ?? null,
      status: "error", error: error instanceof Error ? error.message.slice(0, 200) : "读取来源失败",
      validator: previous?.validator, items: previous?.items ?? []};
  }
}

type PriorReading = { checkedAt?: string; channels: Reading[] };

export function prepare(channels: Reading[], prior?: PriorReading, now = new Date()) {
  const lastSourceCheck = channels.map(c => c.lastAttemptAt).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
  const rules = {
    prefilterPrompt: PREFILTER_SYSTEM, prefilterReviewPrompt: promptText("prefilter-review"), scorePrompt: SCORE_SYSTEM,
    groupPrompt: promptText("group-definitions"),
    scoreCalls: SCORE_CALLS, historicalAfterHours: STALE_ON_DISCOVERY_MS / 3600000,
    thresholds: Object.fromEntries(["T1", "T1_5", "T2"].map(tier => [tier, selectionThreshold({tier})])),
  };
  // Build the same input the site's prefilter and score calls would see. Scores never receive tier or source name.
  const prepared = channels.map(channel => ({
    ...channel,
    items: channel.items.map(item => {
      const {modelInput: _previousInput, merchantToolQuote: _previousQuote, ...material} = item as typeof item
        & {modelInput?: unknown; merchantToolQuote?: string};
      const entry = prepareEditorialItem(material);
      if (entry.editorialHold || channel.refreshMode === "reviewed" || !entry.excerpt || !lastSourceCheck) return entry;
      const event = channel.refreshMode === "verified" ? entry.officialEvent : undefined;
      if (!event && (!entry.publishedAt || Date.parse(lastSourceCheck) - Date.parse(entry.publishedAt) > STALE_ON_DISCOVERY_MS)) return entry;
      const firstParty = channel.tier === "T1";
      const merchantToolQuote = firstParty && channel.status === "ok" && !event ? merchantAvailabilityQuote(entry.excerpt) : undefined;
      const article = {
        id: entry.url, revision: 1, title: entry.title, url: entry.url, author: null, publishedAt: entry.publishedAt ? new Date(entry.publishedAt) : null,
        publicationTime: entry.publicationDay ?? entry.publishedAt, bodyText: null, excerpt: entry.excerpt, bodyStatus: "none", xPost: null, media: [],
        source: {name: channel.source, kind: channel.kind === "rss" ? "rss" : "web_list", tier: channel.tier, firstParty},
      };
      if (event) {
        const stage = event.phase === "effective" ? "规则正式生效" : "平台已正式公布";
        const lines = [`核实的事件：${stage}（北京时间 ${event.eventDay}）`, `${event.effectiveExpected ? "预计生效日（待正式通知）" : "公告所列生效日"}：${event.effectiveDay}`];
        if (!entry.publishedAt && entry.publicationDay) lines.push(`原文标注日期：${entry.publicationDay}（仅到日）`);
        article.excerpt = lines.join("\n") + "\n官方原文节选：\n" + entry.excerpt;
      }
      const materialScope = event || channel.source === "快手电商" || channel.feedUrl === bigcommerceUpdates.feedUrl
        ? "excerpt" : "summary";
      const materialForModel = {...article, materialScope} as const;
      return {...entry, ...(merchantToolQuote && {merchantToolQuote}),
        modelInput: {prefilter: prefilterUser(materialForModel), score: buildScoreInput(materialForModel)}};
    }),
  }));
  // Editors can change an official record without changing any source's last network check.
  // Compare the actual JSON written by run.py (undefined keys are not stored; key order is irrelevant).
  let checkedAt = lastSourceCheck ?? beijingIso(now);
  if (prior?.checkedAt && Number.isFinite(Date.parse(prior.checkedAt))) {
    const same = isDeepStrictEqual(JSON.parse(JSON.stringify(prepared)), prior.channels);
    checkedAt = same ? prior.checkedAt : beijingIso(Math.max(+now, Date.parse(checkedAt), Date.parse(prior.checkedAt) + 1));
  }
  return {checkedAt, channels: prepared, rules};
}

if (import.meta.main) {
  // Only the local pilot's configured publisher origins may need a real public answer on this Mac.
  config.syntheticDnsHosts = [...new Set(["www.info.gov.hk", ...feeds.flatMap(feed =>
    [new URL(feed.feedUrl).hostname, new URL(feed.sourcePage).hostname])])];
  const prior: PriorReading = JSON.parse(readFileSync(0, "utf8"));
  const channels: Reading[] = [];
  for (const feed of feeds) channels.push(await read(feed, prior.channels.find(row => !row.refreshMode && row.feedUrl === feed.feedUrl)));
  const now = new Date();
  let browserObservation: unknown;
  try {
    browserObservation = JSON.parse(readFileSync(new URL("../../.data/personal-reader/ebrun-visible.json", import.meta.url), "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error("未能读取亿邦浏览器核对记录");
  }
  const retail = await readEbrunRetail(prior.channels, now, undefined, browserObservation);
  channels.push(...await enrichEbrunRetail(retail, channels, prior.channels, now));
  channels.push(...readPlatformReviews(fileURLToPath(new URL("../../.data/personal-reader/platform-reviews/", import.meta.url)), prior.channels));
  channels.push(...readOfficialEvents(fileURLToPath(new URL("../../.data/personal-reader/official-events/", import.meta.url))));
  process.stdout.write(JSON.stringify(prepare(channels, prior)));
}
