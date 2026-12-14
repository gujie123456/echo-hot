import { load } from "cheerio";
import { beijingIso } from "@aihot/contracts/time";
import { guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { collapseWhitespace, truncate } from "@aihot/backend/lib/text";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import type { ReaderItem, Reading } from "./read.ts";

const dayMs = 86_400_000;
const home = "https://m.ebrun.com/";
const desktopHome = "https://www.ebrun.com/";
export const ebrunIndex = "https://www.ebrun.com/label/365126";
const platforms = [
  ["淘宝天猫", "taotian"], ["抖音", "douyin"], ["京东", "jd"], ["视频号", "weixin"],
  ["美团", "meituan"], ["快手", "kuaishou"], ["拼多多", "pinduoduo"], ["小红书", "xiaohongshu"],
] as const;

export function ebrunArticleId(value: string): string | null {
  const url = URL.parse(value);
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return null;
  if (url.hostname === "m.ebrun.com") return /^\/(?:ebrungo\/zb\/)?(\d+)\.html$/.exec(url.pathname)?.[1] ?? null;
  if (url.hostname === "www.ebrun.com") return /^\/(?:\d{8}|ebrungo\/zb)\/(\d+)\.shtml$/.exec(url.pathname)?.[1] ?? null;
  return null;
}

export function parseEbrunRetail(html: string): Map<string, ReaderItem[]> {
  const $ = load(html);
  const rows = new Map<string, ReaderItem[]>();
  const desktop = $('li[data-acpos="web_homepage_tab2"][data-keyword]').length > 0;
  // Match the tab and the visible cards' own platform labels, independent of their order.
  for (const [platform] of platforms) {
    const keyword = `[data-keyword="${platform}"]`;
    const tab = $(desktop ? `li[data-acpos="web_homepage_tab2"]${keyword}` : `.second-tab-ul li${keyword}`);
    if (!tab.length) continue;
    const cards = desktop ? $(`.news-item .title a[data-acpos="web_homepage_feed_retail"]${keyword}[href]`)
      : tab.closest(".deputyNavTab").find(`.second-tab-content .feed-list > a${keyword}[href]`);
    const byArticle = new Map<string, ReaderItem>();
    let complete = true;
    for (const el of cards.toArray()) {
      const card = $(el);
      const url = URL.parse(card.attr("href") ?? "", home);
      const article = url && ebrunArticleId(url.href);
      const item = desktop ? card.closest(".news-item") : card;
      const title = collapseWhitespace(desktop ? card.text() : item.find("dd > p").first().text());
      if (!url || !article || byArticle.has(article)) continue;
      const raw = item.find(desktop ? ".foot .date[v-format-time]" : "dd > span[v-format-time]").first().text().trim();
      const date = readPublicationDate(raw);
      if (!title || !date.publishedAt) {
        complete = false;
        break;
      }
      const day = date.publicationTime?.length === 10 ? date.publicationTime : undefined;
      url.protocol = "https:";
      url.search = "";
      url.hash = "";
      const description = desktop ? collapseWhitespace(item.find(".info > .desc").first().text()) : "";
      byArticle.set(article, {url: url.href, title, excerpt: description && description !== title ? truncate(description, 600) : null,
        publishedAt: day ? null : beijingIso(date.publishedAt), ...(day ? {publicationDay: day} : {})});
    }
    const items = [...byArticle.values()];
    if (complete && items.length) rows.set(platform, items);
  }
  return rows;
}

async function fetchHome(): Promise<string> {
  const res = await guardedFetch(desktopHome, {maxBytes: 4_000_000, timeoutMs: 15_000, redirectPolicy: "same-origin"});
  return requireOk(res, "亿邦未来零售首页").text();
}

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

function exactTime(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && (date.toISOString() === value || beijingIso(date) === value) ? date : null;
}

function checkedItems(input: unknown, observed: Date): ReaderItem[] | null {
  if (!Array.isArray(input) || !input.length || input.length > 50) return null;
  const items: ReaderItem[] = [];
  const seen = new Set<string>();
  for (const row of input) {
    if (!record(row) || typeof row.url !== "string" || typeof row.title !== "string") return null;
    const id = ebrunArticleId(row.url);
    const title = collapseWhitespace(row.title);
    if (!id || !title || seen.has(id) || !row.url.startsWith(home)) return null;
    const url = new URL(row.url);
    if (url.search || url.hash) return null;
    const at = exactTime(row.publishedAt);
    if (at && row.publicationDay === undefined && at <= observed) {
      items.push({url: url.href, title, publishedAt: beijingIso(at), excerpt: null});
    } else if (row.publishedAt === null && typeof row.publicationDay === "string") {
      const day = readPublicationDate(row.publicationDay);
      if (!day.publishedAt || day.publicationTime !== row.publicationDay || day.publishedAt > observed) return null;
      items.push({url: url.href, title, publishedAt: null, publicationDay: row.publicationDay, excerpt: null});
    } else return null;
    seen.add(id);
  }
  return items;
}

function checkedObservation(value: unknown, now: Date) {
  if (!record(value) || value.sourcePage !== home || value.method !== "browser-visible-list" || !Array.isArray(value.channels)) return null;
  const observed = exactTime(value.observedAt);
  if (!observed || observed > now || now.getTime() - observed.getTime() >= dayMs || value.channels.length !== platforms.length) return null;
  const items = new Map<string, ReaderItem[]>();
  for (const [platform, slug] of platforms) {
    const matches = value.channels.filter(row => record(row) && row.feedUrl === home + "#future-retail-" + slug);
    const row: unknown = matches[0];
    if (matches.length !== 1 || !record(row) || row.source !== "亿邦动力" || row.sourcePage !== home ||
      row.name !== "亿邦动力 · 未来零售 · " + platform || row.status !== "ok") return null;
    const verified = checkedItems(row.items, observed);
    if (verified) items.set(platform, verified);
  }
  return {observed, items};
}

export async function readEbrunRetail(previous: Reading[], now = new Date(), fetchPage = fetchHome,
  observation?: unknown): Promise<Reading[]> {
  const attempted = beijingIso(now);
  const snapshot = checkedObservation(observation, now);
  let sharedPage: Promise<Map<string, ReaderItem[]>> | undefined;
  return Promise.all(platforms.map(async ([platform, slug]): Promise<Reading> => {
    const feed = {kind: "html", tier: "T2", source: "亿邦动力", name: "亿邦动力 · 未来零售 · " + platform,
      sourcePage: desktopHome, feedUrl: home + "#future-retail-" + slug, excerptVersion: 1, listingSignature: desktopHome} as const;
    const old = previous.find(row => row.feedUrl === feed.feedUrl);
    const freshCache = old && old.listingSignature === feed.listingSignature && now.getTime() - Date.parse(old.lastAttemptAt) < (old.status === "error" ? 30 * 60_000 : dayMs);
    const observedItems = snapshot?.items.get(platform);
    const newerObservation = snapshot && observedItems && (!old?.lastSuccessAt || snapshot.observed.getTime() > Date.parse(old.lastSuccessAt));
    if (freshCache && (old.status === "ok" || !newerObservation)) return old;
    try {
      if (freshCache) throw new Error(old.error);
      sharedPage ??= fetchPage().then(parseEbrunRetail);
      const items = (await sharedPage).get(platform);
      if (!items) throw new Error("亿邦未来零售未返回该平台带有发布日期的列表");
      return {...feed, lastAttemptAt: attempted, lastSuccessAt: attempted, status: "ok", items};
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 200) : "读取亿邦未来零售首页失败";
      const lastAttemptAt = freshCache ? old.lastAttemptAt : attempted;
      if (newerObservation) {
        const observedAt = beijingIso(snapshot.observed);
        return {...feed, sourcePage: home, lastAttemptAt, lastSuccessAt: observedAt, browserObservedAt: observedAt,
          status: "ok", error: "自动读取未成功，采用本机浏览器核对的栏目列表。" + reason, items: observedItems};
      }
      return {...feed, lastAttemptAt, lastSuccessAt: old?.lastSuccessAt ?? null,
        ...(old?.browserObservedAt ? {browserObservedAt: old.browserObservedAt} : {}),
        status: "error", error: reason, items: old?.items ?? []};
    }
  }));
}
