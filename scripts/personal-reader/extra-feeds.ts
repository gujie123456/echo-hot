import type { Feed } from "./read.ts";
import { load } from "cheerio";
import { beijingAt, beijingIso } from "@aihot/contracts/time";
import { requireOk } from "@aihot/backend/lib/http-fetch";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import { fetchListing } from "@aihot/backend/sources/listing-fetch";
import { collapseWhitespace } from "@aihot/backend/lib/text";
import { ebrunArticleId, ebrunIndex } from "./ebrun-retail.ts";

const paiRetail = "https://www.pai.com.cn/lingshou";
const ebrunFlash = "https://www.ebrun.com/newest/";

const paiChannels = [
  ["国内零售", paiRetail], ["电商快讯", "https://www.pai.com.cn/news"],
  ["本地生活", "https://www.pai.com.cn/O2O"], ["物流与履约", "https://www.pai.com.cn/wuliu"],
] as const;
const crossBorder = [
  ["亚马逊卖家动态（跨境）", "amazon"], ["TikTok Shop 运营", "tiktokshop"],
  ["Temu 运营", "temu"], ["沃尔玛市场", "walmart"], ["电商 AI 实战", "aiconnect"],
] as const;

export const extraFeeds: Feed[] = [
  {source: "亿邦动力", name: "亿邦动力 · 未来零售总栏", sourcePage: ebrunIndex, feedUrl: ebrunIndex, kind: "html", tier: "T2"},
  {source: "亿邦动力", name: "亿邦动力 · 电商快讯", sourcePage: ebrunFlash, feedUrl: ebrunFlash, kind: "html", tier: "T2"},
  ...paiChannels.map(([label, url]): Feed => ({
    source: "电商派", name: "电商派 · " + label, sourcePage: url, feedUrl: url, kind: "html", tier: "T2",
  })),
  ...crossBorder.map(([label, tag]): Feed => ({
    source: "出海网", name: "出海网 · " + label, sourcePage: "https://www.chwang.com/llms.txt",
    feedUrl: "https://open.chwang.com/rss/tag/" + tag, kind: "rss", tier: "T2",
    ...(tag === "aiconnect" ? {category: "ai-commerce"} : {market: "cross_border"}),
  })),
];

export const isExtraDirectory = (url: string) => url === ebrunIndex || url === ebrunFlash || paiChannels.some(([, path]) => path === url);

interface ReaderItem {
  url: string;
  title: string;
  excerpt: string | null;
  publishedAt: string | null;
}

interface ListingPost { url?: string; title?: string; published_at?: string }
interface PostList { data?: {posts?: {edges?: {node?: ListingPost}[]}} }

export function parsePaiRetail(html: string, listing: string = paiRetail): ReaderItem[] {
  const $ = load(html);
  // Cards show relative times. The same public HTML supplies absolute times for the displayed links.
  const byPath = new Map<string, ListingPost>();
  for (const script of $("script").toArray()) {
    const content = $(script).text();
    if (!content.includes('Symbol.for("ApolloSSRDataTransport")')) continue;
    const start = content.indexOf(".push(");
    const end = content.lastIndexOf(")");
    if (start < 0 || end < start) continue;
    const data = JSON.parse(content.slice(start + ".push(".length, end));
    for (const block of Object.values<PostList>(data?.json?.rehydrate ?? {})) {
      for (const {node} of block?.data?.posts?.edges ?? []) {
        if (typeof node?.url === "string") byPath.set(node.url, node);
      }
    }
  }
  const rows = new Map<string, ReaderItem>();
  const flash = listing === "https://www.pai.com.cn/news";
  for (const anchor of $(flash ? "ol li h3 > a[href^='/news/']" : "h3 > a[href^='/p/']").toArray()) {
    const link = $(anchor);
    const path = link.attr("href") ?? "";
    const title = link.text().trim();
    if (!title || !/^\/(?:p|news)\/[a-z\d]+$/.test(path) || rows.has(path)) continue;
    const text = link.parent().next(flash ? "div" : "div.break-all").text().trim();
    const post = byPath.get(path);
    const rawDate = post?.title?.trim() === title ? post.published_at : null;
    const date = typeof rawDate === "string" ? readPublicationDate(rawDate, "+08:00").publishedAt : null;
    rows.set(path, {title, url: new URL(path, paiRetail).href,
      publishedAt: date ? beijingIso(date) : null, excerpt: text && text !== title ? text.slice(0, 600) : null});
  }
  const items = [...rows.values()];
  if (!items.some(row => row.publishedAt)) throw new Error("电商派零售列表未读到可核对的发布日期");
  return items;
}

export function parseEbrunIndex(html: string): ReaderItem[] {
  const $ = load(html);
  const records = new Map<string, ReaderItem>();
  for (const el of $('section.news-item[data-acpos="web_label_feed"]').toArray()) {
    const card = $(el);
    const headline = card.find("h3.title a[href]").first();
    const url = URL.parse(headline.attr("href") ?? "", ebrunIndex);
    if (!url || url.origin !== "https://www.ebrun.com" || !ebrunArticleId(url.href)) continue;
    const title = collapseWhitespace(headline.text());
    const date = readPublicationDate(card.find("p.date").first().text().trim(), "+08:00");
    if (!title || records.has(url.href) || !date.publishedAt || date.publicationTime?.length === 10) continue;
    const text = collapseWhitespace(card.find("p.desc").first().text());
    records.set(url.href, {url: url.href, title, excerpt: text && text !== title ? text.slice(0, 600) : null, publishedAt: beijingIso(date.publishedAt)});
  }
  if (!records.size) throw new Error("亿邦未来零售总栏未返回带日期的报道");
  return [...records.values()];
}

export function parseEbrunFlash(html: string): ReaderItem[] {
  const $ = load(html);
  const records = new Map<string, ReaderItem>();
  let day: string | null = null;
  // The visible list groups HH:mm cards beneath an explicit year and month/day heading.
  for (const el of $("#quick-list > li.quick-list__item").toArray()) {
    const card = $(el);
    const stamp = card.find(".quick-list__item-date").first().text().trim();
    if (card.hasClass("quick-list__first")) {
      const year = card.find(".quick-list__item-year").first().text().trim();
      const printed = /^\d{4}$/.test(year) && /^(\d{1,2})\.(\d{1,2})$/.exec(stamp);
      const rawDay = printed ? `${year}-${printed[1]!.padStart(2, "0")}-${printed[2]!.padStart(2, "0")}` : "";
      day = readPublicationDate(rawDay, "+08:00").publicationTime ?? null;
      continue;
    }
    if (!day || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(stamp) || card.attr("data-show") !== "true") continue;
    const headline = card.find("h3.quick-list__item-title a[href]").first();
    const url = URL.parse(headline.attr("href") ?? "", ebrunFlash);
    const id = url && ebrunArticleId(url.href);
    const title = collapseWhitespace(headline.text());
    if (!url || url.origin !== "https://www.ebrun.com" || !id || !title || records.has(id)) continue;
    const date = beijingAt(day, stamp);
    url.search = "";
    url.hash = "";
    const text = collapseWhitespace(card.find(".quick-list__item-desc").first().text());
    records.set(id, {url: url.href, title, excerpt: text && text !== title ? text.slice(0, 600) : null, publishedAt: beijingIso(date)});
  }
  if (!records.size) throw new Error("亿邦电商快讯未返回带原刊日期的可见条目");
  return [...records.values()];
}

export async function readExtraDirectory(feedUrl: string): Promise<ReaderItem[]> {
  if (!isExtraDirectory(feedUrl)) throw new Error("未知的零售目录");
  const res = requireOk(await fetchListing(feedUrl, {timeoutMs: 15_000, maxBytes: 2_000_000,
    ...([ebrunIndex, ebrunFlash].includes(feedUrl) && {redirectPolicy: "same-origin"})}), "零售栏目列表");
  return feedUrl === ebrunIndex ? parseEbrunIndex(res.text()) : feedUrl === ebrunFlash ? parseEbrunFlash(res.text()) : parsePaiRetail(res.text(), feedUrl);
}
