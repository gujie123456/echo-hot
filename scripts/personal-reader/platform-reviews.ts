// Dated local notes from visits to the official sites. Loading a note never contacts the publisher.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { beijingIso } from "@aihot/contracts/time";
import { checkedDay } from "../../modules/local-reader/review-date.ts";
import type { Reading } from "./read.ts";

const publishers = [
  { file: "jd", source: "京东", hosts: ["learn-jdm.jd.com"] },
  { file: "tmall", source: "天猫", hosts: ["tmall.com", "taobao.com", "terms.alicdn.com"] },
  { file: "douyin", source: "抖音电商", hosts: ["school.jinritemai.com"] },
  { file: "xhs", source: "小红书", hosts: ["school.xiaohongshu.com"] },
];
const dateTime = z.iso.datetime({ offset: true });
const review = z.object({
  source: z.string(), sourcePage: z.string(), checkedAt: dateTime,
  items: z.array(z.object({
    dates: z.array(checkedDay).optional(),
    title: z.string().trim().min(1), url: z.string(), excerpt: z.string().trim().min(1).nullable(),
    publishedAt: dateTime.nullable(), publicationDay: z.iso.date().optional(), updatedAt: dateTime.optional(),
  })).min(1).max(50),
});

function official(value: string, hosts: string[]) {
  const url = URL.parse(value);
  return !!url && url.protocol === "https:" && !url.username && !url.password && !url.port
    && hosts.some(host => url.hostname === host || url.hostname.endsWith("." + host));
}

export function readPlatformReviews(dir: string, previous: Reading[] = []): Reading[] {
  const channels: Reading[] = [];
  for (const { file, source, hosts } of publishers) {
    const name = source + " · 官方规则（核对快照）";
    try {
      const checked = review.parse(JSON.parse(readFileSync(join(dir, file + ".json"), "utf8")));
      if (checked.source !== source || !official(checked.sourcePage, hosts)
          || Date.parse(checked.checkedAt) > Date.now()
          || checked.items.some(it => !official(it.url, hosts) || (it.publicationDay
            && (!it.publishedAt || beijingIso(Date.parse(it.publishedAt)).slice(0, 10) !== it.publicationDay)))
          || new Set(checked.items.map(it => it.url)).size !== checked.items.length) {
        throw new Error("invalid source, date or original");
      }
      const checkedAt = beijingIso(checked.checkedAt);
      channels.push({
        name, source, kind: "html", tier: "T1", refreshMode: "reviewed", excerptVersion: 1,
        feedUrl: checked.sourcePage, sourcePage: checked.sourcePage, status: "ok",
        lastAttemptAt: checkedAt, lastSuccessAt: checkedAt, items: checked.items,
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      const message = source + "的本机核对文件无法读取";
      console.error(message);
      const cached = previous.find(c => c.refreshMode === "reviewed" && c.name === name);
      if (cached) channels.push({ ...cached, status: "error", error: message });
    }
  }
  return channels;
}
