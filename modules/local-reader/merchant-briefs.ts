import { createHash } from "node:crypto";

// Bind each human translation to the verified source preview. A publisher's correction
// falls back to its original text until the amended preview has been read again.
const briefs: Record<string, { digest: string; title: string; summary: string }> = {
  "https://changelog.algolia.com/create-merchandising-rules-from-plain-language-with-ai-assist-4FoBBC": {
    digest: "a400c093b4d74e0fb4b7fce61e3ed366ef3088ee4197bd4a20963cfe3058d151",
    title: "Algolia 商品陈列 AI 测试版可用文字起草置顶规则",
    summary: "使用 Algolia 测试版的店铺，可以用日常语言指定哪些商品置顶、哪些品类提高排名。助手生成带有 AI 标记的草稿，运营人员在编辑器中预览并批准后才会发布。",
  },
  "https://github.com/google/meridian/blob/v2.2.0/CHANGELOG.md": {
    digest: "8203a0a59824d8605b57440744e4a7d3b80515e90b45f9947e28122b2c03380e",
    title: "Google 修复广告预算模型提前停止分配的问题",
    summary: "Meridian 2.2.0 已可安装。过去某次增投超出余额时，模型可能提前停止计算，留下本可分配的预算。新版会继续寻找余额能覆盖的方案。渠道投放效果曲线出现波动时，模型也会提醒分析人员复核推荐结果。",
  },
};

export function boundPreview<T extends { digest: string }>(record: T | undefined, excerpt: string) {
  return record && createHash("sha256").update(excerpt).digest("hex") === record.digest ? record : undefined;
}

export function merchantBrief(url: string, excerpt: string) {
  return boundPreview(briefs[url], excerpt);
}

// Indices refer to consecutive verbatim lines in the verified official preview, never to the model's score receipt.
const rulePassages: Record<string, { digest: string; start: number; end: number }> = {
  "https://mms.pinduoduo.com/other/rule?listId=&id=2497": {
    digest: "8283874f60127acb3d0a581b0c5a9249f3163bdc89152863205c3ea7d1672ccc", start: 0, end: 2,
  },
  "https://edu.kwaixiaodian.com/rule/web/detail?id=osKHdiwHuY": {
    digest: "365fb47260dde81c5d2c4f788d80b78b9b169dc0ce1c7e7a4bb88f6fb34ccb9e", start: 1, end: 3,
  },
  "https://www.lifexue.com/rule/detailhistory/138223?version=6": {
    digest: "49f199090f68ae866cbef8286268e3fdccb732ebaaf9f502827f08ab518f5ae6", start: 2, end: 3,
  },
};

export function reviewedRuleQuote(url: string, excerpt: string) {
  const passage = boundPreview(rulePassages[url], excerpt);
  return passage && excerpt.split("\n").slice(passage.start, passage.end).join("\n");
}
