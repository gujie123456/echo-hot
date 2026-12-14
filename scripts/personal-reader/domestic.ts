// Read the visible, public index on each provider's own site. Article bodies are never requested.
import { load } from "cheerio";
import { guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { collapseWhitespace } from "@aihot/backend/lib/text";

const wechat = "https://pay.wechatpay.cn/doc/v3/merchant/4012078749";

export const domesticFeeds = [
  { source: "微信支付", name: "微信支付 · 商户文档月度更新", sourcePage: wechat, feedUrl: wechat, kind: "html", tier: "T1" },
] as const;

export interface DomesticItem {
  title: string;
  url: string;
  publishedAt: null;
  updatedAt?: string;
  publicationMonth?: string;
  excerpt: string | null;
}

function wechatMonths(html: string): DomesticItem[] {
  const $ = load(html);
  const months = new Map<string, DomesticItem>();
  let current: DomesticItem | undefined;
  $("#main-content").find("h2, p.iwiki-p").each((_, el) => {
    const text = collapseWhitespace($(el).text());
    if (el.tagName === "h2") {
      current = undefined;
      const id = $(el).attr("id");
      if (!id || id !== text || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(id)) return;
      if (!$(`a[href="#${id}"]`).length) return;
      current = { title: text + " 商户文档更新", url: wechat + "#" + id, publishedAt: null, publicationMonth: id, excerpt: null };
      months.set(id, current);
    } else if (current && !current.excerpt && text) {
      // Only the first update is the preview for the month. Other entries are available at the official anchor.
      current.excerpt = text.length > 180 ? text.slice(0, 179) + "…" : text;
    }
  });
  const values = [...months.values()].filter(item => item.excerpt);
  if (!values.length) throw new Error("微信支付未返回带原文目录锚点的月度日志");
  return values.sort((a, b) => b.publicationMonth!.localeCompare(a.publicationMonth!)).slice(0, 50);
}

export function parseDomestic(feedUrl: string, html: string): DomesticItem[] {
  if (feedUrl === wechat) return wechatMonths(html);
  throw new Error("未登记的本机平台来源");
}

export async function readDomestic(feedUrl: string): Promise<DomesticItem[]> {
  if (!domesticFeeds.some(f => f.feedUrl === feedUrl)) throw new Error("未登记的本机平台来源");
  const page = requireOk(await guardedFetch(feedUrl, { maxBytes: 2 * 1024 * 1024, timeoutMs: 15000, redirectPolicy: "same-origin" }));
  return parseDomestic(feedUrl, page.text());
}
