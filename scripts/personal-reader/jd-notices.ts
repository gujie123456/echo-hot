import { beijingIso } from "@aihot/contracts/time";
import { collapseWhitespace, truncate } from "@aihot/backend/lib/text";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import { jdAmendment, type JdAmendment } from "../../modules/local-reader/review-date.ts";
import type { Feed, ReaderItem } from "./read.ts";

const origin = "https://learn-jdm.jd.com";
const center = origin + "/knowledge/rule";
export const jdNotices: Feed = {source: "京东", name: "京东规则中心 · 最新公告", tier: "T1",
  kind: "html", category: "platform-rules", feedUrl: center, sourcePage: center};

function noticeId(url: URL | null, paths: string[]) {
  const ids = url?.searchParams.getAll("ruleId") ?? [];
  if (!url || url.origin !== origin || url.username || url.password || !paths.includes(url.pathname)
      || ids.length !== 1 || !/^\d+$/.test(ids[0]!)) throw new Error("京东链接不是独立的官方公告");
  return ids[0]!;
}

export function jdNotice(card: {href: string; title: string}, detail: {url: string; title: string; stamp: string; excerpt: string}): ReaderItem {
  const expected = noticeId(URL.parse(card.href, center), ["/rule/notice", "/knowledge/rule/notice"]);
  const id = noticeId(URL.parse(detail.url), ["/knowledge/rule/notice"]);
  const title = collapseWhitespace(detail.title);
  if (expected !== id || !title || collapseWhitespace(card.title) !== title) throw new Error("京东公告与所点目录版本不一致");
  // The rolling weekly rule and draft rule pages instead label this field 生效时间.
  const stamp = /^发布时间[：:]\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})$/u.exec(detail.stamp.trim())?.[1];
  if (!stamp) throw new Error("京东公告缺少明确的原刊日期和时间");
  const {publishedAt} = readPublicationDate(stamp, "+08:00");
  if (!publishedAt) throw new Error("京东公告的发布时间无效");
  const excerpt = collapseWhitespace(detail.excerpt.replace(/[\u200b\ufeff]/g, ""));
  return {title, url: center + "/notice?ruleId=" + id, publishedAt: beijingIso(publishedAt),
    excerpt: excerpt && excerpt !== title ? truncate(excerpt, 320) : null};
}

export function jdListedAmendments(cards: {href: string; title: string; text: string}[]): JdAmendment[] {
  const items = new Map<string, JdAmendment>();
  for (const card of cards) {
    const day = /^\s*生效时间[：:]\s*(\d{4}-\d{2}-\d{2})(?:[ \t]\d{2}:\d{2}(?::\d{2})?)?\s*$/mu.exec(card.text)?.[1];
    const url = URL.parse(card.href, center);
    if (!url || url.origin !== origin || url.username || url.password
      || !["/rule/detail", "/knowledge/rule/detail"].includes(url.pathname)
      || url.searchParams.getAll("ruleId").length !== 1) continue;
    const item = jdAmendment.safeParse({url: center + "/detail?ruleId=" + url.searchParams.get("ruleId"),
      title: collapseWhitespace(card.title), effectiveDay: day});
    if (item.success) items.set(item.data.url, item.data);
  }
  return [...items.values()];
}

export async function readJdNotices(): Promise<{items: ReaderItem[]; amendments: JdAmendment[]}> {
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({channel: "chrome", headless: true, timeout: 15000});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.goto(center, {waitUntil: "domcontentloaded", timeout: 18000});
    const links = page.locator("a.announcement-title");
    await links.first().waitFor();
    if (page.url() !== center) throw new Error("京东规则中心未正常显示");
    const ruleLinks = page.locator(".card-header a[href*='/rule/detail?ruleId=']:visible");
    await ruleLinks.first().waitFor();
    // These fields are visible on the centre page. Do not open any additional rule docs.
    const amendments = jdListedAmendments(await ruleLinks.evaluateAll(elements => elements.slice(0, 10).map(el => ({
      title: (el as HTMLElement).innerText, href: el.getAttribute("href") ?? "",
      text: el.closest(".jd-card")?.querySelector<HTMLElement>(".card-content .teacher")?.innerText ?? "",
    }))));
    if (!amendments.length) throw new Error("京东规则公示目录日期无法读取");
    const cards = await links.evaluateAll(elements => elements.slice(0, 5).map(el => ({
      title: (el as HTMLElement).innerText.trim(), href: el.getAttribute("href") ?? "",
    })));
    const items = new Map<string, ReaderItem>();
    for (const card of cards) {
      const id = noticeId(URL.parse(card.href, center), ["/rule/notice", "/knowledge/rule/notice"]);
      if (items.has(id)) continue;
      const link = links.and(page.locator("a[href=" + JSON.stringify(card.href) + "]")).first();
      const [detail] = await Promise.all([page.waitForEvent("popup"), link.click()]);
      try {
        detail.setDefaultTimeout(12000);
        await detail.waitForURL(u => u.origin === origin && u.pathname === "/knowledge/rule/notice");
        const title = detail.getByRole("heading", {name: card.title, exact: true, level: 2});
        await title.waitFor();
        const stamp = detail.locator(".meta-info .date").filter({hasText: /^发布时间/});
        await stamp.waitFor();
        const content = detail.locator(".article .article-content").first();
        await content.waitFor();
        const excerpt = await content.evaluate(el => (el as HTMLElement).innerText.replace(/\s+/g, " ").trim().slice(0, 480));
        items.set(id, jdNotice(card, {title: await title.innerText(), url: detail.url(), stamp: await stamp.innerText(), excerpt}));
      } finally {
        await detail.close();
      }
    }
    return {items: [...items.values()], amendments};
  } finally {
    await browser.close();
  }
}
