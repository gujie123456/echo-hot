import { requireOk } from "@aihot/backend/lib/http-fetch";
import { fetchListing } from "@aihot/backend/sources/listing-fetch";
import type { Candidate } from "@aihot/backend/sources/types";
import { load } from "cheerio";
import { beijingIso } from "@aihot/contracts/time";
import { collapseWhitespace, truncate } from "@aihot/backend/lib/text";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import type { Feed, ReaderItem } from "./read.ts";

// Public directory and article pages, checked 2026-11-22. robots.txt allows these
// paths; the AUP (https://ai-help.mabangerp.com/1537) grants no redistribution
// licence. Personal references only, never registered in the public source catalog.
export const mabangUpdates: Feed = {
  source: "马帮 ERP", name: "马帮 ERP · 商家 AI 产品动态", tier: "T1", kind: "html",
  category: "ai-commerce", market: "cross_border",
  sourcePage: "https://www.mabangerp.com/article.htm", feedUrl: "https://www.mabangerp.com/article.htm",
};

const bigcommerceChangelog = "https://docs.bigcommerce.com/developer/changelog";
export const bigcommerceUpdates: Feed = {
  source: "BigCommerce", name: "BigCommerce · 商家 AI 更新", tier: "T1", kind: "html",
  market: "cross_border", category: "ai-commerce", sourcePage: bigcommerceChangelog, feedUrl: bigcommerceChangelog,
};

// Publisher directories and advertised subscriptions. Keep only the preview
// and original link in the private reader.
export const merchantFeeds: Feed[] = [
  mabangUpdates,
  bigcommerceUpdates,
  {
    source: "Algolia", name: "Algolia · 商城搜索与商品陈列 AI", tier: "T1", kind: "rss",
    market: "cross_border", category: "ai-commerce",
    sourcePage: "https://changelog.algolia.com/", feedUrl: "https://changelog.algolia.com/rss.xml",
    titleIncludes: ["AI Assist", "Assist suggestions", "Dynamic Re-Ranking"],
  },
  {
    source: "Google Meridian", name: "Google Meridian · 广告预算测算工具", tier: "T1", kind: "rss",
    market: "cross_border", category: "operations-growth",
    sourcePage: "https://github.com/google/meridian/blob/main/CHANGELOG.md",
    feedUrl: "https://pypi.org/rss/project/google-meridian/releases.xml",
  },
  {
    source: "Gorgias", name: "Gorgias · 电商客服 AI 更新", tier: "T1", kind: "rss",
    market: "cross_border", category: "ai-commerce",
    sourcePage: "https://updates.gorgias.com/", feedUrl: "https://updates.gorgias.com/feed.rss",
    titleIncludes: ["AI Agent", "Gaia", "Claude and ChatGPT", "AI Coverage"],
  },
  {
    source: "Shopify", name: "Shopify · 结账、履约与商家 AI 工具", tier: "T1", kind: "rss",
    market: "cross_border", category: "digital-commerce", sourcePage: "https://shopify.dev/changelog",
    feedUrl: "https://shopify.dev/changelog/feed.xml",
    titleIncludes: ["Sidekick", "AI Toolkit", " UCP", "store credit", "Store credit", "Order routing", "Shop Campaigns", "Agentic"],
  },
  {
    source: "AWS", name: "AWS · 零售 AI 落地案例", tier: "T1", kind: "rss",
    market: "cross_border", category: "ai-commerce",
    sourcePage: "https://aws.amazon.com/blogs/industries/category/industries/retail/",
    feedUrl: "https://aws.amazon.com/blogs/industries/category/industries/retail/feed/",
    titleIncludes: ["Shopping Assistant", "Retail Marketing", "Pricing Solution", "Food Label", "Sales Coaching", "retail AI", "Retail AI", "Generative AI", "generative AI", "agentic commerce", "Agentic Commerce"],
  },
  {
    source: "Stripe", name: "Stripe · 商户支付与经营分析", tier: "T1", kind: "rss",
    market: "cross_border", sourcePage: "https://stripe.com/blog", feedUrl: "https://stripe.com/blog/feed.rss",
    titleIncludes: ["Stripe data", "checkout", "Checkout", "commerce", "Commerce", "payment method", "fraud", "Payouts"],
  },
  {
    source: "Retail Dive", name: "Retail Dive · 零售 AI 与线上经营", tier: "T2", kind: "rss",
    market: "cross_border", sourcePage: "https://www.retaildive.com/", feedUrl: "https://www.retaildive.com/feeds/news/",
    titleIncludes: [" AI ", "Sparky", "Alexa for Shopping", "e-commerce", "ecommerce", "online shopping", "marketplace"],
  },
  {
    source: "亚马逊", name: "亚马逊 · AI 购物与卖家工具", tier: "T1", kind: "rss",
    market: "cross_border", category: "ai-commerce",
    sourcePage: "https://www.aboutamazon.com/news/retail", feedUrl: "https://www.aboutamazon.com/rss/feed.rss",
    titleIncludes: ["Alexa for Shopping", "Shop Direct", "Seller Assistant", "AI shopping", "AI-powered shopping", "agentic commerce"],
  },
  {
    source: "Google Shopping", name: "Google Shopping · AI 购物", tier: "T1", kind: "rss",
    market: "cross_border", category: "ai-commerce",
    sourcePage: "https://blog.google/products-and-platforms/products/shopping/",
    feedUrl: "https://blog.google/products-and-platforms/products/shopping/rss/",
    titleIncludes: ["AI", "Gemini", "agentic", "intelligent", "Universal Cart"],
  },
  {
    source: "SHOPLINE", name: "SHOPLINE · 商户产品更新（繁体中文）", tier: "T1",
    kind: "rss", category: "digital-commerce", market: "cross_border",
    sourcePage: "https://product-updates.shoplineapp.com/",
    feedUrl: "https://product-updates.shoplineapp.com/feed.xml",
  },
  {
    source: "eBay", name: "eBay · 公司与市场动态", tier: "T1",
    kind: "rss", category: "industry", market: "cross_border",
    sourcePage: "https://www.ebayinc.com/stories/press-room/",
    feedUrl: "https://www.ebayinc.com/stories/news/rss/",
  },
  {
    source: "WooCommerce", name: "WooCommerce · 独立站商家经营", tier: "T1",
    kind: "rss", market: "cross_border",
    sourcePage: "https://woocommerce.com/blog/",
    feedUrl: "https://woocommerce.com/blog/feed/",
  },
  {
    source: "WooCommerce", name: "WooCommerce · 商城版本与支付维护", tier: "T1",
    kind: "rss", category: "digital-commerce", market: "cross_border",
    sourcePage: "https://developer.woocommerce.com/",
    feedUrl: "https://developer.woocommerce.com/feed/",
    titleIncludes: ["Security", "security", "WooPayments", "Release notes", "release notes"],
  },
];

export function bigcommerceChanges(html: string, now = new Date()): ReaderItem[] {
  const $ = load(html);
  const issues = $("article.fern-changelog-content");
  if (!issues.length) throw new Error("BigCommerce 更新目录未返回刊期");
  const items = new Map<string, ReaderItem>();
  let datedCount = 0;
  for (const entry of issues.toArray()) {
    const issue = $(entry);
    const byline = issue.find("a[href^='/developer/changelog/']:not([href*='#'])").first();
    const path = byline.attr("href") ?? "";
    const match = /^\/developer\/changelog\/(\d{4})\/(\d{1,2})\/(\d{1,2})$/u.exec(path);
    if (!match || !/^[A-Z][a-z]+ \d{1,2}, \d{4}$/u.test(collapseWhitespace(byline.text()))) continue;
    const {publishedAt, publicationTime} = readPublicationDate(collapseWhitespace(byline.text()), "+08:00");
    const pathDay = [match[1], match[2]!.padStart(2, "0"), match[3]!.padStart(2, "0")].join("-");
    if (!publishedAt || publicationTime !== pathDay || +publishedAt > +now) continue;
    datedCount++;
    for (const change of issue.find(".fern-prose :is(h2[id], h3[id], details.fern-accordion-item[id])").toArray()) {
      const item = $(change);
      const fragment = item.attr("id") ?? "";
      if (!fragment.startsWith(pathDay + "-") || !/^[a-z0-9-]+$/u.test(fragment)) continue;
      const details = item.is("details");
      const title = collapseWhitespace(details ? item.children("summary").text() : item.text());
      if (!/\b(?:Shopping Agent|Brand Agent|(?:Store Management|Storefront) MCP|WebMCP|Universal Commerce Protocol|UCP)\b/iu.test(title)
          || /^(?:MCP overview|Docs|Documentation)\b/iu.test(title)) continue;
      const siblings = item.nextUntil("h2,h3");
      const body = details ? item.children("[role=region]").find("p,li") : siblings.filter("p").add(siblings.filter("ul,ol").find("li"));
      const lines = body.toArray().map(line => collapseWhitespace($(line).text())).filter(Boolean);
      // Short previews must still say who can enable a feature and who can use it.
      const qualifications = /^(?:Turn it on in the control panel|Grant access per user|Store-level control):/u;
      const excerpt = [lines[0], ...lines.slice(1).filter(line => qualifications.test(line)),
        ...lines.slice(1).filter(line => !qualifications.test(line))].filter(Boolean).join(" ");
      if (!excerpt) continue;
      const url = new URL(path + "#" + fragment, bigcommerceChangelog).href;
      items.set(url, {url, title, excerpt: truncate(excerpt, 590), publishedAt: beijingIso(publishedAt), publicationDay: pathDay});
    }
  }
  if (!datedCount) throw new Error("BigCommerce 更新目录未返回可核对的原刊日期");
  return [...items.values()];
}

export async function readBigcommerceUpdates(): Promise<ReaderItem[]> {
  const response = await fetchListing(bigcommerceChangelog, {maxBytes: 2_000_000, timeoutMs: 15_000, redirectPolicy: "same-origin"});
  return bigcommerceChanges(await requireOk(response, "BigCommerce 商家 AI 更新").text());
}

export function mabangCards(html: string): Pick<ReaderItem, "title" | "url">[] {
  const $ = load(html);
  const links = $(".center-left .swiper-container a[href]:has(h1), #runAll .ctt_article a.article_text[href]:has(h2)");
  if (!links.length) throw new Error("马帮公开目录未返回内容卡片");
  const rows = new Map<string, Pick<ReaderItem, "title" | "url">>();
  for (const el of links.toArray()) {
    const link = $(el);
    const title = collapseWhitespace(link.find("h1,h2").first().text());
    const url = URL.parse(link.attr("href") ?? "", mabangUpdates.feedUrl);
    if (!url || url.origin !== "https://www.mabangerp.com" || url.username || url.password || url.search || url.hash
        || !/^\/article\/main_contentDetails_\d+\.htm$/.test(url.pathname)) continue;
    // The general directory also carries conferences, rankings and industry reports.
    if (!/(?:马帮.*(?:AI|MCP)|Kitt\.Plus)/i.test(title) || !/发布|上线|新增|支持|更新|升级|操作|指南/.test(title)) continue;
    rows.set(url.href, {title, url: url.href});
  }
  return [...rows.values()].slice(0, 12);
}

export function mabangArticle(card: Pick<ReaderItem, "title" | "url">, html: string, now = new Date()): ReaderItem | null {
  const $ = load(html);
  const title = collapseWhitespace($(".left_content > .left-title").text());
  const stamp = collapseWhitespace($(".left_content > .left-share span").first().text());
  const date = /^\d{4}-\d{2}-\d{2}$/.test(stamp) ? readPublicationDate(stamp, "+08:00") : null;
  if (title !== card.title || !date?.publishedAt || date.publicationTime !== stamp) {
    throw new Error("马帮原文标题或原刊日期无法核对");
  }
  if (+date.publishedAt > +now) return null;
  const body = $(".left_content > .news_desc");
  body.find("script,style,img,video,iframe").remove();
  body.find("br").replaceWith("\n");
  const excerpt = collapseWhitespace(body.text());
  if (!excerpt) throw new Error("马帮原文未返回可核对的文字");
  // The 2026-11-11 release puts customer/permission limits after its long opening.
  // Reserve space for those paragraphs when clipping the short personal preview.
  const limits = body.find("p").toArray().flatMap(p => $(p).text().split(/\n+/)).map(collapseWhitespace)
    .filter(text => /种子用户|授权范围|按权限|内测|灰度|仅限|公测|受邀/.test(text)).join(" ");
  const tail = limits.length > 240 ? limits.slice(0, 239) + "…" : limits;
  const preview = excerpt.length <= 600 ? excerpt : tail
    ? excerpt.slice(0, 596 - tail.length) + "…\n" + tail : excerpt.slice(0, 599) + "…";
  return {...card, publishedAt: beijingIso(date.publishedAt), publicationDay: stamp,
    excerpt: preview};
}

async function mabangPage(url: string): Promise<string> {
  return requireOk(await fetchListing(url, {maxBytes: 500_000, timeoutMs: 12_000, redirectPolicy: "same-origin"}), "马帮公开目录或原文").text();
}

export async function readMabangUpdates(page = mabangPage, now = new Date()): Promise<ReaderItem[]> {
  const cards = mabangCards(await page(mabangUpdates.feedUrl));
  const rows: ReaderItem[] = [];
  // One bounded public-page read at a time, under the reader's existing daily cadence.
  for (const card of cards) {
    const item = mabangArticle(card, await page(card.url), now);
    if (item) rows.push(item);
  }
  return rows;
}

// The RSS description is a clipped teaser. The publisher puts rollout labels in its
// categories and a compact product note (including limits) in content:encoded.
export function algoliaReleasePreview(candidate: Candidate): string | null {
  const labels = (candidate.categories ?? []).join(" · ");
  const text = candidate.bodyText || candidate.excerpt;
  if (!text) return null;
  return labels ? labels + "\n" + text : text;
}

// PyPI gives the first installable release time, but repeats the package description on
// every version. Only a matching version of Google's own notes establishes what changed.
async function versionNotes(version: string) {
  const url = `https://raw.githubusercontent.com/google/meridian/v${version}/CHANGELOG.md`;
  return requireOk(await fetchListing(url, {maxBytes: 300_000, timeoutMs: 12_000, redirectPolicy: "same-origin"}), "Google 版本说明").text();
}

export async function meridianReleases(listed: ReaderItem[], previous: ReaderItem[], notes = versionNotes): Promise<ReaderItem[]> {
  const stable = listed.filter(item => /^\d+\.\d+\.\d+$/.test(item.title) && item.publishedAt
    && item.url === `https://pypi.org/project/google-meridian/${item.title}/`)
    .sort((a, b) => Date.parse(b.publishedAt!) - Date.parse(a.publishedAt!));
  const latest = stable[0];
  if (!latest) throw new Error("Google 安装包订阅未返回可核对的正式版本");
  // Include all stable packages published together in a 48-hour window; the older
  // versions were already available when we first subscribed.
  const recent = stable.filter(row => Date.parse(latest.publishedAt!) - Date.parse(row.publishedAt!) < 48 * 3_600_000);
  const found: ReaderItem[] = [];
  for (const release of recent) {
    const version = release.title;
    const url = `https://github.com/google/meridian/blob/v${version}/CHANGELOG.md`;
    if (previous.some(row => row.url === url && row.publishedAt === release.publishedAt)) continue;
    const sections = (await notes(version)).split(/^## /m);
    const section = sections.find(text => text.startsWith(`[${version}] - `));
    if (!section) throw new Error("Google 说明页与已发布安装包版本不一致");
    const bullets = section.split(/^\* +/m).slice(1).map(text => text.replace(/\s+/g, " ").trim());
    const budgeting = bullets.filter(line => /^fix budget optimization/i.test(line));
    const details = bullets.filter(line => /budget optimization|fixed budget|calibration overview|marketing budget/i.test(line)
      && !budgeting.includes(line)).sort((a, b) => Number(/^budget optimization/i.test(b)) - Number(/^budget optimization/i.test(a)));
    const excerpt = [...budgeting, ...details].slice(0, 2).join("\n");
    if (excerpt) found.push({ ...release, title: `Google Meridian ${version} 广告预算分析工具发布新版`, url, excerpt });
  }
  return [...found, ...previous.filter(item => !found.some(row => row.url === item.url))];
}
