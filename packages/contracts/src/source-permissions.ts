// Source capabilities are independently reviewed; changing a decision requires a reason and revision.
export const SOURCE_CAPABILITIES = ["collect", "fetch_body", "store_body", "send_model", "use_images", "publish_summary", "site_fulltext", "syndicate_fulltext"] as const;
export type SourceCapability = typeof SOURCE_CAPABILITIES[number];
export type SourceReviewState = "pending" | "approved" | "rejected" | "revoked";
export interface SourcePermission {
  sourceId: string;
  revision: number;
  state: SourceReviewState;
  capabilities: SourceCapability[];
  evidence: string;
  validFrom: string | null;
  expiresAt: string | null;
  /** Null: within the licence term only. A number additionally limits each stored body's age. */
  bodyRetentionDays: number | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reason: string;
  updatedAt: string;
}
export interface SourcePermissionUpdate {
  expectedRevision: number;
  state: SourceReviewState;
  capabilities: SourceCapability[];
  evidence: string;
  validFrom: string | null;
  expiresAt: string | null;
  /** Null: within the licence term only. A number additionally limits each stored body's age. */
  bodyRetentionDays: number | null;
  reason: string;
}
export interface SourcePermissionList { permissions: SourcePermission[] }
