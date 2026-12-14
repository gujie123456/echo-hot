/** Original practice notes tied to dated announcements, case reports or software releases. */
export interface CommerceAIApplication {
  slug: string;
  title: string;
  platform: string;
  market: "国内电商" | "跨境电商" | "多市场通用";
  evidenceKind: "平台已上线" | "商家案例" | "开源试做" | "公开资料试做" | "投诉案例";
  workflow: string;
  summary: string;
  merchantAction: string;
  evaluation: string;
  limitation: string;
  publishedOn: string;
  sourceName: string;
  sourceUrl: string;
  guideUrl?: string;
  editorialTrial?: {
    reportedAt: string;
    question: string;
    script: "m5-forecast" | "product-search" | "repeat-purchase" | "product-category" | "receipt-total-vision";
    sample: string;
    method: string;
    result: string;
    limitation: string;
    dataUrl: string;
  };
}

export interface CommerceAIResponse {
  items: CommerceAIApplication[];
}
