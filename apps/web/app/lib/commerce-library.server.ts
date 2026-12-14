import type { CommerceAIApplication, CommerceAIResponse } from "../../../../modules/commerce-desk/types";
import { addDays } from "@aihot/contracts/time";
import { canonicalPlatformName, matchesNamedPlatform } from "@aihot/industry/taxonomy";
import { apiGet } from "./api.server";

// The news result remains readable when the optional reference library is unavailable.
export async function relatedLibrary(signal: AbortSignal) {
  try { return (await apiGet<CommerceAIResponse>("/api/site/commerce-ai", {signal})).items ?? []; }
  catch (e) { if (signal.aborted) throw e; return []; }
}

export function recentPractices(items: CommerceAIApplication[], today: string) {
  // The source records a calendar date, so use two Beijing dates without inventing a cutoff time.
  const yesterday = addDays(today, -1);
  return items.filter(item => !item.editorialTrial && item.publishedOn >= yesterday && item.publishedOn <= today);
}

export async function applicationsForSource(original: string, signal: AbortSignal) {
  return (await relatedLibrary(signal)).filter(application => application.sourceUrl === original || application.guideUrl === original);
}

export function practiceForPlatform(items: CommerceAIApplication[], platform: string) {
  if (!platform) return null;
  const name = canonicalPlatformName(platform);
  const count = items.filter(item => matchesNamedPlatform(item.platform, name)).length;
  return count ? {name, count, href: "/commerce-ai?" + new URLSearchParams({platform:name}) + "#cases"} : null;
}
