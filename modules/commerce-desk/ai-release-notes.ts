import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { load } from "cheerio";
import { marked } from "marked";
import { guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { collapseWhitespace } from "@aihot/backend/lib/text";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import type { Candidate, SourceRow } from "@aihot/backend/sources/types";
import { woocommerceCredit, woocommerceTaggedFiles } from "@aihot/site/pages/licensed-source-credit.ts";

export const googleCommerceNotes = "https://docs.cloud.google.com/gemini-enterprise-cx/ai-commerce-search/release-notes";
export const adobeAdvertisingNotes = "https://raw.githubusercontent.com/AdobeDocs/advertising.en/main/help/search-social-commerce/home.md";
export const adobeAdvertisingLicense = "https://raw.githubusercontent.com/AdobeDocs/advertising.en/main/license.md";
export const adobePaymentsNotes = "https://raw.githubusercontent.com/AdobeDocs/commerce.en/main/help/payment-services/release-notes.md";
export const adobeCommerceLicense = "https://raw.githubusercontent.com/AdobeDocs/commerce.en/main/license.md";
export const adobePaymentsPage = "https://experienceleague.adobe.com/en/docs/commerce/payment-services/release-notes";
const adobeVipDocs = "https://raw.githubusercontent.com/AdobeDocs/VIPMP/main/";
export const adobeVipNotes = adobeVipDocs + "src/pages/docs/release-notes/index.md";
const adobeVipRecommendations = adobeVipDocs + "src/pages/docs/recommendations/index.md";
const adobeVipDataExports = adobeVipDocs + "src/pages/docs/data-exports/index.md";
export const adobeVipPage = "https://developer.adobe.com/vipmp/docs/release-notes/";
export const adobeVipNoticeFile = new URL("../../site/pages/licenses/adobe-vip.txt", import.meta.url);
const sellerSheetDocs = "https://raw.githubusercontent.com/sellersheetai/sellersheet-skills/main/";
export const sellerSheetNotes = sellerSheetDocs + "CHANGELOG.md";
export const sellerSheetPage = "https://github.com/sellersheetai/sellersheet-skills/blob/main/CHANGELOG.md";
export const sellerSheetNoticeFile = new URL("../../site/pages/licenses/sellersheet.txt", import.meta.url);
export const bagistoNotes = "https://raw.githubusercontent.com/bagisto/bagisto/HEAD/CHANGELOG.md";
export const bagistoLicense = "https://raw.githubusercontent.com/bagisto/bagisto/HEAD/LICENSE";
export const bagistoReleasePage = "https://github.com/bagisto/bagisto/blob/HEAD/CHANGELOG.md";
export const bagistoNoticeFile = new URL("../../site/pages/licenses/bagisto.txt", import.meta.url);
export const shopwareNotes = "https://raw.githubusercontent.com/shopware/shopware/trunk/RELEASE_INFO-6.7.md";
export const shopwareLicense = "https://raw.githubusercontent.com/shopware/shopware/trunk/LICENSE";
export const shopwareReleasesPage = "https://github.com/shopware/shopware/releases";
export const shopwareNoticeFile = new URL("../../site/pages/licenses/shopware.txt", import.meta.url);
export const vercelShopReleasesPage = "https://github.com/vercel/shop/releases";
export const vercelShopNoticeFile = new URL("../../site/pages/licenses/vercel-shop.txt", import.meta.url);
export const woocommerceDirectory = "https://api.wordpress.org/plugins/info/1.2/?action=plugin_information&request%5Bslug%5D=woocommerce&request%5Bfields%5D%5Bsections%5D=0&request%5Bfields%5D%5Bversions%5D=0";
const woocommerceNoticeFile = new URL("../../site/pages/licenses/woocommerce.txt", import.meta.url);
const adobePublicPage = "https://experienceleague.adobe.com/en/docs/advertising/search-social-commerce/home";
const ccBy = "https://creativecommons.org/licenses/by/4.0/";
export const adobeNoticeFile = new URL("../../site/pages/licenses/adobe-advertising.txt", import.meta.url);

function release(product: string, printedDay: string, url: string, paragraphs: string[]): Candidate | null {
  const date = readPublicationDate(printedDay, "+00:00");
  if (!date.publishedAt || !date.publicationTime || date.publishedAt.getTime() > Date.now() || !paragraphs.length) return null;
  const bodyText = paragraphs.join("\n\n").slice(0, 5000);
  const subject = paragraphs[0]!.split(/(?<=[.!?])\s+/)[0]!.replace(/[.:;]$/, "");
  const headline = subject.length > 135 ? `${subject.slice(0, 132).replace(/\s+\S*$/, "")}…` : subject;
  return { url, title: `${product} · ${headline}`, bodyText, bodyStatus: "ok", excerpt: paragraphs[0]!.slice(0, 500), ...date };
}

export function googleSearchReleases(html: string): Candidate[] {
  const $ = load(html);
  const grant = $(`a[href="${ccBy}"]`).toArray().some(link => /content of this page is licensed/i.test($(link).parent().text()));
  if (!grant) throw new Error("Google 商品搜索更新页未显示已复核的内容许可");
  const dates = $("section.releases > h2[id]");
  if (!dates.length) throw new Error("Google 商品搜索更新页缺少带日期的公告");
  const items: Candidate[] = [];
  for (const el of dates) {
    const heading = $(el);
    const day = collapseWhitespace(heading.text());
    if (!/^[A-Za-z]+ \d{1,2}, \d{4}$/.test(day)) continue;
    const url = new URL(googleCommerceNotes);
    url.hash = heading.attr("id")!;
    const section = heading.nextUntil("h2", ".devsite-release-note");
    if (/©|all rights reserved|reproduced (?:with|by) permission/i.test(section.text())
        || section.find('a[rel~="license"]').toArray().some(link => $(link).attr("href") !== ccBy)) continue;
    section.find("script,style,pre,figure").remove();
    const notes = section.find("p").toArray()
      .map(p => collapseWhitespace($(p).text())).filter(Boolean);
    const item = release("Google AI Commerce Search", day, url.href, notes);
    if (item) items.push(item);
  }
  return items;
}

const adTechnology = /\b(?:AI Max|ChatGPT Ads|Performance Max|machine learning|generative AI|campaign budget recommendations|automated bidding)\b/i;

export function adobeAdReleases(raw: string): Candidate[] {
  // Work from the expressly licensed documentation file. Its dated rows include feature status and conditions.
  const start = raw.indexOf("| Date | Feature | Description | For More Information |");
  if (start < 0) throw new Error("Adobe 广告更新文件缺少已核对的版本表");
  const table = raw.slice(start).split(/\r?\n(?!\|)/, 1)[0]!.replace(/\[!(?:DNL|UICONTROL)\s+([^\]]+)\]/g, "$1");
  const $ = load(marked.parse(table, { async: false }));
  const groups = new Map<string, string[]>();
  let day = "";
  for (const row of $("table > tbody > tr")) {
    const cells = $(row).children("td");
    const printed = collapseWhitespace(cells.eq(0).text());
    if (printed) day = /^\d{1,2} [A-Za-z]+ \d{4}$/.test(printed) ? printed : "";
    const cell = cells.eq(2);
    cell.find("br").replaceWith(" ");
    cell.find("li").prepend(" ").append(" ");
    const copy = collapseWhitespace(cell.text());
    if (!day || !adTechnology.test(copy)) continue;
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day)!.push(copy);
  }
  const items: Candidate[] = [];
  for (const [date, texts] of groups) {
    // The printed date is a stable link target via a text fragment. Lines in the Markdown move when a new row is added.
    const url = `${adobePublicPage}#:~:text=${encodeURIComponent(date)}`;
    const item = release("Adobe Advertising", date, url, texts);
    if (item) {
      // Google and OpenAI are supported ad networks. The publisher and the interface changing here belong to Adobe.
      item.bodyText = "Adobe Advertising — What's new in Search, Social, & Commerce\nProduct: Adobe Advertising Search, Social, & Commerce.\n\n" + item.bodyText;
      items.push(item);
    }
  }
  return items;
}

export function adobePaymentReleases(raw: string): Candidate[] {
  const versions = [...raw.matchAll(/^## (v\d+\.\d+\.\d+)\s*$/gm)];
  if (!versions.length) throw new Error("Adobe 支付服务文档缺少已核对的版本章节");
  const items: Candidate[] = [];
  for (const [index, heading] of versions.entries()) {
    const section = raw.slice(heading.index + heading[0].length, versions[index + 1]?.index ?? raw.length);
    const day = /^_([A-Za-z]+ \d{1,2}, \d{4})_\s*$/m.exec(section)?.[1];
    if (!day || /©|all rights reserved|reproduced (?:with|by) permission/i.test(section)) continue;
    const text = section.replace(/\[!(?:DNL|UICONTROL)\s+([^\]]+)\]/g, "$1")
      .replace(/\[!BADGE\s+([^\]]+)\]\{[^}]*\}/g, "$1");
    const $ = load(marked.parse(text, {async:false}));
    $("script,style,pre,figure,img").remove();
    const paragraphs = $("p").toArray().map(p => collapseWhitespace($(p).text())).filter(Boolean);
    const supported = paragraphs.find(p => /^Supported Adobe Commerce versions\b/.test(p));
    const notes = paragraphs.filter(p => p !== day && p !== supported);
    // A product version, not the page's modification timestamp, identifies this update.
    const version = heading[1]!;
    const candidate = release(`Adobe Commerce Payment Services ${version}`, day,
      `${adobePaymentsPage}#${version.replaceAll(".", "")}`, notes);
    if (!candidate) continue;
    candidate.bodyText = `Product: Adobe Commerce Payment Services ${version}.\n${supported ? supported + "\n" : ""}\n${candidate.bodyText}`;
    items.push(candidate);
  }
  return items;
}

function adobeVipExportScope(raw: string) {
  const guide = load(marked.parse(raw, {async: false}));
  const scope = guide("h2").filter((_, el) => collapseWhitespace(guide(el).text()) === "Scope and access").first();
  const paragraphs = scope.nextUntil("h2,h3", "p").toArray().map(el => collapseWhitespace(guide(el).text()));
  const access = paragraphs.find(line => /^Partner identity is determined by authentication.*Partners can view only reports of their own resellers\./i.test(line));
  const levels = paragraphs.find(line => /^Set scope\.level to partner.*or set it to reseller.*Invalid reseller IDs.*contribute no rows\./i.test(line));
  if (collapseWhitespace(guide("h1").first().text()) !== "Data exports" || !access || !levels
      || /©|all rights reserved|reproduced (?:with|by) permission/i.test(`${access} ${levels}`) || scope.nextUntil("h2,h3").find('a[rel~="license"]').length) {
    throw new Error("Adobe VIP Marketplace 报表指南缺少已核对的授权或导出范围");
  }
  return [access, levels];
}

export function adobeVipReleases(raw: string, recommendations: string, exportsGuide: string): Candidate[] {
  const $ = load(marked.parse(raw, {async:false}));
  if ($("h1").first().text().trim() !== "Release notes" || !$("p").toArray().some(el => /only features that are currently available in production/.test($(el).text()))) {
    throw new Error("Adobe VIP Marketplace 更新文件缺少已核对的正式发布说明");
  }
  const groups = new Map<string, string[]>();
  const exports: Candidate[] = [];
  const context = "Adobe VIP Marketplace production release notes for participating Adobe resellers and distribution partners.";
  for (const element of $("h2")) {
    const heading = $(element);
    const title = collapseWhitespace(heading.text());
    if (/^(?:the bridge$|ai kit$|api changes$|sandbox changes$|upcoming releases$)/i.test(title)) break;
    const date = heading.next("h3");
    const day = collapseWhitespace(date.text());
    if (!/^[A-Za-z]+ \d{1,2}, \d{4}$/.test(day)) continue;
    const section = date.nextUntil("h2,h3").not("script,style,pre,figure,img");
    section.find("script,style,pre,figure,img").remove();
    section.find("br").replaceWith(" ");
    section.find("td,th,li").prepend(" ").append(" ");
    const permitted = section.toArray().map(el => collapseWhitespace($(el).text())).filter(Boolean);
    if (/©|all rights reserved|reproduced (?:with|by) permission/i.test(permitted.join(" ")) || section.find('a[rel~="license"]').length) continue;
    // The benefits paragraph describes opportunities outside the production guide's current scope.
    let benefits = false;
    const copy: string[] = [];
    for (const el of section) {
      const block = $(el);
      const value = collapseWhitespace(block.text());
      if (value && block.is("p") && collapseWhitespace(block.children("strong").text()) === value) {
        benefits = /^why it matters[?:]?$/i.test(value);
      }
      if (value && !benefits) copy.push(value);
    }
    if (!/\b(?:propensity|recommendations?|marketplace assistant|AI kit)\b/i.test([title, ...copy.slice(0, 1)].join(" "))) continue;
    if (title === "Data exports" && /\bchurn propensity dataset\b/i.test(copy[0] ?? "") && copy.some(line => line.includes("POST /v3/reports"))) {
      const item = release("Adobe VIP Marketplace", day, `${adobeVipPage}#data-exports`, [title, ...copy]);
      if (item) {
        const material = [context, ...adobeVipExportScope(exportsGuide), title, day, ...copy].join("\n\n");
        if (material.length > 5000) throw new Error("Adobe VIP Marketplace 报表材料超出已核对范围");
        item.bodyText = material;
        item.excerpt = copy[0]!.slice(0, 500);
        exports.push(item);
      }
    }
    // Preserve the published dated note and the original material cited by its prior reviews.
    const entries = groups.get(day) ?? [];
    entries.push(title, ...copy);
    groups.set(day, entries);
  }
  const releases = [...groups].flatMap(([day, paragraphs]) => {
    const material = [context];
    if (/\bchurn propensity\b/i.test(paragraphs.join(" "))) {
      const guide = load(marked.parse(recommendations, {async:false}));
      const applicability = ["Propensity types", "Probability ratings"].map(label => {
        const heading = guide("h3").filter((_, el) => collapseWhitespace(guide(el).text()) === label).first();
        return heading.nextUntil("h2,h3", "p").toArray().map(el => collapseWhitespace(guide(el).text()))
          .find(text => /^Note: Currently, .+\bsupported\.$/i.test(text));
      }).filter((note): note is string => !!note);
      if (applicability.length !== 2) throw new Error("Adobe VIP Marketplace 文档缺少生产环境的流失信号适用说明");
      material.push("Production scope from Adobe's Manage Recommendations guide:", ...applicability);
    }
    material.push(...paragraphs);
    if (material.join("\n\n").length > 5000) throw new Error("Adobe VIP Marketplace 单日材料超出已核对范围");
    const item = release("Adobe VIP Marketplace", day, `${adobeVipPage}#:~:text=${encodeURIComponent(day)}`, paragraphs);
    if (!item) return [];
    item.bodyText = material.join("\n\n");
    item.excerpt = paragraphs.slice(0, 2).join(" · ").slice(0, 500);
    return [item];
  });
  return [...releases, ...exports];
}

const sellerSheetSubjects = {
  "ads-data": "亚马逊广告报表数据口径",
  "ads-analysis": "亚马逊 Marketing Cloud 广告分析",
  "listing-health": "亚马逊商品状态诊断",
  "starter-queries": "亚马逊商家 AI 初始查询",
};

export function sellerSheetReleases(raw: string, guide: string): Candidate[] {
  const readme = load(marked.parse(guide, { async: false }));
  const scope = readme("h2").filter((_, el) => readme(el).text().trim() === "Prerequisites").first().nextUntil("h2");
  const required = scope.find("li strong").toArray().map(el => collapseWhitespace(readme(el).text()));
  const ads = scope.filter("p").find("strong").toArray().map(el => collapseWhitespace(readme(el).text()))
    .find(text => /^Amazon Advertising profile access\b/i.test(text));
  const account = required.find(text => /\bSellerSheet account\b/i.test(text));
  const store = required.find(text => /\bAmazon store connected\b/i.test(text));
  const mcp = required.find(text => /\bSellerSheet MCP server connected\b/i.test(text));
  if (!account || !store || !mcp || !ads || !/sign in via OAuth\b/i.test(scope.text())) {
    throw new Error("SellerSheet 文档缺少已核对的账号、店铺、助手或广告适用条件");
  }

  const $ = load(marked.parse(raw, { async: false }));
  const releases = $("h2").toArray().flatMap(el => {
    const heading = collapseWhitespace($(el).text());
    const match = /^\[(\d+\.\d+\.\d+)\] — (\d{4}-\d{2}-\d{2})$/.exec(heading);
    return match ? [{ el, version: match[1]!, day: match[2]! }] : [];
  });
  if (!releases.length || $("h1").first().text().trim() !== "Changelog" || !$("h1").first().next("p").text().includes("SellerSheet Skills")) {
    throw new Error("SellerSheet 文档缺少正式版本与发布日");
  }

  const groups = new Map<string, { subject: keyof typeof sellerSheetSubjects; day: string; origin: string; notes: string[] }>();
  for (const { el, version, day } of releases) {
    if (Date.parse(`${day}T00:00:00Z`) > Date.now()) continue;
    for (const subsection of $(el).nextUntil("h2", "h3")) {
      const label = collapseWhitespace($(subsection).text());
      const details = $(subsection).nextUntil("h2,h3").not("script,style,pre,figure,img");
      if (/©|all rights reserved|reproduced (?:with|by) permission/i.test(`${label} ${details.text()}`) || details.find('a[rel~="license"]').length) continue;
      details.find("script,style,pre,figure,img").remove();
      let subject: keyof typeof sellerSheetSubjects;
      if (/^(?:ads-v3-archive\b|ads performance\b|amazon marketing stream tables\b|report-data: (?:superseded_by_stream|.*Marketing Stream caveats)\b)/i.test(label)) subject = "ads-data";
      else if (/^amazon[- ]ads: Amazon Marketing Cloud\b/i.test(label)) subject = "ads-analysis";
      else if (/^listing-health\b/i.test(label) || /^report-data$/i.test(label) && /\bsp_listing_events\b/.test(details.text())) subject = "listing-health";
      else if (/^ChatGPT and Codex: starter prompts\b/i.test(label)) subject = "starter-queries";
      else continue;
      const paragraphs = details.filter("p").add(details.filter("ul,ol").find("li")).toArray()
        .map(block => collapseWhitespace($(block).text())).filter(Boolean);
      if (!paragraphs.length) continue;
      const key = `${day}/${subject}`;
      const group = groups.get(key) ?? { subject, day, origin: version, notes: [] };
      // The changelog is newest-first. Anchor to the first release of a same-day change.
      group.origin = version;
      group.notes.push(`SellerSheet Skills ${version} — ${label}`, ...paragraphs);
      groups.set(key, group);
    }
  }

  return [...groups.values()].flatMap(({subject, day, origin, notes}) => {
    const prerequisites = `Prerequisites: ${account}; ${store}; ${mcp.replace(/\.$/, "")}. Sign in via OAuth.`;
    const applicability = "Only applies to SellerSheet Skills and its connected SellerSheet workspace. The changelog does not announce Amazon marketplace rules.";
    const material = [applicability, prerequisites];
    if (subject === "ads-data" || subject === "ads-analysis") material.push(`SellerSheet Ads dashboard data requires ${ads}.`);
    material.push(...notes);
    if (material.join("\n\n").length > 5000) throw new Error("SellerSheet 单项版本变更超出已核对的材料范围");
    const fragment = encodeURIComponent(`[${origin}] — ${day}`);
    const item = release("SellerSheet Skills", day, `${sellerSheetPage}#${subject}:~:text=${fragment}`, material);
    if (!item) return [];
    item.title = `SellerSheet Skills · ${sellerSheetSubjects[subject]}`;
    item.excerpt = notes.slice(0, 2).join(" · ").slice(0, 500);
    return [item];
  }).slice(0, 8);
}

async function readText(url: string) {
  const response = await guardedFetch(url, { redirectPolicy: "same-origin", maxBytes: 2_000_000, timeoutMs: 15_000 });
  return requireOk(response, "电商工具官方更新").text();
}

async function readWooCommerceRelease(): Promise<Candidate[]> {
  const stable = JSON.parse(await readText(woocommerceDirectory)) as { version?: unknown; download_link?: unknown } | null;
  const version = stable?.version;
  if (typeof version !== "string" || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version)
      || stable?.download_link !== `https://downloads.wordpress.org/plugin/woocommerce.${version}.zip`) {
    throw new Error("WordPress 官方目录未返回可核对的 WooCommerce 稳定版本");
  }
  const tag = `${woocommerceTaggedFiles}${version}/`;
  const expected = await readFile(woocommerceNoticeFile, "utf8");
  if ((await readText(tag + "license.txt")).trim() !== expected.trim()) throw new Error("WooCommerce 稳定版使用条款有变，须重新核对");
  // The official plugin repository requests a crawl delay between reads on that host.
  await delay(3000);
  const url = tag + "readme.txt";
  const raw = (await readText(url)).replaceAll("\r\n", "\n");
  const changelog = raw.split(/^== Changelog ==[ \t]*$/m)[1]?.split(/^== .+ ==[ \t]*$/m, 1)[0];
  const header = raw.split(/^== .+ ==[ \t]*$/m, 1)[0]!;
  if (!/^=== WooCommerce ===$/m.test(header) || !/^License: GPLv3$/m.test(header)
      || !header.split("\n").includes(`License URI: ${woocommerceCredit.licenseUrl}`)) {
    throw new Error("WooCommerce 稳定版使用条款有变，须重新核对");
  }
  const sections = [...(changelog ?? "").matchAll(/^= (\S+) (\S+) =[ \t]*$/gm)];
  const published = sections.filter(section => section[1] === version);
  const heading = published[0];
  const day = heading?.[2];
  if (!changelog || published.length !== 1 || !heading || !day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !readPublicationDate(day, "+00:00").publishedAt) {
    throw new Error("WooCommerce 稳定版缺少唯一可核对的原刊日");
  }
  const body = changelog.slice(heading.index + heading[0].length, sections[sections.indexOf(heading) + 1]?.index);
  if (/©|all rights reserved|reproduced (?:with|by) permission/i.test(body)) return [];
  const merchantChange = /\b(?:classic checkout|block checkout|checkout blocks?|coupon(?:s| settings| codes)|order detail templates?|shipping zones|tax rates)\b/i;
  const notes = body.split("\n").filter(line => /^\* (?:Add|Enhancement|Tweak|Fix) - /.test(line) && merchantChange.test(line))
    .map(line => line.slice(2).trim());
  const candidate = release(`WooCommerce ${version}`, day, url, notes);
  return candidate ? [candidate] : [];
}

export function bagistoReleases(raw: string): Candidate[] {
  const $ = load(marked.parse(raw, { async: false }));
  const headings = $("h2");
  if (!headings.length || !/^CHANGELOG for v\d+/i.test($("h1").first().text())) throw new Error("Bagisto 文档缺少已核对的版本记录");
  const items: Candidate[] = [];
  for (const heading of headings) {
    const printed = collapseWhitespace($(heading).text());
    const version = /^(v\d+\.\d+\.\d+) \((\d{1,2})(?:st|nd|rd|th) of ([A-Za-z]+) (\d{4})\) - Release$/.exec(printed);
    if (!version) continue;
    const section = $(heading).nextUntil("h2");
    if (/©|all rights reserved|reproduced (?:with|by) permission/i.test(section.text()) || section.find('a[rel~="license"]').length) continue;
    section.find("script,style,pre,figure,img").remove();
    const paragraphs = section.find("li").toArray().map(el => collapseWhitespace($(el).text())).filter(Boolean);
    const item = release(`Bagisto ${version[1]}`, `${version[3]} ${version[2]}, ${version[4]}`, `${bagistoReleasePage}#:~:text=${version[1]}`, paragraphs);
    if (!item) continue;
    // Keep the full version's conditions, including AI changes after framework migration notes.
    const bodyText = paragraphs.join("\n\n");
    if (bodyText.length > 20_000) throw new Error("Bagisto 单个版本超出已核对的材料范围");
    item.title = `Bagisto ${version[1]} · 官方版本更新`;
    item.bodyText = `Product: Bagisto ${version[1]}. Official released changelog; features apply to this version.\n\n${bodyText}`;
    items.push(item);
  }
  return items;
}

export function shopwareReleases(indexHtml: string, raw: string): Candidate[] {
  const index = load(indexHtml);
  const notes = load(marked.parse(raw, { async: false }));
  const versions = new Map(notes("h1").toArray().map(el => [collapseWhitespace(notes(el).text()), el]));
  const items = new Map<string, Candidate>();
  let releasedVersions = 0;
  for (const section of index("section")) {
    const links = [...new Set(index(section).find('a[href^="/shopware/shopware/releases/tag/"]')
      .toArray().map(el => index(el).attr("href")!))];
    if (links.length !== 1) continue;
    const version = /^\/shopware\/shopware\/releases\/tag\/v(6\.7\.\d+\.\d+)$/.exec(links[0]!)?.[1];
    if (!version || index(section).find(".Label").toArray().some(el => /pre-release/i.test(index(el).text()))) continue;
    // The adjacent commit's verification time is not the release's publication time.
    const times = index(section).find("relative-time").toArray()
      .filter(el => /\breleased this\b/.test(index(el).parent().text()));
    const printed = times.length === 1 ? index(times[0]).attr("datetime") : undefined;
    if (!printed || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(printed)) throw new Error("Shopware 正式版本缺少已核对的发布时间");
    const date = readPublicationDate(printed, "+00:00");
    if (!date.publishedAt || !date.publicationTime || date.publishedAt.getTime() > Date.now()) continue;
    const heading = versions.get(version);
    // Some security-only releases have no entry in this version document; upcoming headings never match.
    if (!heading) continue;
    releasedVersions++;
    const body = notes(heading).nextUntil("h1");
    if (/©|all rights reserved|reproduced (?:with|by) permission/i.test(body.text()) || body.find('a[rel~="license"]').length) continue;
    const paragraphs: string[] = [];
    let context = "";
    for (const topic of body.filter("h2,h3")) {
      const title = collapseWhitespace(notes(topic).text());
      if (notes(topic).is("h2")) { context = title; continue; }
      if (!/\b(?:MCP|agentic)\b/i.test(title)) continue;
      const content = notes(topic).nextUntil("h1,h2,h3").not("script,style,pre,figure,img");
      content.find("script,style,pre,figure,img").remove();
      content.find("br").replaceWith(" ");
      content.find("li,td,th").prepend(" ").append(" ");
      const text = content.toArray().map(el => collapseWhitespace(notes(el).text())).filter(Boolean).join("\n\n");
      if (text) paragraphs.push(`${context}\n${title}\n\n${text}`.trim());
    }
    if (!paragraphs.length) continue;
    const bodyText = `Shopware v${version}. Text from MCP and agentic commerce subsections of the official released version documentation; code examples, images and other release changes are omitted. Availability and prerequisites are stated in each subsection.\n\n${paragraphs.join("\n\n")}`;
    if (bodyText.length > 30_000) throw new Error("Shopware 单个版本超出已核对的材料范围");
    const url = new URL(links[0]!, shopwareReleasesPage).href;
    items.set(url, { url, title: `Shopware v${version} · AI 接入变更（官方版本节选）`,
      bodyText, bodyStatus: "ok", excerpt: paragraphs[0]!.slice(0, 500), ...date });
  }
  if (!releasedVersions) throw new Error("Shopware 发布目录缺少已核对的 6.7 正式版本");
  return [...items.values()];
}

export async function vercelShopReleases(indexHtml: string, expectedLicense: string, fetchText = readText): Promise<Candidate[]> {
  if (!expectedLicense.trim()) throw new Error("Vercel Shop 缺少已核对的文档使用条款");
  const $ = load(indexHtml);
  const releases = new Map<string, Date>();
  // The public index supplies published dates and tag identifiers only.
  $(".markdown-body").remove();
  for (const section of $("section")) {
    if ($(section).find(".Label").toArray().some(el => /pre-release/i.test($(el).text()))) continue;
    const links = $(section).find('a[href^="/vercel/shop/releases/tag/"]').toArray();
    const tags = new Set(links.map(el => /^\/vercel\/shop\/releases\/tag\/template(?:@|%40)(\d{4}\.(?:0[1-9]|1[0-2])\.\d+)$/
      .exec($(el).attr("href") ?? "")?.[1]).filter((value): value is string => !!value));
    const [version] = tags;
    if (!version || tags.size !== 1) continue;
    const times = $(section).find("relative-time").toArray().filter(el => /\breleased this\b/.test($(el).parent().text()));
    const printed = times.length === 1 ? $(times[0]).attr("datetime") : undefined;
    const date = printed && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(printed) ? readPublicationDate(printed, "+00:00").publishedAt : null;
    if (!date) throw new Error("Vercel Shop 正式版本缺少已核对的发布时间");
    if (+date > Date.now()) continue;
    const earlier = releases.get(version);
    if (earlier && +earlier !== +date) throw new Error("Vercel Shop 同一版本有不一致的发布时间");
    releases.set(version, date);
  }
  if (releases.size < 2) throw new Error("Vercel Shop 发布目录缺少可对照的正式版本");
  const candidates = [...releases].sort((a, b) => +b[1] - +a[1]).slice(0, 3);
  const files = await Promise.all(candidates.map(async ([version, publishedAt]) => {
    const root = `https://raw.githubusercontent.com/vercel/shop/template%40${version}/`;
    if ((await fetchText(root + "LICENSE")).trim() !== expectedLicense.trim()) throw new Error("Vercel Shop 文档使用条款有变，须重新核对");
    const metadata = JSON.parse(await fetchText(root + "package.json"));
    if (metadata?.name !== "vercel-shop" || metadata.version !== version) throw new Error("Vercel Shop 发布标记与该版本仓库文件不一致");
    const eveVersion = metadata.dependencies?.eve;
    const eve = typeof eveVersion === "string" && /^\d+\.\d+\.\d+$/.test(eveVersion) ? eveVersion : null;
    return { version, publishedAt, root, eve };
  }));
  const items: Candidate[] = [];
  for (const [index, current] of files.slice(0, -1).entries()) {
    const previous = files[index + 1]!;
    // Only clearly different major/minor Agent engine versions yield a reportable event.
    if (+previous.publishedAt >= +current.publishedAt || current.version.localeCompare(previous.version, "en", {numeric:true}) <= 0
        || !current.eve || !previous.eve || current.eve.split(".").slice(0, 2).join(".") === previous.eve.split(".").slice(0, 2).join(".")) continue;
    const $ = load(marked.parse(await fetchText(current.root + "README.md"), {async: false}));
    $("script,style,pre,figure,img").remove();
    const feature = $("li").toArray().map(el => collapseWhitespace($(el).text())).filter(line => /^Shop Agent\b.*\b(?:product discovery|cart updates)\b/i.test(line));
    const scope = $("p").toArray().map(el => collapseWhitespace($(el).text())).filter(line => /^Shop Agent is disabled by default\./.test(line));
    if (feature.length !== 1 || scope.length !== 1 || feature[0]!.length + scope[0]!.length > 900
        || /©|all rights reserved|reproduced (?:with|by) permission/i.test([...feature, ...scope].join(" "))) {
      throw new Error("Vercel Shop 同版本文件缺少已核对的 Shop Agent 功能和启用条件");
    }
    const change = `Vercel Shop Shopify storefront template ${current.version} specifies Eve ${current.eve} for Shop Agent. The preceding stable template ${previous.version} specifies Eve ${previous.eve}.`;
    const bodyText = [change, "Existing optional Shop Agent — from the tagged README:", ...feature, ...scope].join("\n\n");
    items.push({ url: `${vercelShopReleasesPage}/tag/template@${current.version}`,
      title: `Vercel Shop ${current.version} · AI 导购运行版本变更`, bodyText, bodyStatus: "ok",
      excerpt: [change, ...scope].join(" ").slice(0, 500), publishedAt: current.publishedAt, publicationTime: current.publishedAt.toISOString() });
  }
  return items;
}

export async function readCommerceAiReleases(source: SourceRow): Promise<Candidate[]> {
  if (source.config.url === googleCommerceNotes) return googleSearchReleases(await readText(googleCommerceNotes));
  if (source.config.url === adobeVipNotes) {
    const expected = await readFile(adobeVipNoticeFile, "utf8");
    const notices = await Promise.all([readText(adobeVipDocs + "COPYRIGHT"), readText(adobeVipDocs + "LICENSE")]);
    if (notices.map(text => text.trim()).join("\n\n") !== expected.trim()) throw new Error("Adobe VIP Marketplace 文档使用条款有变，须重新核对");
    const [notes, recommendations, exportsGuide] = await Promise.all([readText(adobeVipNotes), readText(adobeVipRecommendations), readText(adobeVipDataExports)]);
    return adobeVipReleases(notes, recommendations, exportsGuide);
  }
  if (source.config.url === sellerSheetNotes) {
    const expected = await readFile(sellerSheetNoticeFile, "utf8");
    const notices = await Promise.all([readText(sellerSheetDocs + "NOTICE"), readText(sellerSheetDocs + "LICENSE")]);
    if (notices.map(text => text.trim()).join("\n\n") !== expected.trim()) throw new Error("SellerSheet 文档使用条款有变，须重新核对");
    const [notes, guide] = await Promise.all([readText(sellerSheetNotes), readText(sellerSheetDocs + "README.md")]);
    return sellerSheetReleases(notes, guide);
  }
  if (source.config.url === vercelShopReleasesPage) {
    return vercelShopReleases(await readText(vercelShopReleasesPage), await readFile(vercelShopNoticeFile, "utf8"));
  }
  if (source.config.url === woocommerceDirectory) return readWooCommerceRelease();
  if (source.config.url === shopwareReleasesPage) {
    const expected = await readFile(shopwareNoticeFile, "utf8");
    if ((await readText(shopwareLicense)).trim() !== expected.trim()) throw new Error("Shopware 文档使用条款有变，须重新核对");
    return shopwareReleases(await readText(shopwareReleasesPage), await readText(shopwareNotes));
  }
  if (source.config.url === bagistoNotes) {
    const expected = await readFile(bagistoNoticeFile, "utf8");
    if ((await readText(bagistoLicense)).trim() !== expected.trim()) throw new Error("Bagisto 文档使用条款有变，须重新核对");
    return bagistoReleases(await readText(bagistoNotes));
  }
  const payments = source.config.url === adobePaymentsNotes;
  if (!payments && source.config.url !== adobeAdvertisingNotes) throw new Error("未登记的电商工具发布地址");
  const expected = await readFile(adobeNoticeFile, "utf8");
  if ((await readText(payments ? adobeCommerceLicense : adobeAdvertisingLicense)).trim() !== expected.trim()) throw new Error("Adobe 文档使用条款有变，须重新核对");
  return payments ? adobePaymentReleases(await readText(adobePaymentsNotes)) : adobeAdReleases(await readText(adobeAdvertisingNotes));
}
