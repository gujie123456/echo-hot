// Kuaishou's public rule cards are clickable; their links are only exposed by normal browser navigation.
import { beijingIso } from "@aihot/contracts/time";
import { collapseWhitespace, truncate } from "@aihot/backend/lib/text";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import type { ReaderItem } from "./read.ts";

const origin = "https://edu.kwaixiaodian.com";
const sections = [
  ["更新公示", "543235264043831377"],
  ["意见征集", "543235264027045936"],
  ["公告专区", "543235263590846520"],
] as const;

export const kuaishouFeeds = sections.map(([section, id]) => ({
  source: "快手电商", name: "快手电商 · " + section, kind: "html" as const, tier: "T1" as const,
  category: "platform-rules" as const, sourcePage: origin + "/rule/web/index",
  feedUrl: origin + "/rule/web/category?id=" + id,
}));

function shortPreview(title: string, raw: string): string {
  const excerpt = collapseWhitespace(raw);
  const paragraphs = raw.split(/\r?\n/).map(collapseWhitespace).filter(Boolean);
  const changes = paragraphs.findIndex(p => /^(?:修订|调整|变更)要点[：:]/u.test(p));
  if (changes >= 0) {
    const heading = paragraphs[changes]!;
    const details = /[：:]$/u.test(heading) ? heading + (paragraphs[changes + 1] ?? "") : heading;
    const dates = paragraphs.filter(p => /正式生效|关闭所有不符合|预计于.*生效/u.test(p)).slice(0, 2);
    if (details.replace(/^[^：:]+[：:]/u, "").length > 0) {
      return truncate([details, ...dates.filter(p => p !== heading)].join("\n"), 320);
    }
  }
  if (!/治理/u.test(title) || !/公告/u.test(title) || /征求意见|意见征集|草案/u.test(title)) return truncate(excerpt, 320);
  const sentences = excerpt.match(/[^。！？；]+[。！？；]?/gu) ?? [];
  // Governance notices often begin with definitions. Keep the publisher's concrete action
  // and its observation together, using complete source sentences where the limit permits.
  let action = sentences.findIndex(sentence => /操作路径|平台已/u.test(sentence));
  if (action < 0) action = sentences.findIndex(sentence => /(?:商家|达人|创作者).*(?:应当|须|需|不得)|(?:发布|上传).*(?:声明|标识)/u.test(sentence));
  if (action < 0) return truncate(excerpt, 320);
  const context = sentences.findIndex(sentence => /(?:近期|近日).*(?:巡查|发现|治理|查处|处置)/u.test(sentence));
  const selected = [action];
  if (context >= 0 && context !== action && [...sentences[action]! + "\n" + sentences[context]!].length <= 320) selected.push(context);
  return truncate(selected.sort((a, b) => a - b).map(index => sentences[index]!.trim()).join("\n"), 320);
}

export function kuaishouItem(listTitle: string, href: string, detail: { title: string; stamp: string; excerpt: string }): ReaderItem {
  const url = URL.parse(href);
  const ids = url?.searchParams.getAll("id") ?? [];
  const [id] = ids;
  const title = collapseWhitespace(detail.title);
  if (!url || url.origin !== origin || url.username || url.password || url.pathname !== "/rule/web/detail" || ids.length !== 1 || !id || !/^[a-zA-Z0-9_-]+$/.test(id)
      || !title || collapseWhitespace(listTitle) !== title) throw new Error("快手目录条目与打开的官方原文不一致");
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(detail.stamp)) throw new Error("快手原文缺少可核对的刊发时间");
  const { publishedAt } = readPublicationDate(detail.stamp, "+08:00");
  if (!publishedAt) throw new Error("快手原文的刊发时间无效");
  const raw = detail.excerpt.replace(/[\u200b\ufeff]/g, "");
  const excerpt = collapseWhitespace(raw);
  return {title, url: origin + "/rule/web/detail?id=" + id, publishedAt: beijingIso(publishedAt),
    excerpt: excerpt && excerpt !== title ? shortPreview(title, raw) : null};
}

export async function readKuaishou(feedUrl: string): Promise<ReaderItem[]> {
  const index = kuaishouFeeds.findIndex(f => f.feedUrl === feedUrl);
  const section = sections[index]?.[0];
  if (!section) throw new Error("未登记的快手规则栏目");
  // Other local feeds can still run on a machine without the browser dependency.
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({ channel: "chrome", headless: true, timeout: 15000 });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.goto(feedUrl, {waitUntil: "domcontentloaded", timeout: 18000});
    const root = page.locator(".rule-pc-category-page__content");
    const cards = root.locator(".rule-card");
    await cards.first().waitFor();
    if (page.url() !== feedUrl || await root.locator(".total-title").innerText() !== section) {
      throw new Error("快手页面未显示指定规则栏目");
    }
    const items = new Map<string, ReaderItem>();
    // One visible page per section. The browser uses a temporary profile and follows the publisher's own click.
    const count = Math.min(await cards.count(), 10);
    for (let i = 0; i < count; i++) {
      const card = cards.nth(i);
      const title = await card.locator(".rule-card__title__content").innerText();
      const [detail] = await Promise.all([page.waitForEvent("popup"), card.click()]);
      try {
        detail.setDefaultTimeout(12000);
        await detail.waitForURL(u => u.origin === origin && u.pathname === "/rule/web/detail");
        await detail.locator(".detail-author-date").waitFor();
        const excerpt = detail.locator(".detail-content-data");
        await excerpt.waitFor();
        const summary = await excerpt.innerText();
        const item = kuaishouItem(title, detail.url(), {title: await detail.locator(".detail-title").innerText(),
          stamp: (await detail.locator(".detail-author-date").innerText()).trim(), excerpt: summary});
        items.set(item.url, item);
      } finally {
        await detail.close();
      }
    }
    return [...items.values()];
  } finally {
    await browser.close();
  }
}
