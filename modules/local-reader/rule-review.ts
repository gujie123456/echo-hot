import { identityKeyForUrl } from "@aihot/backend/lib/url";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import { beijingDate } from "@aihot/contracts/time";
import type { LocalArticle, RuleReview } from "./types.ts";

// Like the subscription signal reader, require the date next to an effective verb.
// These are editorial leads only: publication age and selection never change here.
const effective = /(?<![\d年])(?<date>(?:\d{4}年)?\d{1,2}月\d{1,2}日|\d{4}-\d{2}-\d{2})(?:起)?(?:正式)?(?:生效|施行|执行|实施)/gu;
const rule = /规则|规范|办法|条例|新规|准入标准|处罚标准|考核标准/;
const uncertain = /预计|暂定|拟于|拟自|拟定|有望|可能|或将|计划|不早于|不晚于|征求意见|报名|传言|网传|据传|辟谣|否认|不实|未经证实|更正|撤回|废止|撤销|作废|失效|延期|推迟|取消|原定|是否|不会|不再|并未|并非|不在|尚未|未必|[?？]|(?:不|未)(?:正式)?(?:生效|施行|实施)/;

export function ruleReview(articles: LocalArticle[], now = new Date()): RuleReview {
  const day = beijingDate(now);
  const checked = new Set<string | null>();
  for (const row of articles) {
    const event = row.officialEvent;
    if (event && row.feedActive && !row.correction?.held && Date.parse(event.checkedAt) <= +now) {
      for (const url of [row.url, ...event.relatedUrls]) checked.add(identityKeyForUrl(url, { keepFragment: true }));
    }
    if (row.reviewedAt && Date.parse(row.reviewedAt) <= +now && !row.correction?.held
      && row.reviewDates?.some(date => date.kind === "生效" && date.day === day)) checked.add(identityKeyForUrl(row.url, { keepFragment: true }));
  }
  const candidates: RuleReview["candidates"] = [];
  const known = new Set<string>();
  for (const row of articles) {
    // The sources include section-addressed update logs and hash-routed rule pages.
    const key = identityKeyForUrl(row.url, { keepFragment: true });
    if (!key || known.has(key) || checked.has(key) || !row.feedActive || row.correction?.held || row.market === "cross_border") continue;
    const published = readPublicationDate(row.publicationDay ?? row.publishedAt);
    if (!published.publishedAt || +published.publishedAt > +now || row.publicationMonth) continue;
    const publishedDay = beijingDate(published.publishedAt);
    const text = [row.title, row.excerpt].join("\n");
    if (uncertain.test(text)) continue;
    const matches: { day: string; quote: string; inferredYear: boolean }[] = [];
    for (const quote of text.split(/[。；;\n]/u).map(part => part.trim()).filter(Boolean)) {
      if (!rule.test(quote)) continue;
      for (const match of quote.matchAll(effective)) {
        const value = match.groups!.date!;
        const inferredYear = !/^\d{4}/.test(value);
        // A missing year belongs only to the publication's same-year forward date.
        // Do not turn a December reference to January, or “next year”, into a guess.
        if (inferredYear && /明年|次年|来年|去年|翌年/.test(text)) continue;
        if (inferredYear && [...text.matchAll(/(\d{4})年/g)].some(year => year[1] !== publishedDay.slice(0, 4))) continue;
        const resolved = readPublicationDate(inferredYear ? `${publishedDay.slice(0, 4)}年${value}` : value).publicationTime;
        if (!resolved || (inferredYear && resolved < publishedDay)) continue;
        matches.push({ day: resolved, quote, inferredYear });
      }
    }
    if (new Set(matches.map(match => match.day)).size !== 1) continue;
    const found = matches.find(match => match.day === day);
    if (!found) continue;
    known.add(key);
    candidates.push({ url: row.url, title: row.title, source: row.source, publishedAt: row.publishedAt,
      publicationDay: row.publicationDay ?? (published.publicationTime?.length === 10 ? published.publicationTime : null),
      quote: found.quote, inferredYear: found.inferredYear });
  }
  return { day, candidates };
}
