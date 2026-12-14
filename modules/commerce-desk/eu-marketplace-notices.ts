import { load } from "cheerio";
import { addDays, isValidDate } from "@aihot/contracts/time";
import { guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { collapseWhitespace } from "@aihot/backend/lib/text";
import { assertSourceAccess } from "@aihot/backend/modules";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import type { Candidate, SourceRow } from "@aihot/backend/sources/types";

const origin = "https://digital-strategy.ec.europa.eu";
export const euMarketplaceIndex = origin + "/en/policies/list-designated-vlops-and-vloses";
export const euMarketplaceNews = origin + "/en/news/";
export const euMarketplaceLicense = origin + "/en/pages/legal-notice";
const marketplaces = new Set(["AliExpress", "Amazon Store", "Shein", "Temu", "Zalando"]);
const brussels = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Brussels", year: "numeric", month: "2-digit", day: "2-digit" });
interface NoticeLink { url: string; day: string; service: string }

/** The publisher's enforcement table links several instruments per action. Only follow its own press notice. */
export function euMarketplaceLinks(html: string, now = new Date()): NoticeLink[] {
  const $ = load(html);
  const day = brussels.format(now);
  const start = addDays(day, -44);
  const links = new Map<string, NoticeLink>();
  let dated = 0;
  for (const el of $("li a[href]")) {
    const link = $(el);
    if (collapseWhitespace(link.text()).toLowerCase() !== "press release") continue;
    const action = link.closest(".ecl-row");
    if (collapseWhitespace(action.children().first().text()) !== "DSA enforcement actions") continue;
    const label = action.closest(".ecl-container").find(".ecl-row").filter((_, row) =>
      collapseWhitespace($(row).children().first().text()) === "Designated service").first();
    const service = collapseWhitespace(label.children(".ecl-col-8").text());
    if (!marketplaces.has(service)) continue;
    const url = URL.parse(link.attr("href")!, euMarketplaceIndex);
    if (!url || url.origin !== origin || url.username || url.password || url.search || url.hash
        || !/^\/en\/news\/[a-z0-9-]+$/.test(url.pathname)) continue;
    const match = /^(\d{2})\.(\d{2})\.(\d{4}):/.exec(collapseWhitespace(link.closest("li").text()));
    if (!match) continue;
    const originalDay = `${match[3]}-${match[2]}-${match[1]}`;
    if (!isValidDate(originalDay)) continue;
    dated++;
    if (originalDay < start || originalDay > day) continue;
    const previous = links.get(url.href);
    if (previous && previous.day !== originalDay) throw new Error("欧盟同一公告在名录中有不同的日期");
    if (!previous) links.set(url.href, { url: url.href, day: originalDay, service });
  }
  if (!dated) throw new Error("未能识别欧盟电商平台执法公告名录");
  return [...links.values()].sort((a, b) => b.day.localeCompare(a.day)).slice(0, 8);
}

export function parseEuMarketplaceRelease(link: NoticeLink, html: string): Candidate | null {
  const $ = load(html);
  const fields = $(".ecl-page-header__meta-item").map((_, el) => collapseWhitespace($(el).text())).get();
  const title = collapseWhitespace($("h1").first().text());
  const publication = fields.find(field => /^Publication \d{1,2} [A-Za-z]+ \d{4}$/.test(field));
  const date = readPublicationDate(publication?.slice("Publication ".length), "+00:00");
  if ($('link[rel="canonical"]').attr("href") !== link.url || !title || date.publicationTime !== link.day) {
    throw new Error("欧盟公告的原文、刊发日或名录链接不一致");
  }
  if (!fields.includes("PRESS RELEASE")) return null;
  // Agency prose only. Speaker quotes, pictures, widget content and linked documents stay at source.
  const text = $(".cnt-main-body").first().clone();
  text.find("script,style,blockquote,figure,video,audio,iframe,object,embed,aside").remove();
  const teaser = collapseWhitespace($(".cnt-teaser").first().text());
  if (/©|copyright notice|copyright belongs to|all rights reserved|prior permission/i.test(teaser + text.text())) return null;
  const paragraphs = text.find("p").map((_, el) => collapseWhitespace($(el).text())).get()
    .filter(line => line.length >= 75 && !/^(?:read|find|see)\b|\bsaid:$/i.test(line));
  const excerpt = [...new Set([teaser, ...paragraphs].filter(Boolean))].slice(0, 5).join("\n");
  if (excerpt.length < 140) throw new Error("欧盟公告缺少可核查的机构摘要");
  const original = excerpt.slice(0, 3000);
  // This is the complete licensed input for analysis, even though the publisher's full article is not collected.
  return { url: link.url, title, excerpt: original, bodyText: original, bodyStatus: "ok", ...date, language: "en" };
}

async function document(url: string): Promise<string> {
  const response = requireOk(await guardedFetch(url, { timeoutMs: 12_000, maxBytes: 2_000_000, maxRedirects: 0 }), "欧盟电商平台公告");
  if (response.url !== url) throw new Error("欧盟公告返回了不同的页面");
  return response.text();
}

export async function readEuMarketplaceNotices(source: SourceRow): Promise<Candidate[]> {
  if (source.config.url !== euMarketplaceIndex) throw new Error("欧盟公告只从已登记的官方执法目录读取");
  await assertSourceAccess(source.id, "fetch_body");
  const legal = load(await document(euMarketplaceLicense));
  const copyright = collapseWhitespace(legal(".content_main_wrapper").text());
  if (!/content owned by the EU on this website is licensed under the Creative Commons Attribution 4\.0 International/i.test(copyright)
      || !/appropriate credit is given and changes are indicated/i.test(copyright)) {
    throw new Error("欧盟公告的开放使用及署名条款有变化，请复核");
  }
  const items: Candidate[] = [];
  for (const link of euMarketplaceLinks(await document(euMarketplaceIndex))) {
    const item = parseEuMarketplaceRelease(link, await document(link.url));
    if (item) items.push(item);
  }
  return items;
}
