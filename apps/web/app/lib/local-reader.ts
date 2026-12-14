import type { LocalArticle, LocalStatus } from "../../../../modules/local-reader/types";
import { bj } from "../features/admin/format";

export const statuses: Record<LocalStatus, string> = {
  selected: "已入选", below_threshold: "低于门槛", historical: "历史资料", insufficient: "材料不足",
  irrelevant: "主题关联较弱", duplicate: "重复事件", no_new_value: "缺少新增事实",
  needs_review: "待人工核对", unscored: "未评分", failed: "评分未完成",
};

export function articleDate(row: Pick<LocalArticle, "updatedAt" | "publicationDay" | "publishedAt" | "publicationMonth">) {
  if (row.updatedAt) return `更新于 ${bj(row.updatedAt, true)}`;
  if (row.publicationDay) return `发布于 ${row.publicationDay}`;
  if (row.publishedAt) return `发布于 ${bj(row.publishedAt, true)}`;
  if (row.publicationMonth) return `${row.publicationMonth}（来源仅列月份）`;
  return "来源未列日期";
}

export function platformOriginalsPath(platform = "", range = "week", query = "", page = 1, kind = "all") {
  const params = new URLSearchParams();
  if (platform) params.set("platform", platform);
  if (range !== "week") params.set("range", range);
  if (query) params.set("q", query);
  if (page > 1) params.set("page", String(page));
  if (kind !== "all") params.set("kind", kind);
  return "/platform-originals" + (params.size ? "?" + params : "");
}
