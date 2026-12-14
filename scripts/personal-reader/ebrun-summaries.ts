import { load } from "cheerio";
import { STALE_ON_DISCOVERY_MS } from "@aihot/backend/content/materials";
import { guardedFetch, HttpStatusError, requireOk } from "@aihot/backend/lib/http-fetch";
import { collapseWhitespace, truncate } from "@aihot/backend/lib/text";
import { ebrunArticleId, ebrunIndex } from "./ebrun-retail.ts";
import type { Reading, ReaderItem } from "./read.ts";

const day = 86_400_000;
const maxPages = 8;
const retailName = "亿邦动力 · 未来零售 · ";
type SavedItem = ReaderItem & { publisherExcerpt?: string | null; ebrunSummaryAttemptAt?: string };
type Summary = { url?: string; excerpt?: string; attempted?: string };

function desktopUrl(raw: string, id: string) {
  const url = URL.parse(raw);
  if (!url || url.hostname !== "www.ebrun.com" || ebrunArticleId(raw) !== id) return;
  return "https://www.ebrun.com" + url.pathname;
}

function sourceExcerpt(item: SavedItem) {
  const text = collapseWhitespace((item.publisherExcerpt === undefined ? item.excerpt : item.publisherExcerpt) ?? "");
  return text && text !== collapseWhitespace(item.title) ? truncate(text, 600) : undefined;
}

async function fetchHead(url: string) {
  const res = requireOk(await guardedFetch(url, {maxBytes: 64_000, truncate: true, timeoutMs: 10_000,
    maxRedirects: 0, redirectPolicy: "same-origin"}), "亿邦文章简介");
  return res.text();
}

function pageSummary(html: string, id: string) {
  const $ = load(html);
  const head = $("head");
  if (/访问受限|访问验证|访问提示|安全验证|access denied|captcha/iu.test(head.find("title").text())) {
    throw new HttpStatusError(403, "来源未开放文章页面");
  }
  const canonical = head.find('link[rel~="canonical"]').first().attr("href");
  if (!canonical && $("script").length) {
    // A challenge can reply HTTP 200 with nothing but script. Do not process or follow it.
    const visible = $("body").clone();
    visible.find("script,style").remove();
    if (!collapseWhitespace(visible.text()) || /访问受限|验证码|完成验证|enable javascript/iu.test(visible.text())) {
      throw new HttpStatusError(403, "来源未返回可阅读的文章页面");
    }
  }
  const url = desktopUrl(canonical ?? "", id);
  if (!url) return {};
  const description = collapseWhitespace(head.find('meta[name="description"]').first().attr("content") ?? "");
  return {url, excerpt: description ? truncate(description, 600) : undefined};
}

function recent(item: ReaderItem, now: number) {
  if (!item.publishedAt || item.publicationDay || item.publicationMonth
    || !/T\d\d:\d\d.*(?:Z|[+-]\d\d:\d\d)$/i.test(item.publishedAt)) return false;
  const age = now - Date.parse(item.publishedAt);
  return age >= 0 && age <= STALE_ON_DISCOVERY_MS;
}

/** Preserve the original listing dates and statuses. Only the publisher's own ID can join two listings. */
export async function enrichEbrunRetail(retail: Reading[], otherChannels: Reading[], prior: Reading[], now = new Date(),
  fetchPage: (url: string) => Promise<string> = fetchHead): Promise<Reading[]> {
  const known = new Map<string, Summary>();
  // Keep already displayed platform excerpts stable when another source card describes the same article differently.
  const priorPlatforms = prior.filter(c => c.name.startsWith(retailName));
  for (const channel of [...retail, ...priorPlatforms, ...otherChannels, ...prior.filter(c => !c.name.startsWith(retailName))]) {
    const hub = channel.kind === "html" && channel.feedUrl === ebrunIndex;
    if (channel.source !== "亿邦动力" || channel.status !== "ok" && !channel.lastSuccessAt
      || channel.kind !== "rss" && !channel.name.startsWith(retailName) && !hub) continue;
    for (const item of channel.items as SavedItem[]) {
      const id = ebrunArticleId(item.url);
      if (!id) continue;
      const found = known.get(id) ?? {};
      found.url ??= desktopUrl(item.url, id);
      found.excerpt ??= sourceExcerpt(item);
      if (item.ebrunSummaryAttemptAt && Date.parse(item.ebrunSummaryAttemptAt) > Date.parse(found.attempted ?? "1970-01-01"))
        found.attempted = item.ebrunSummaryAttemptAt;
      known.set(id, found);
    }
  }

  const pending = new Map<string, ReaderItem>();
  const time = now.getTime();
  for (const channel of retail) {
    const success = Date.parse(channel.lastSuccessAt ?? "");
    if (channel.source !== "亿邦动力" || !channel.name.startsWith(retailName) || channel.status !== "ok"
      || !Number.isFinite(success) || success > time || time - success >= day
      || success !== Date.parse(channel.browserObservedAt ?? channel.lastAttemptAt)
      || prior.some(old => old.feedUrl === channel.feedUrl && Date.parse(old.lastSuccessAt ?? "") >= success)) continue;
    for (const item of channel.items) {
      const id = ebrunArticleId(item.url);
      if (!id || !recent(item, time) || pending.has(id) || URL.parse(item.url)?.hostname !== "m.ebrun.com") continue;
      const found = known.get(id);
      if (found?.excerpt || found?.attempted && time - Date.parse(found.attempted) < day) continue;
      pending.set(id, item);
    }
  }
  const latest = [...pending.entries()].sort(([, a], [, b]) => Date.parse(b.publishedAt!) - Date.parse(a.publishedAt!));
  for (const [id, item] of latest.slice(0, maxPages)) {
    const found = known.get(id)!;
    found.attempted = now.toISOString();
    try {
      const pageUrl = "https://m.ebrun.com" + new URL(item.url).pathname;
      const evidence = pageSummary(await fetchPage(pageUrl), id);
      found.url ??= evidence.url;
      found.excerpt ??= evidence.excerpt;
    } catch (error) {
      // Do not try another page on this host after an access denial or rate limit.
      if (error instanceof HttpStatusError && [401, 403, 429, 451].includes(error.status)) break;
    }
  }

  return retail.map(channel => {
    if (channel.status !== "ok" || channel.source !== "亿邦动力" || !channel.name.startsWith(retailName)) return channel;
    return {...channel, items: channel.items.map(item => {
      const found = known.get(ebrunArticleId(item.url) ?? "");
      if (!found) return item;
      const excerpt = recent(item, time) && !sourceExcerpt(item) && found.excerpt !== collapseWhitespace(item.title)
        ? found.excerpt ?? item.excerpt : item.excerpt;
      return {...item, url: found.url ?? item.url, excerpt,
        ...(found.attempted ? {ebrunSummaryAttemptAt: found.attempted} : {})};
    })};
  });
}
