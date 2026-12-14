import { isDeepStrictEqual } from "node:util";
import { load } from "cheerio";
import { z } from "zod";
import { addDays, isValidDate } from "@aihot/contracts/time";
import { guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { collapseWhitespace } from "@aihot/backend/lib/text";
import { assertSourceAccess } from "@aihot/backend/modules";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import type { Candidate, SourceRow } from "@aihot/backend/sources/types";
import { ottomBenchmarkPage, ottomCredit } from "@aihot/site/pages/licensed-source-credit.ts";

export const ottomBenchmarkData = ottomBenchmarkPage + "/data.json";
export const ottomMethodology = "https://ottom.io/benchmarks/methodology";

const version = z.string().regex(/^v[1-9]\d*\.\d+\.\d+$/);
const count = z.number().int().nonnegative();
const percent = count.max(100);
const day = z.string().refine(isValidDate);
const currentVersion = z.object({
  category: z.literal("all"), version, license: z.literal(ottomCredit.licenseUrl),
});
const benchmark = currentVersion.extend({
  methodology: z.literal(ottomMethodology), methodologyVersion: z.string().regex(/^bench-v[1-9]\d*$/),
  agentVersion: z.string().regex(/^agent-v[1-9]\d*$/),
  summary: z.string().min(80).max(900), caveat: z.string().min(50).max(700),
  window: z.object({ start: day, end: day, days: z.literal(90) }),
  storesScanned: count.positive(), storesMeasuredAtEveryStage: count.positive(),
  storesStoppedBeforeCheckout: count, storesLeftOutForScoringVersion: count, storesLeftOutForAgentVersion: count,
  metrics: z.object({
    observedStoreCount: count,
    paymentReached: z.object({ scannedRate: percent, scannedStoreCount: count }),
    checkout: z.object({ completionRate: percent, storeCount: count }),
    stalls: z.array(z.object({ code: z.string(), title: z.string().max(160), storeShare: percent })),
  }),
});

export function ottomBenchmarkCandidate(latest: unknown, archival: unknown, now = new Date()): Candidate {
  const { updatedAt } = z.object({ url: z.literal(ottomBenchmarkPage), updatedAt: z.iso.datetime() }).parse(latest);
  const { url, issuedOn } = z.object({ url: z.string(), issuedOn: day }).parse(archival);
  const row = benchmark.parse(latest);
  const { window, storesScanned, storesMeasuredAtEveryStage, metrics } = row;
  const refreshedAt = new Date(updatedAt);
  if (!/^v[1-9]\d*\.0\.0$/.test(row.version) || url !== `${ottomBenchmarkPage}/${row.version}`
      || !isDeepStrictEqual(row, benchmark.parse(archival)) || !Number.isFinite(refreshedAt.getTime())
      || refreshedAt > now || updatedAt.slice(0, 10) !== issuedOn || issuedOn < window.end || addDays(window.start, 90) !== window.end) {
    throw new Error("Ottom 归档版号、实际发布时间或 90 日样本窗口不一致");
  }
  if (storesMeasuredAtEveryStage + row.storesStoppedBeforeCheckout + row.storesLeftOutForScoringVersion + row.storesLeftOutForAgentVersion !== storesScanned
      || metrics.paymentReached.scannedStoreCount + row.storesLeftOutForAgentVersion !== storesScanned
      || metrics.checkout.storeCount !== storesMeasuredAtEveryStage || metrics.observedStoreCount !== storesScanned
      || !row.summary.includes(`reached the payment step on ${metrics.paymentReached.scannedRate}% of the ${metrics.paymentReached.scannedStoreCount} stores`)
      || !row.summary.includes(`Of the ${storesMeasuredAtEveryStage} measured at every stage, ${metrics.checkout.completionRate}% reached it`)) {
    throw new Error("Ottom 样本及付款环节指标口径不一致");
  }
  const title = `Agentic commerce benchmark across all stores ${row.version}`;
  const listedStalls = metrics.stalls.filter(stall => ["missing_gtin", "no_variant_data", "missing_shipping_terms"].includes(stall.code))
    .map(stall => `${stall.title}: ${stall.storeShare}% of the ${storesScanned} stores scanned.`);
  const bodyText = [
    `Source: Ottom. ${row.version}; methodology ${row.methodologyVersion}; agent ${row.agentVersion}; UTC sample window ${window.start} to ${window.end}.`,
    row.summary,
    "Ottom stops there and never submits payment.",
    ...listedStalls,
    row.caveat,
  ].join("\n");
  // The archived issue proves a UTC calendar day. The running export's refresh time is corroboration only.
  return { url, title, excerpt: row.summary, bodyText, bodyStatus: "ok", ...readPublicationDate(issuedOn, "+00:00"), language: "en" };
}

async function document(url: string, type: string) {
  const response = requireOk(await guardedFetch(url, { timeoutMs: 12_000, maxBytes: 600_000, maxRedirects: 0 }), "Ottom 公开基准");
  if (response.url !== url || response.headers.get("content-type")?.split(";")[0]?.trim() !== type) {
    throw new Error("Ottom 返回的公开资料类型或地址不同");
  }
  return response.text();
}

export async function readOttomBenchmark(source: SourceRow): Promise<Candidate[]> {
  if (source.config.url !== ottomBenchmarkData) throw new Error("Ottom 只读取已登记的公开聚合基准");
  await assertSourceAccess(source.id, "fetch_body");
  const terms = load(await document(ottomCredit.guidanceUrl, "text/html"));
  const termsText = collapseWhitespace(terms("main").text());
  if (!/publish category benchmarks under the Creative Commons Attribution 4\.0 licen[cs]e/i.test(termsText)) {
    throw new Error("Ottom 聚合统计开放使用条款有变化，请重新核对");
  }
  const latest = JSON.parse(await document(ottomBenchmarkData, "application/json"));
  const { version: newest } = currentVersion.parse(latest);
  // Keep one edition per methodological series. A minor refresh is not a new methodology publication.
  if (!/^v[1-9]\d*\.0\.0$/.test(newest)) return [];
  const archiveUrl = `${ottomBenchmarkPage}/${newest}`;
  const original = load(await document(archiveUrl, "text/html"));
  if (collapseWhitespace(original("main h1").first().text()) !== `Agentic commerce benchmark across all stores ${newest}`
      || original('main a[rel="license"]').attr("href") !== ottomCredit.licenseUrl
      || !collapseWhitespace(original("main").text()).includes("Ottom stops there and never submits payment.")) {
    throw new Error("Ottom 归档的版本、采样范围或开放许可有变化，请重新核对");
  }
  const archive = JSON.parse(await document(archiveUrl + "/data.json", "application/json"));
  return [ottomBenchmarkCandidate(latest, archive)];
}
