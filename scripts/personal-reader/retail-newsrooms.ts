// Read only the cards and publication metadata exposed by named editorial desks.
import { load } from "cheerio";
import { beijingIso } from "@aihot/contracts/time";
import { requireOk } from "@aihot/backend/lib/http-fetch";
import { collapseWhitespace } from "@aihot/backend/lib/text";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import { fetchListing } from "@aihot/backend/sources/listing-fetch";
import type { Feed, ReaderItem } from "./read.ts";

const jd = "https://jdcorporateblog.com/?s=&type=news&topics=&sort_by=";
const jiemian = "https://www.jiemian.com/lists/847.html";
const alibaba = "https://home.alibabagroup.com/en-US/news-press-releases";
const meituan = "https://www.meituan.com/news?category=merchants-ecology";
export const newsroomFeeds: Feed[] = [
  {source: "阿里巴巴集团", name: "阿里巴巴集团 · 官方新闻稿", sourcePage: alibaba, feedUrl: alibaba, kind: "html", tier: "T1"},
  {source: "京东集团", name: "京东集团 · 官方业务新闻", sourcePage: jd, feedUrl: jd, kind: "html", tier: "T1"},
  {source: "界面新闻", name: "界面新闻 · 零售", sourcePage: jiemian, feedUrl: jiemian, kind: "html", tier: "T2"},
  // The platform's newsroom also carries signed newspaper reports.
  {source: "美团新闻中心", name: "美团新闻中心 · 商家生态", sourcePage: meituan, feedUrl: meituan, kind: "html", tier: "T2"},
];

export function parseAlibabaNewsroom(html: string): ReaderItem[] {
  const $ = load(html);
  const items = new Map<string, ReaderItem>();
  for (const element of $("a.component-news-list-item[href]").toArray()) {
    const card = $(element);
    const url = URL.parse(card.attr("href") ?? "", alibaba);
    const title = collapseWhitespace(card.find(".component-title").text());
    const stamp = collapseWhitespace(card.find(".date-date").text());
    const day = readPublicationDate(stamp).publicationTime;
    if (!url || url.origin !== new URL(alibaba).origin || url.search || url.hash || !/^\/en-US\/document-\d+$/.test(url.pathname)
        || !title || !day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    items.set(url.href, {title, url: url.href, excerpt: null, publishedAt: null, publicationDay: day});
  }
  if (!items.size) throw new Error("阿里巴巴官方目录未返回有原刊日期的新闻稿");
  return [...items.values()].slice(0, 12);
}

export function alibabaArticlePreview(item: ReaderItem, html: string): ReaderItem {
  const $ = load(html);
  if (collapseWhitespace($(".doc-detail .inner-inner-title").text()) !== item.title
      || readPublicationDate(collapseWhitespace($(".doc-detail > .content-container > .date").text())).publicationTime !== item.publicationDay) return item;
  const content = $(".document-content");
  // PDF-only notices keep their dated original link; an attachment label is not evidence.
  if (/This press release is available in PDF version only/i.test(content.text())) return item;
  content.find("script,style").remove();
  const excerpt = collapseWhitespace(content.text());
  return {...item, excerpt: excerpt ? excerpt.slice(0, 480) : null};
}

export function parseMerchantNewsroom(html: string): ReaderItem[] {
  const $ = load(html);
  const rows: ReaderItem[] = [];
  for (const el of $('a[href^="/news/"]').toArray()) {
    const a = $(el);
    const href = a.attr("href")!;
    if (!/^\/news\/NN\d+$/.test(href)) continue;
    const title = collapseWhitespace(a.find("h2").first().text());
    const tags = a.find("span").toArray().map(e => $(e).text().trim());
    const day = tags.find(t => /^\d{4}-\d{2}-\d{2}$/.test(t));
    if (!title || !day || !tags.includes("商家生态") || readPublicationDate(day).publicationTime !== day) continue;
    const summary = collapseWhitespace(a.find("h2").next("div").text());
    rows.push({title, url: new URL(href, meituan).href, excerpt: summary || null, publishedAt: null, publicationDay: day});
  }
  if (!rows.length) throw new Error("美团商家生态未返回有正式日期的栏目卡片");
  return rows;
}

export function newsroomCards(listing: string, html: string): ReaderItem[] {
  const $ = load(html);
  const isJD = listing === jd;
  const rows = new Map<string, ReaderItem>();
  const links = isJD ? ".post-des h3 a[href]" : ".swiper-news-header h3 a[href], .card-list__content > a[href]:has(h3)";
  for (const el of $(links).toArray()) {
    const link = $(el);
    const url = URL.parse(link.attr("href") ?? "", listing);
    if (!url || url.origin !== new URL(listing).origin || url.username || url.password || url.search || url.hash) continue;
    const path = isJD ? /^\/[a-z\d-]+\/$/ : /^\/article\/\d+\.html$/;
    const title = collapseWhitespace(link.text());
    if (!path.test(url.pathname) || !title || rows.has(url.href)) continue;
    const summary = link.closest(".swiper-news-position,.card-list__content")
      .find(".img-footer_summary a, .card-list__summary a").filter((_i,a) => $(a).attr("href") === url.href).first().text();
    rows.set(url.href, {url: url.href, title, excerpt: collapseWhitespace(summary) || null, publishedAt: null});
  }
  if (!rows.size) throw new Error("新闻栏目未返回原文链接");
  return [...rows.values()].slice(0, 12);
}

export function datedNewsCard(item: ReaderItem, html: string): ReaderItem {
  const $ = load(html);
  const isJD = new URL(item.url).hostname === "jdcorporateblog.com";
  const heading = collapseWhitespace($(isJD ? "h1" : ".article-header h1").first().text());
  if (heading !== item.title || (isJD && $('link[rel="canonical"]').attr("href") !== item.url)) return item;
  const stamp = isJD ? $('meta[property="article:published_time"]').attr("content")
    : $(".article-info .info-s > span").toArray().map(s => $(s).text().trim()).find(t => /^\d{4}\/\d\d\/\d\d \d\d:\d\d$/.test(t));
  const when = stamp && readPublicationDate(stamp, "+08:00");
  if (!when || !when.publishedAt || when.publicationTime?.length === 10) return item;
  const snippet = item.excerpt || $('meta[property="og:description"],meta[name="description"]').first().attr("content");
  return {...item, excerpt: snippet ? collapseWhitespace(snippet) : null, publishedAt: beijingIso(when.publishedAt)};
}

async function page(url: string) {
  return requireOk(await fetchListing(url, {maxBytes: 1_500_000, timeoutMs: 10_000, redirectPolicy: "same-origin"}), "商家新闻目录").text();
}

export async function readNewsroom(listing: string, previous: ReaderItem[] = []): Promise<ReaderItem[]> {
  if (!newsroomFeeds.some(c => c.feedUrl === listing)) throw new Error("未知新闻源");
  const html = await page(listing);
  if (listing === alibaba) {
    const rows = parseAlibabaNewsroom(html);
    const cache = new Map(previous.map(item => [item.url, item]));
    for (const [index, item] of rows.entries()) {
      const old = cache.get(item.url);
      if (old?.title === item.title && old.publicationDay === item.publicationDay && old.excerpt) {
        rows[index] = old;
        continue;
      }
      try { rows[index] = alibabaArticlePreview(item, await page(item.url)); } catch { /* Preserve the dated original link. */ }
    }
    return rows;
  }
  if (listing === meituan) return parseMerchantNewsroom(html);
  const rows = newsroomCards(listing, html);
  const cache = new Map(previous.map(item => [item.url, item]));
  // Limit upstream concurrency. A new headline at the same URL requires its dates to be checked again.
  for (let i = 0; i < rows.length; i += 3) {
    await Promise.all(rows.slice(i, i + 3).map(async (item, j) => {
      const old = cache.get(item.url);
      if (old?.publishedAt && old.title === item.title && Date.now() - Date.parse(old.publishedAt) > 48 * 3_600_000) {
        rows[i + j] = {...old, excerpt: item.excerpt || old.excerpt};
        return;
      }
      try { rows[i + j] = datedNewsCard(item, await page(item.url)); } catch { /* Keep the link undated until a detail read succeeds. */ }
    }));
  }
  if (!rows.some(row => row.publishedAt)) throw new Error("新闻原文均无可核实的发布时间");
  return rows;
}
