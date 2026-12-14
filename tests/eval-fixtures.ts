// Local-only licences and tariffs for tests that invoke the installed evaluation CLIs.
import { getPermission, updatePermission } from "../modules/source-permissions/permissions.ts";
import { saveTariff } from "../modules/operating-policy/budget.ts";

export async function permitEvalSource(id: string, state: "approved" | "revoked" = "approved") {
  return updatePermission(id, { expectedRevision: (await getPermission(id))!.revision, state,
    capabilities: ["send_model", "publish_summary", "store_body"], evidence: "fictional local evaluation only",
    validFrom: new Date(Date.now() - 86400_000).toISOString(), expiresAt: new Date(Date.now() + 86400_000).toISOString(),
    bodyRetentionDays: null, reason: "local evaluation fixture" }, "local-test");
}

export async function priceEvalModel() {
  return saveTariff({ service: "deepseek", model: "deepseek-flash", kind: "chat", currency: "CNY", contextTokens: 131072,
    outputTokens: 131072, inputMicrosPerMtok: 0, outputMicrosPerMtok: 0, perRequestMicros: 1, maxBatchItems: 1,
    coversAllCharges: true, validFrom: "2020-01-01T00:00:00Z", expiresAt: "2099-01-01T00:00:00Z",
    evidence: "fictional local provider, never an external price", reason: "evaluation fixture", expectedRevision: 0 }, "local-test");
}
