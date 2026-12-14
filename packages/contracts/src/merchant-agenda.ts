// Calendar entries are operating dates. A checked date is distinct from a publication date.
export type MerchantDateKind = "活动" | "报名" | "费率" | "意见征集" | "征求意见截止" | "公示截止" | "预计生效" | "生效" | "报名截止" | "申报截止" | "活动截止" | "适配截止";
export interface MerchantDate {
  title: string;
  platform: string;
  from: string;
  to: string;
  /** Explicit closing time when the source specifies an hour. Day-only dates keep their calendar scope. */
  endsAt?: string;
  zone: "Asia/Shanghai" | "America/New_York";
  kind: MerchantDateKind;
  action: string;
  sourceUrl: string;
  checkedAt: string;
}
export interface MerchantAgenda {
  day: string;
  upcoming: MerchantDate[];
  active: MerchantDate[];
}
