import { merchantBrief } from "./merchant-briefs.ts";
import { createHash } from "node:crypto";
import type { CategoryKey } from "@aihot/contracts/taxonomy";
import type { FeedItemSummary } from "@aihot/contracts/site";
import { beijingDate, beijingTime } from "@aihot/contracts/time";
import { ENTITIES, IDENTITY_LEXICON } from "@aihot/industry/taxonomy";
import { newsAnchor } from "./official-event.ts";
import type { LocalArticle } from "./types.ts";

export const localArticleId = (url: string) => "lr-" + createHash("sha256").update(url).digest("hex");

export const titlePatterns: Record<string, RegExp> = {
  traffic: /广告投放|效果广告|购物广告|站内搜索|搜索推荐|转化率|广告定向/,
  "live-commerce": /直播电商|电商直播|直播带货|带货直播|内容电商|直播间/,
  "supply-chain": /供应链|仓储|物流|配送|海外仓|前置仓|履约服务|履约费|邮递服务|邮件派递|邮政资费|特快专递/,
  "cross-border": /跨境|出海|海外仓|外贸|亚马逊.{0,16}(?:欧洲|美国|英国|德国|日本|墨西哥|美区|欧盟)/,
  "digital-commerce": /产业互联网|零售数字化|数字化零售|\b(?:B2B|ERP|SaaS)\b/i,
  "ai-commerce": /(?=.*(?:\bAI\b|人工智能|智能体|智能體|数字人|數字人|\bSidekick\b))(?=.*(?:电商|電商|购物|購物|零售|选品|商家|商戶|店铺|店鋪|直播|营销|广告|客服|營運|\b(?:shopping|storefront|merchants?|sellers?|products?)\b))|\bagentic commerce\b/i,
  compliance: /税务|关税|海关|知识产权|商标侵权|数据安全|征求意见稿|公开征求《.*》|电商法|电子商务法|反垄断/,
  "platform-rules": /平台规则|规则(?:更新|修订|变更|调整|生效)|(?:更新|修订|变更|调整).{0,10}规则|(?:上调|下调|调整).{0,10}(?:佣金|卖家费用|服务费率)|(?:佣金|物流费|费率).{0,12}(?:变更|上调|下调)|新规.{0,12}生效|退货(?:窗口)?.{0,4}延至|退货须.{0,12}(?:标签|退款)|新商.{0,6}免佣/,
  practice: /操作指南|使用指南|操作教程|运营教程|实操指南|如何(?:设置|开具|申请|开通|扣除|开发票)/,
  research: /(?:市场|零售|电商|消费|行业|发展)(?:研究报告|调研报告|调查报告|发展报告)|消费者调查|监测数据显示/,
  analysis: /智库解读|消费趋势|经营观察|(?:电商|零售|消费)趋势分析/,
};

// A specifically identified subject takes precedence over a general column such as cross-border news.
const categories: Record<string, CategoryKey> = {
  "亿邦动力 · B2B": "digital-commerce", "亿邦动力 · 跨境电商": "cross-border",
  "出海网 · 亚马逊卖家动态（跨境）": "cross-border",
  "微信支付 · 商户文档月度更新": "digital-commerce",
};
export function articleCategory(row: LocalArticle) {
  if (row.reviewedAt) return "platform-rules";
  if (row.status !== "irrelevant" && titlePatterns["platform-rules"]!.test(row.title)) return "platform-rules";
  if (row.status !== "irrelevant" && titlePatterns["ai-commerce"]!.test(row.title)) return "ai-commerce";
  if (row.columnCategory) return row.columnCategory;
  if (row.status !== "irrelevant") {
    for (const key of ["compliance", "supply-chain", "digital-commerce", "cross-border"] as const) {
      if (titlePatterns[key]!.test(row.title)) return key;
    }
  }
  return row.channels.map(name => categories[name]).find(Boolean) ?? (row.market === "cross_border" ? "cross-border" : null);
}

export function articleTags(row: LocalArticle) {
  const subject = row.reviewedAt ? row.source + " " + row.title : row.title;
  return IDENTITY_LEXICON.filter(e => e.patterns.some(p => p.test(subject)))
    .map(e => ENTITIES[e.id]?.displayTag ?? e.name);
}

export function sourceDate(row: LocalArticle) {
  // timelineAt also anchors native controls. For an undated row its anchor is
  // the observation time; readerDay/readerDate keep it out of publication counts.
  if (row.officialEvent) {
    const { eventDay, effectiveDay, phase } = row.officialEvent;
    const readerDate = phase === "effective" ? `规则生效于 ${eventDay}` : `已公布于 ${eventDay} · ${row.officialEvent.effectiveExpected ? "预计生效于" : "主要调整生效于"} ${effectiveDay}`;
    return { readerDay: eventDay, readerDate };
  }
  if (row.updatedAt) return { readerDay: beijingDate(row.updatedAt), readerDate: `更新于 ${beijingDate(row.updatedAt)} ${beijingTime(row.updatedAt)}` };
  if (row.publicationDay) return { readerDay: row.publicationDay, readerDate: `发布于 ${row.publicationDay}` };
  if (row.publicationMonth) return { readerDay: row.publicationMonth, readerDate: `${row.publicationMonth}（来源仅列月份）` };
  if (row.publishedAt) return { readerDay: beijingDate(row.publishedAt) };
  return { readerDay: null, readerDate: "来源未列日期" };
}

export function articleSummary(row: LocalArticle, observedAt: string): FeedItemSummary {
  const date = sourceDate(row);
  const brief = merchantBrief(row.url, row.excerpt);
  if (row.reviewedAt) {
    const officialDate = date.readerDate && date.readerDay ? date.readerDate
      : row.publishedAt ? `发布于 ${beijingDate(row.publishedAt)} ${beijingTime(row.publishedAt)}` : "未列发布日期";
    date.readerDate = `${officialDate} · 本机核对于 ${beijingDate(row.reviewedAt)}`;
  }
  return {
    id: localArticleId(row.url), title: brief?.title ?? row.title, source: { name: row.source }, summary: brief?.summary || row.officialEvent?.summary || row.excerpt || null,
    reason: !row.officialEvent && row.status === "selected" ? row.evidence || null : null,
    category: articleCategory(row), tags: articleTags(row), score: row.score, selected: row.status === "selected", channel: "news", x: null,
    firstScore: row.firstScore, secondScore: row.secondScore, threshold: row.threshold,
    publishedAt: row.publicationDay || row.publicationMonth ? null : row.publishedAt,
    timelineAt: (row.officialEvent && newsAnchor(row)) || row.updatedAt || row.publishedAt || row.publicationDay || row.publicationMonth || observedAt,
    ...date,
  };
}
