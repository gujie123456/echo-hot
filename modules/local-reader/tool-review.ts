import { STALE_ON_DISCOVERY_MS } from "@aihot/backend/content/materials";
import { SELECTION } from "@aihot/industry/selection";
import { boundPreview } from "./merchant-briefs.ts";
import type { LocalArticle, ToolSourceCheck } from "./types.ts";

const available = /\b(?:can now|now (?:uses?|supports?|allows?|enables?|lets?|available|works?|needs?|shows?)|is now available|starting today)\b/i;
const operator = /\b(?:merchants?|merchandis(?:ers?|ing)|sellers?|store owners?|your store|(?:your|the|in)(?: [a-z]+)? admin|staff permissions?|installed apps|fulfill(?:ing)? orders|fulfillments?|catalog changes|your catalogs?)\b/i;
const invitation = /\b(?:join (?:the |our )?waitlist|sign up to (?:be notified|receive updates)|register for|coming soon|will soon|not (?:yet |now )?available|can now (?:apply|join|sign up))\b/i;

export function merchantAvailabilityQuote(excerpt: string) {
  if (!operator.test(excerpt)) return undefined;
  const sentences = excerpt.split(/(?<=[.!?])\s+(?=[A-Z"“])|\n+/u).map(line => line.trim());
  return sentences.find(line => available.test(line) && !invitation.test(line));
}

const checks: Record<string, ToolSourceCheck & {digest: string; title: string; publishedAt: string}> = {
  "https://changelog.algolia.com/create-merchandising-rules-from-plain-language-with-ai-assist-4FoBBC": {
    digest: "a400c093b4d74e0fb4b7fce61e3ed366ef3088ee4197bd4a20963cfe3058d151",
    title: "Create merchandising rules from plain language with AI Assist", publishedAt: "2026-11-06T08:39:08.000+08:00",
    checkedOn: "2026-11-07", finding: "11 月 6 日的 Beta 更新允许陈列人员用文字起草商品置顶、品类提升规则。草稿须由运营人员在编辑器中批准。11 月 3 日的更新用于分析规则表现，属于另一项功能。",
    reference: "https://changelog.algolia.com/date/2026/11",
  },
  "https://changelog.shopify.com/posts/review-app-access-and-security-information-in-shopify-admin": {
    digest: "dfc699b1539e08a384258a488576dbd6a9d28279d822815ba2d8c4ceb770e6cc",
    title: "Review app access and security information in Shopify admin", publishedAt: "2026-11-06T01:00:00.000+08:00",
    checkedOn: "2026-11-07", finding: "Shopify 官网署名 11 月 5 日，北京时间为 11 月 6 日。店铺现在可以从设置里的应用页面查看令牌到期和 IP 限制等安全检查。员工需要管理和安装应用及渠道的权限，Shopify 自制应用没有这个检查区域。",
    reference: "https://help.shopify.com/en/manual/apps/managing-apps",
  },
};

export function checkedToolScope(row: LocalArticle): ToolSourceCheck | undefined {
  const check = boundPreview(checks[row.url], row.excerpt);
  if (check && check.title === row.title && check.publishedAt === row.publishedAt) {
    return {checkedOn: check.checkedOn, finding: check.finding, reference: check.reference};
  }
}

// This administrative filter identifies conflicting evidence. A matched phrase grants no publication status.
export function toolReviewQuote(row: LocalArticle, checkedAt: string | null) {
  if (row.tier !== "T1" || row.feedActive !== true || row.reviewedAt || row.correction?.held || row.officialEvent
      || (row.status !== "insufficient" && row.status !== "no_new_value") || !checkedAt || !row.publishedAt
      || row.threshold !== SELECTION.thresholds.T1 || row.score === null || row.firstScore === null || row.secondScore === null
      || row.score < row.threshold || row.score !== Math.floor((row.firstScore + row.secondScore) / 2)) return;
  const age = Date.parse(checkedAt) - Date.parse(row.publishedAt);
  if (!Number.isFinite(age) || age < 0 || age > STALE_ON_DISCOVERY_MS) return;
  return merchantAvailabilityQuote(row.excerpt);
}
