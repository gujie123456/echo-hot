// One-time, manually checked originals. Subsequent subscription refreshes reuse their observation time.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { identityKeyForUrl } from "@aihot/backend/lib/url";
import { beijingIso } from "@aihot/contracts/time";
import { officialEventSchema } from "../../modules/local-reader/official-event.ts";
import type { Reading } from "./read.ts";

const publishers = [
  { file: "xiaohongshu", source: "小红书", sourcePage: "https://school.xiaohongshu.com/rule", path: /^\/rule\/detail\/\d+\/\d+$/ },
  {
    file: "tmall", source: "天猫", sourcePage: "https://rulechannel.tmall.com/", path: /^\/$/,
    validQuery: (params: URLSearchParams) => params.size === 3 && params.get("type") === "detail"
      && /^[1-9]\d*$/.test(params.get("ruleId") ?? "") && /^[1-9]\d*$/.test(params.get("cId") ?? ""),
    validHash: (url: URL) => url.hash === "#/rule/detail?ruleId=" + url.searchParams.get("ruleId") + "&cId=" + url.searchParams.get("cId"),
  },
  {
    file: "jd", source: "京东", sourcePage: "https://learn-jdm.jd.com/knowledge/rule", path: /^\/knowledge\/rule\/detail$/,
    validQuery: (params: URLSearchParams) => params.size === 1 && /^[1-9]\d*$/.test(params.get("ruleId") ?? ""),
  },
  { file: "amazon", source: "亚马逊", sourcePage: "https://sellingpartners.aboutamazon.com/", path: /^\/[a-z0-9-]+$/ },
  {
    file: "kuaishou", source: "快手电商", sourcePage: "https://edu.kwaixiaodian.com/rule/web", path: /^\/rule\/web\/detail$/,
    validQuery: (params: URLSearchParams) => params.size === 1 && /^[a-zA-Z0-9]+$/.test(params.get("id") ?? ""),
  },
  {
    file: "pinduoduo", source: "拼多多", sourcePage: "https://mms.pinduoduo.com/other/rule", path: /^\/other\/rule$/,
    validQuery: (params: URLSearchParams) => params.size === 2 && params.get("listId") === ""
      && /^[1-9]\d*$/.test(params.get("id") ?? ""),
  },
  {
    file: "douyin-life", source: "抖音生活服务", sourcePage: "https://www.lifexue.com/rule", path: /^\/rule\/detailhistory\/[1-9]\d*$/,
    validQuery: (params: URLSearchParams) => params.size === 1 && /^[1-9]\d*$/.test(params.get("version") ?? ""),
  },
  {
    file: "weixin-store", source: "微信小店", sourcePage: "https://store.weixin.qq.com/chengzhang", path: /^\/chengzhang\/article\/wiki$/,
    validQuery: (params: URLSearchParams) => params.size === 3 && params.get("category_key") === "growth_center_rule_for_store"
      && /^[1-9]\d*$/.test(params.get("docid") ?? "") && /^[0-9a-f]{16}$/.test(params.get("nonce") ?? ""),
  },
];

const originals = z.array(z.object({
  url: z.httpUrl(), title: z.string().trim().min(1), excerpt: z.string().trim().min(1),
  publishedAt: z.iso.datetime({ offset: true }).nullable(), publicationDay: z.iso.date().optional(),
  officialEvent: officialEventSchema,
})).min(1);

export function readOfficialEvents(dir: string): Reading[] {
  const channels: Reading[] = [];
  const claimed = new Set<string>();
  for (const publisher of publishers) {
    let contents: string;
    try {
      contents = readFileSync(join(dir, publisher.file + ".json"), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const items = originals.parse(JSON.parse(contents));
    for (const item of items) {
      const url = new URL(item.url);
      const { checkedAt, effectiveDay, eventDay, phase, relatedUrls } = item.officialEvent;
      const publishedDay = item.publishedAt ? beijingIso(item.publishedAt).slice(0, 10) : item.publicationDay;
      const validQuery = publisher.validQuery ? publisher.validQuery(url.searchParams) : !url.search;
      const validHash = publisher.validHash ? publisher.validHash(url) : !url.hash;
      if (url.origin !== new URL(publisher.sourcePage).origin || url.username || url.password || !publisher.path.test(url.pathname) || !validQuery || !validHash) {
        throw new Error(publisher.source + "原文网址不属于已核对的官方栏目");
      }
      // A confirmed effective rule can state its effective day without stating when the page first published.
      if ((item.publicationDay && item.publicationDay !== publishedDay)
          || (publishedDay && publishedDay > eventDay) || eventDay > beijingIso(checkedAt).slice(0, 10)
          || Date.parse(checkedAt) > Date.now() || (item.publishedAt && Date.parse(item.publishedAt) > Date.parse(checkedAt))
          || (phase === "effective" ? effectiveDay !== eventDay || item.officialEvent.effectiveExpected : publishedDay !== eventDay)) {
        throw new Error(publisher.source + "原文日期、发生日期或核对时间不一致");
      }
      for (const link of [item.url, ...relatedUrls]) {
        const key = identityKeyForUrl(link);
        if (!key || claimed.has(key)) throw new Error("原文或相关报道被重复登记：" + link);
        claimed.add(key);
      }
    }
    const checkedAt = beijingIso(Math.max(...items.map(item => Date.parse(item.officialEvent.checkedAt))));
    channels.push({
      name: publisher.source + " · 已核对官方原文", source: publisher.source, kind: "html", tier: "T1",
      category: "platform-rules", ...(publisher.file === "amazon" ? { market: "cross_border" } : {}),
      sourcePage: publisher.sourcePage, feedUrl: publisher.sourcePage, refreshMode: "verified", excerptVersion: 1,
      status: "ok", lastAttemptAt: checkedAt, lastSuccessAt: checkedAt, items,
    });
  }
  return channels;
}
