// Images of a newly selected item, prepared as it is selected: every rendition its card and its
// page ask the image proxy for is fetched and resized once (a first reader otherwise waits seconds
// for the source site), animations are re-encoded, AVIF variants are made while the original is at
// hand, and the share image is rendered before the content push makes chat apps fetch it.
import { verifyProxyRequest } from "./imgproxy.ts";
import { imageScopeAllowed } from "../publication/media.ts";
import { convertAnimated, convertAvif, produceImage } from "./images.ts";
import { AVIF_MODES } from "./renditions.ts";
import { loadItemDetail } from "../publication/detail.ts";
import { toFeedItemSummary } from "../publication/items.ts";
import { loadItemOgCard } from "../publication/og.ts";
import { renderOg } from "./og.ts";
import { logError } from "../lib/log-error.ts";

/** The (source, mode) pairs the proxy URLs in these public answers point at. AVIF variants are made from their rendition. */
export function proxiedRenditions(answers: unknown[]) {
  const text = JSON.stringify(answers).replaceAll("&amp;", "&").replaceAll("\\u0026", "&");
  const seen = new Map<string, { url: string; mode: string; scope?: string }>();
  for (const match of text.matchAll(/\/api\/img-proxy\?([^"\s\\<>]+)/g)) {
    const q = Object.fromEntries(new URLSearchParams(match[1]!));
    const result = verifyProxyRequest(q);
    if (!result.ok || result.avif) continue;
    seen.set(JSON.stringify([result.mode, result.url, q.scope]), { url: result.url, mode: result.mode, scope: q.scope });
  }
  return [...seen.values()];
}

export async function prepareQueuedRendition(data: { url: string; mode: string; scope?: string; format?: "avif" }) {
  if (!(await imageScopeAllowed(data.scope))) return { skipped: true };
  return data.format === "avif" ? { avifSaved: await convertAvif(data.url, data.mode) }
    : { animatedSaved: await convertAnimated(data.url, data.mode) };
}

export async function prepareArticleMedia(articleId: string): Promise<{ renditions: number; failed: number; animatedSaved: number; avifSaved: number }> {
  const [zh, original] = await Promise.all([loadItemDetail(articleId), loadItemDetail(articleId, "original")]);
  if (zh.kind !== "found" || original.kind !== "found") return { renditions: 0, failed: 0, animatedSaved: 0, avifSaved: 0 };
  let failed = 0;
  let animatedSaved = 0;
  let avifSaved = 0;
  const renditions = proxiedRenditions([toFeedItemSummary(zh.row), zh.item, original.item]);
  for (const { url, mode, scope } of renditions) {
    try {
      if (!(await imageScopeAllowed(scope))) continue;
      const image = await produceImage(url, mode);
      if (image.type === "image/gif") animatedSaved += await convertAnimated(url, mode);
      if ((AVIF_MODES as readonly string[]).includes(mode)) avifSaved += await convertAvif(url, mode);
    } catch {
      // The request path tries again (and answers 502) if the source is still unavailable.
      failed += 1;
    }
  }
  return { renditions: renditions.length, failed, animatedSaved, avifSaved };
}

/**
 * Renders the current public article card into the shared disk cache before chat apps unfurl the
 * pushed link. No serving process is required. Best effort.
 */
export async function warmShareImage(articleId: string): Promise<boolean> {
  try {
    const card = await loadItemOgCard(articleId);
    if (!card) return false;
    await renderOg(card);
    return true;
  } catch (error) {
    console.warn(JSON.stringify({ level: "warn", msg: "share image preparation failed", articleId, err: logError(error) }));
    return false;
  }
}
