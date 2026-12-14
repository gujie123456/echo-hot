// Private editorial decisions, applied by original URL to new readings and retained editions.
// The source text is kept separately by the worker so withdrawing a note restores the original.
const amazonQuarter = {
  source: "亚马逊 2026 年第三季度财报",
  evidenceUrl: "https://ir.aboutamazon.com/news-release/news-release-details/2026/Amazon-com-Announces-Third-Quarter-Results/",
  checkedOn: "2026-11-07",
};

const findings: Record<string, { source: string; evidenceUrl: string; checkedOn: string; note: string; omit?: RegExp }> = {
  "https://edu.kwaixiaodian.com/rule/web/detail?id=ekzKQdMPKB": {
    source: "快手电商规则中心 · 更新公示",
    evidenceUrl: "https://edu.kwaixiaodian.com/rule/web/category?id=543235264043831377",
    checkedOn: "2026-11-23",
    note: "11 月 23 日傍晚复核时，早间核对过的公告地址显示规则不存在，同栏目仍可打开 11 月 16 日公示。先暂停推荐。佣金调整的当前有效版本与生效安排需以官方可核对的公告为准。",
  },
  "https://mms.pinduoduo.com/other/rule?listId=&id=2500": {
    source: "拼多多服务规则目录所列《评价有礼金服务协议》",
    evidenceUrl: "https://mms.pinduoduo.com/other/rule?listId=2&id=1761",
    checkedOn: "2026-11-23",
    note: "11 月 23 日核对时，服务规则目录仍列 V3.0。旧版已允许商家自主开关活动商品智能管理。11 月 7 日的 V3.1 公示写明自动续费的每日充值上限改为以活动页面展示为准，正式版本仍待核实。",
  },
  "https://www.ebrun.com/20261123/722780.shtml": {
    source: "亿邦动力报道正文",
    evidenceUrl: "https://www.ebrun.com/20261123/722780.shtml",
    checkedOn: "2026-11-23",
    note: "亿邦于 11 月 23 日刊发这篇复盘，正文说明回归直播发生于 11 月 7 日。",
  },
  "https://www.ebrun.com/ebrungo/zb/722806.shtml": {
    source: "深圳市商务局意见征集栏目",
    evidenceUrl: "https://commerce.sz.gov.cn/hdjlpt/yjzj/answer/54263",
    checkedOn: "2026-11-23",
    note: "深圳市商务局把这项通知列在 11 月 21 日的征求意见栏目。广东、深圳的具体预缴条件仍需核对各地完整文件。",
  },
  "https://www.ebrun.com/ebrungo/zb/722847.shtml": {
    source: "亚马逊加拿大官网",
    evidenceUrl: "https://www.aboutamazon.ca/news/retail/meet-alexa-for-shopping-your-personalized-agentic-ai-assistant-on-amazon",
    checkedOn: "2026-11-23",
    note: "亚马逊加拿大在 11 月 12 日已公布 Alexa 购物功能和历史价格查询。亿邦于 11 月 23 日报道该功能，原文没有提供这一天新增上线或扩围的依据。",
  },
  "https://www.chwang.com/news/211847717446": {
    ...amazonQuarter,
    note: "亚马逊第三季度第三方卖家服务收入为 464.92 亿美元，广告服务收入为 196.37 亿美元，线上商店收入为 684.70 亿美元。前两项合计相当于第三项的 96.6%。财报没有给出单个商家的流量和履约费用占售价的比例。",
  },
  "https://www.ebrun.com/20261106/718507.shtml": {
    ...amazonQuarter, note: "已略去汇总中未说明比较口径的亚马逊费用数据。",
    omit: /，亚马逊[^，；。]*96\.6%[。]?/u,
  },
};

export function correctionFor(url: string) {
  const item = findings[url];
  if (!item) return undefined;
  const { omit, ...evidence } = item;
  return { ...evidence, held: !omit };
}

export function correctedExcerpt(url: string, excerpt: string) {
  const item = findings[url];
  if (!item) return excerpt;
  return item.omit ? excerpt.replace(item.omit, "。") : "编辑更正 · " + item.note;
}

export function prepareEditorialItem<T extends { url: string; excerpt: string | null; publisherExcerpt?: string | null; editorialHold?: boolean }>(item: T) {
  const { publisherExcerpt, editorialHold: _oldHold, ...rest } = item;
  // A cached/304 read may carry the previous rendered excerpt. Always start with the publisher's copy.
  const excerpt = publisherExcerpt === undefined ? item.excerpt : publisherExcerpt;
  const note = correctionFor(item.url);
  if (!note) return { ...rest, excerpt, editorialHold: undefined };
  return { ...rest, publisherExcerpt: excerpt, excerpt: correctedExcerpt(item.url, excerpt ?? ""), editorialHold: note.held };
}
