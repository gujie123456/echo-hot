import { load } from "cheerio";
import { beijingDate } from "@aihot/contracts/time";
import { guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { collapseWhitespace } from "@aihot/backend/lib/text";
import { assertSourceAccess } from "@aihot/backend/modules";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import type { Candidate, SourceRow } from "@aihot/backend/sources/types";

const origin = "https://www.samr.gov.cn";
export const samrNetworkIndex = origin + "/wljys/index.html";
export const samrNetworkRules = origin + "/wljys/gzzd/art/";
export const samrWebsiteTerms = origin + "/jg/wzsm/art/2021/art_c30de52ec3264bd29886479e5471dc72.html";

const ruleTitle = /^(?:直播电商|网络交易|电子商务|网络食品销售|网络餐饮|网络销售).{1,48}(?:办法|规定)$/u;
const draft = /征求意见|答记者问|解读|草案|修订说明/u;
const articlePath = /^\/wljys\/gzzd\/art\/\d{4}\/art_[a-f0-9]{32}\.html$/u;
const orderHeading = /^[（(](\d{4}年\d{1,2}月\d{1,2}日)国家市场监督管理总局(?:、国家互联网信息办公室)?令第([1-9]\d{0,3})号公布\s*自(\d{4}年\d{1,2}月\d{1,2}日)起施行[）)]$/u;

interface SamrListing { title: string; url: string }

export function samrRuleListings(html: string): SamrListing[] {
  const $ = load(html);
  const records = $(".contentLeft0102box a[href]").filter((_, el) =>
    $(el).attr("href")!.startsWith("/wljys/gzzd/art/"));
  if (!records.length) throw new Error("市场监管总局网监司页面缺少规章栏目");
  const links = new Map<string, SamrListing>();
  for (const el of records) {
    const title = collapseWhitespace($(el).text());
    const url = URL.parse($(el).attr("href")!, samrNetworkIndex);
    if (!url || url.origin !== origin || url.search || url.hash || !articlePath.test(url.pathname)
        || !ruleTitle.test(title) || draft.test(title)) continue;
    links.set(url.href, { title, url: url.href });
  }
  return [...links.values()].slice(0, 3);
}

export function samrRuleCandidate(listing: SamrListing, html: string, now = new Date()): Candidate | null {
  const $ = load(html);
  const meta = (name: string) => collapseWhitespace($(`meta[name="${name}"]`).first().attr("content") ?? "");
  if (meta("ArticleTitle") !== listing.title || meta("ContentSource") !== "网络交易监督管理司") return null;
  const body = $(".zt_xilan_07").first().clone();
  body.find("table,figure,blockquote,script,style,iframe").remove();
  const paragraphs = body.find("p").map((_, el) => {
    const paragraph = $(el);
    if (paragraph.find("a,img,video").length) return "";
    return collapseWhitespace(paragraph.text());
  }).get().filter(Boolean);
  // Only the issuer's signed commencement line determines the source dates.
  const order = orderHeading.exec(paragraphs.slice(0, 2).join(" ").replace(/\s+/gu, ""));
  if (!order) return null;
  const published = readPublicationDate(order[1]);
  const effective = readPublicationDate(order[3]);
  if (!published.publicationTime || !effective.publicationTime || published.publicationTime > beijingDate(now)
      || effective.publicationTime < published.publicationTime) return null;
  const articles = paragraphs.filter(line => /^第[一二三四五六七八九十百]+条\s/u.test(line));
  const scope = articles.find(line => /^第二条\s/u.test(line) && /适用/u.test(line));
  if (!scope) return null;
  const duties = articles.filter(line => /直播间运营者|平台内经营者|商家|直播营销人员/u.test(line)
    && /应当|不得/u.test(line) && /资质|公示|收费|费用|申诉|售后|消费者|商品|人工智能/u.test(line));
  const excerpt = [order[0], scope];
  const priorities = duties.filter(line => /人工智能|收费|费用|申诉|售后/u.test(line));
  for (const line of new Set([...priorities, ...duties])) {
    if (excerpt.length === 8) break;
    if (excerpt.join("\n").length + line.length + 1 > 2400) continue;
    excerpt.push(line);
  }
  if (excerpt.length < 3) return null;
  const text = excerpt.join("\n");
  return { title: listing.title, url: listing.url, ...published, excerpt: text, bodyText: text, bodyStatus: "ok", bodyHtml: null, media: [] };
}

async function readPage(url: string) {
  const response = requireOk(await guardedFetch(url, { maxRedirects: 0, timeoutMs: 12_000, maxBytes: 1_000_000 }), "市场监管总局规章");
  if (response.url !== url) throw new Error("市场监管总局返回了不同的网页");
  return response.text();
}

export async function readSamrEcommerceRules(source: SourceRow): Promise<Candidate[]> {
  if (source.config.url !== samrNetworkIndex) throw new Error("市场监管总局电商规章只能读取已核对的网监司栏目");
  await assertSourceAccess(source.id, "fetch_body");
  const $ = load(await readPage(samrWebsiteTerms));
  const terms = collapseWhitespace($("body").text());
  if (!terms.includes("商业性的原版原式地转载") || !terms.includes("不得歪曲和篡改本网站所发布的内容")
      || !terms.includes("不得擅自转载本网站由其他单位提供的信息和服务内容")) {
    throw new Error("市场监管总局网站使用条件须重新核对");
  }
  const items: Candidate[] = [];
  for (const listing of samrRuleListings(await readPage(samrNetworkIndex))) {
    const item = samrRuleCandidate(listing, await readPage(listing.url));
    if (item) items.push(item);
  }
  return items;
}
