import { load } from "cheerio";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { beijingDate } from "@aihot/contracts/time";
import { guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { collapseWhitespace } from "@aihot/backend/lib/text";
import { assertSourceAccess } from "@aihot/backend/modules";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import type { Candidate, SourceRow } from "@aihot/backend/sources/types";

const statsOrigin = "https://www.stats.gov.cn";
export const nbsRetailIndex = statsOrigin + "/sj/zxfb/rss.xml";
export const nbsRetailTerms = statsOrigin + "/wzgl/202302/t20230217_1912857.html";
const retailTitle = /^\d{4}年.{1,16}?(?:全国)?社会消费品零售总额(?:增长|下降|持平)/u;
const articlePath = /^\/sj\/zxfb\/(\d{6})\/t(\d{8})_\d+\.html$/u;
const publisherSource = /^(?:国家统计局(?:网站)?|中国统计信息网)?$/u;
const parser = new XMLParser({ parseTagValue: false, processEntities: false });

interface RetailListing { title: string; url: string; day: string }

/** Discover only the dated first-party retail release; titles, not RSS descriptions, select pages. */
export function nbsRetailListings(xml: string, now = new Date()): RetailListing[] {
  if (XMLValidator.validate(xml) !== true) throw new Error("国家统计局 RSS 格式无效");
  const channel = parser.parse(xml)?.rss?.channel;
  if (channel?.link !== statsOrigin + "/sj/zxfb/" || !channel.item) throw new Error("国家统计局 RSS 栏目不匹配");
  const listings = new Map<string, RetailListing>();
  const entries = Array.isArray(channel.item) ? channel.item : [channel.item];
  for (const entry of entries) {
    if (typeof entry.title !== "string" || typeof entry.link !== "string" || typeof entry.pubDate !== "string") continue;
    const title = collapseWhitespace(entry.title);
    if (!retailTitle.test(title)) continue;
    const url = URL.parse(entry.link);
    const path = url && articlePath.exec(url.pathname);
    if (!url || url.origin !== statsOrigin || url.username || url.password || url.search || url.hash || !path
      || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u.test(entry.pubDate)) continue;
    const { publishedAt } = readPublicationDate(entry.pubDate);
    if (!publishedAt || publishedAt > now) continue;
    const day = beijingDate(publishedAt);
    if (day.replaceAll("-", "") !== path[2] || path[1] !== path[2]!.slice(0, 6)) continue;
    listings.set(url.href, { title, url: url.href, day });
  }
  return [...listings.values()].sort((a, b) => b.day.localeCompare(a.day)).slice(0, 3);
}

export function nbsRetailCandidate(listing: RetailListing, html: string, now = new Date()): Candidate | null {
  const $ = load(html);
  const meta = (name: string) => collapseWhitespace($(`meta[name="${name}"]`).first().attr("content") ?? "");
  if (meta("ArticleTitle") !== listing.title || !/\s*-\s*国家统计局$/u.test($("title").first().text().trim())) {
    throw new Error("国家统计局原稿与订阅条目标题不匹配");
  }
  if (!publisherSource.test(meta("ContentSource")) || meta("Author") || meta("ContentAuthor")) return null;
  const pubDate = meta("PubDate");
  const timed = /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/u.test(pubDate);
  const dateOnly = /^\d{4}\/\d{2}\/\d{2}$/u.test(pubDate);
  const date = (dateOnly || timed) && readPublicationDate(pubDate);
  // The listing usually adds seconds to the original's published minute. It is a day cross-check.
  if (!date || !date.publishedAt || beijingDate(date.publishedAt) !== listing.day || date.publishedAt > now) {
    throw new Error("国家统计局原稿与订阅条目原刊日期不同");
  }
  const lines = [...new Set($(".trs_editor_view p").map((_, el) => {
    const p = $(el);
    if (p.parents("table").length || p.find("a,img,iframe,video").length) return "";
    // The first-party numeric and methodology paragraphs split values across styled spans.
    return p.text().replace(/\s+/gu, "");
  }).get())];
  if (lines.some(line => /来源[：:]|作者[：:]|禁止转载|未经许可不得转载|未经授权不得转载/u.test(line))) return null;
  const period = /^(?:\d{4}年)?(?:\d{1,2}(?:[—－-]\d{1,2})?月份|上半年|全年|一季度|前三季度)[，,]/u;
  const metrics = lines.filter(line => period.test(line) && /[，,]全国网上(?:商品和服务零售额|零售额)(?:为)?[\d.]+万?亿元/u.test(line)
    && /同比(?:增长|下降|持平)/u.test(line) && /(?:网上商品零售额|实物商品网上零售额)[\d.]+万?亿元/u.test(line));
  if (!metrics.length) throw new Error("国家统计局原稿缺少可核对的网上零售指标");
  const definitions = lines.filter(line => /^(?:网上(?:商品和服务)?零售额[：:]|由于纳入网上(?:商品和服务)?零售额统计|为更加全面反映网上消费市场发展状况)/u.test(line));
  const text = [...metrics, ...definitions].join("\n\n");
  if (text.length > 1600 || metrics.length !== 1) throw new Error("国家统计局网上零售指标范围异常");
  return { title:listing.title, url:listing.url, ...date, excerpt:metrics[0]!, bodyText:text, bodyStatus:"ok", bodyHtml:null, media:[] };
}

async function readPage(url: string, maxBytes: number) {
  return requireOk(await guardedFetch(url, { redirectPolicy:"same-origin", timeoutMs:15_000, maxBytes }), "国家统计局公开数据").text();
}

export async function readNbsRetailReleases(source: SourceRow): Promise<Candidate[]> {
  if (source.config.url !== nbsRetailIndex) throw new Error("国家统计局零售资料只能读取已核对的官方订阅");
  await assertSourceAccess(source.id, "fetch_body");
  const terms = collapseWhitespace(load(await readPage(nbsRetailTerms, 350_000)).text());
  if (!terms.includes("用户可以在本网站下载和使用国家统计局发布的统计数据")
    || !terms.includes("新闻性或资料性公共免费信息")) throw new Error("国家统计局使用条件须重新核对");
  const listings = nbsRetailListings(await readPage(nbsRetailIndex, 6_000_000));
  const items: Candidate[] = [];
  for (const listing of listings) {
    const item = nbsRetailCandidate(listing, await readPage(listing.url, 500_000));
    if (item) items.push(item);
  }
  return items;
}
