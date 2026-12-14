// Source-grounded business impact. Verification means a matched original quote, not legal advice.
export type ImpactConfidence = "high" | "medium" | "low";
export type ImpactStatus = "verified" | "unverified";
export interface ImpactEvidence {
  location: "body" | "excerpt" | "post" | "quoted";
  quote: string;
  sourceUrl: string;
}
export interface ImpactClaim {
  text: string;
  confidence: ImpactConfidence;
  highRisk: boolean;
  evidence: ImpactEvidence[];
  status: ImpactStatus;
  failedReasons: string[];
  /** Inferences and recommendations remain informational, never instructions or established facts. */
  informational: boolean;
}
export interface ImpactDate {
  kind: "occurrence" | "effective" | "deadline";
  /** An explicit calendar date in the original; relative or ambiguous dates stay null. */
  value: string | null;
  text: string;
  evidence: ImpactEvidence[];
  status: ImpactStatus;
  failedReasons: string[];
}
export interface ImpactAnalysis {
  schemaVersion: 1;
  dates: ImpactDate[];
  /** At most three dimensions, using the site's industry vocabulary. */
  dimensions: string[];
  platforms: string[];
  objects: string[];
  facts: ImpactClaim[];
  inferences: ImpactClaim[];
  recommendations: ImpactClaim[];
  risks: string[];
  status: ImpactStatus;
  failedReasons: string[];
}
