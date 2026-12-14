import type { CategoryKey } from "@aihot/contracts/taxonomy";
import type { EditorialCorrection } from "@aihot/contracts/site";

import type { OfficialEvent } from "./official-event.ts";

export type LocalStatus = "selected" | "below_threshold" | "irrelevant" | "insufficient" | "historical" | "duplicate" | "no_new_value" | "failed" | "unscored" | "needs_review";

export interface LocalChannel {
  browserObservedAt?: string;
  refreshMode?: "reviewed" | "verified";
  name: string;
  source: string;
  tier: string | null;
  sourcePage: string | null;
  status: "ok" | "error";
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  latestPublicationDay: string | null;
  count: number;
}

export interface LocalArticle {
  reviewDates?: import("./review-date.ts").ReviewDate[];
  officialEvent?: OfficialEvent;
  duplicateOf?: string;
  confirmedOccurrence?: boolean;
  feedActive?: boolean;
  correction?: EditorialCorrection;
  columnCategory?: CategoryKey;
  market?: "cross_border";
  reviewedAt?: string;
  url: string;
  title: string;
  excerpt: string;
  source: string;
  channels: string[];
  publishedAt: string | null;
  publicationDay: string | null;
  publicationMonth: string | null;
  updatedAt: string | null;
  tier: string | null;
  threshold: number | null;
  firstScore: number | null;
  secondScore: number | null;
  score: number | null;
  status: LocalStatus;
  reason: string;
  modelReviewReason?: string;
  evidence: string;
}

export interface ToolSourceCheck { checkedOn: string; finding: string; reference: string }

export interface RuleReview {
  day: string;
  candidates: { url: string; title: string; source: string; publishedAt: string | null;
    publicationDay: string | null; quote: string; inferredYear: boolean }[];
}

export interface LocalReaderView {
  checkedAt: string | null;
  scoredAt: string | null;
  modelId: string | null;
  scoreState: "complete" | "pending" | "unavailable";
  notice: string | null;
  channels: LocalChannel[];
  totals: { sources: number; channels: number; articles: number; scored: number; selected: number };
  statusCounts: Partial<Record<LocalStatus, number>>;
  toolReviewCount: number;
  ruleReview: RuleReview;
  rows: (LocalArticle & { toolReviewQuote?: string; checkedToolScope?: ToolSourceCheck })[];
  page: number;
  pageSize: number;
  filteredCount: number;
}
