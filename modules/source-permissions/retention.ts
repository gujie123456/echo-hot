import { sql, type Db } from "@aihot/backend/db";
import { withoutBodyImages } from "@aihot/backend/content/sanitize";
import { removeReceiptResponses, type ReceiptRequest } from "@aihot/backend/providers/receipts";
import { bodyRetentionCondition, permissionCondition } from "./permissions.ts";

/** Legacy exact subjects can establish a source; shard names and unknown subjects cannot. */
async function receiptSources(request: Pick<ReceiptRequest, "subject" | "requestSummary">, db: Db): Promise<string[]> {
  const explicit = request.requestSummary?.sourceIds;
  if (Array.isArray(explicit) && explicit.length && explicit.every(id => typeof id === "string" && id)) return [...new Set(explicit)];
  const subject = request.subject ?? "";
  const article = /^article:([^@:#]+)/.exec(subject)?.[1];
  if (article) return (await db<{ source_id: string }[]>`SELECT source_id FROM articles WHERE id = ${article}`).map(r => r.source_id);
  const source = subject.startsWith("source:") ? subject.slice(7) : subject;
  return (await db<{ id: string }[]>`SELECT id FROM sources WHERE id = ${source}`).map(r => r.id);
}

/** Raw collector payloads can contain images. Do not persist them under a text-only licence. */
export async function retainPaidResponse(request: ReceiptRequest, db: Db, now = new Date(), capturedAt = now): Promise<boolean> {
  const ids = await receiptSources(request, db);
  // SocialData raw payloads may include quoted/retweeted accounts not covered by the requested account list.
  // Normalised owned material is stored separately; do not retain this unbounded third-party copy.
  if (!ids.length || request.service === "socialdata") return false;
  for (const id of [...ids].sort()) await db`SELECT id FROM sources WHERE id = ${id} FOR SHARE`;
  const [denied] = await db`SELECT 1 FROM unnest(${ids}::text[]) AS provenance(id)
    WHERE NOT (${permissionCondition(sql`provenance.id`, "store_body", now)})
      OR NOT (${bodyRetentionCondition(sql`provenance.id`, sql`${capturedAt}::timestamptz`, now)})
      OR (${["jina", "socialdata", "dajiala"].includes(request.service)} AND NOT (${permissionCondition(sql`provenance.id`, "use_images", now)})) LIMIT 1`;
  return !denied;
}

/** Read-time guards stop use immediately; physical deletion runs on review and at most one daily retention later. */
export async function eraseUnauthorizedMaterial(now = new Date()): Promise<Record<string, unknown>> {
  return sql.begin(async tx => {
    // Same source lock order as reviews/writes. A concurrent approval cannot race this purge.
    await tx`SELECT id FROM sources ORDER BY id FOR SHARE`;
    const body = await tx<{ id: string }[]>`SELECT a.id FROM articles a
      WHERE NOT (${permissionCondition(sql`a.source_id`, "store_body", now)})
        OR NOT (${bodyRetentionCondition(sql`a.source_id`, sql`a.discovered_at`, now)})`;
    const ids = body.map(a => a.id);
    // A quote has its own source, never the quoting account's licence. Unknown provenance is erased.
    const quotes = await tx<{ tweet_id: string }[]>`SELECT DISTINCT substring(a.x_post->'quoted'->>'url' from '/status/([0-9]+)') AS tweet_id
      FROM articles a WHERE a.x_post ? 'quoted' AND (a.id = ANY(${ids}::text[]) OR NOT EXISTS (
        SELECT 1 FROM articles q WHERE (q.url = a.x_post->'quoted'->>'url' OR q.x_post->>'tweetId' = substring(a.x_post->'quoted'->>'url' from '/status/([0-9]+)'))
          AND ${permissionCondition(sql`q.source_id`, "store_body", now)} AND ${bodyRetentionCondition(sql`q.source_id`, sql`q.discovered_at`, now)}))`;
    const quoteIds = quotes.map(q => q.tweet_id).filter(Boolean);
    if (quoteIds.length) {
      await tx`DELETE FROM quote_translations WHERE tweet_id = ANY(${quoteIds}::text[])`;
      await tx`UPDATE articles SET x_post = x_post - 'quoted', raw = NULL WHERE substring(x_post->'quoted'->>'url' from '/status/([0-9]+)') = ANY(${quoteIds}::text[])`;
    }
    // Also remove an unknown quote whose URL has no tweet identifier.
    await tx`UPDATE articles a SET x_post = x_post - 'quoted', raw = NULL WHERE x_post ? 'quoted' AND NOT EXISTS (
      SELECT 1 FROM articles q WHERE q.url = a.x_post->'quoted'->>'url' AND ${permissionCondition(sql`q.source_id`, "store_body", now)}
        AND ${bodyRetentionCondition(sql`q.source_id`, sql`q.discovered_at`, now)})`;
    // A cached quote translation without a currently retained original is also third-party body material.
    await tx`DELETE FROM quote_translations qt WHERE NOT EXISTS (SELECT 1 FROM articles q
      WHERE (q.x_post->>'tweetId' = qt.tweet_id OR substring(q.url from '/status/([0-9]+)') = qt.tweet_id)
        AND ${permissionCondition(sql`q.source_id`, "store_body", now)} AND ${bodyRetentionCondition(sql`q.source_id`, sql`q.discovered_at`, now)})`;
    // Quote media has no separately stored image provenance; the quoting account cannot license it.
    await tx`UPDATE articles SET x_post = jsonb_set(x_post, '{quoted}', (x_post->'quoted') - 'media'), raw = NULL
      WHERE jsonb_typeof(x_post->'quoted') = 'object' AND x_post->'quoted' ? 'media'`;
    let erased = 0;
    if (ids.length) {
      const changed = await tx`UPDATE articles SET body_html = NULL, body_text = NULL, excerpt = NULL, x_post = NULL, x_article = NULL, raw = NULL, media = '[]'::jsonb, body_status = 'none'
        WHERE id = ANY(${ids}::text[]) AND (body_html IS NOT NULL OR body_text IS NOT NULL OR excerpt IS NOT NULL OR x_post IS NOT NULL OR x_article IS NOT NULL OR raw IS NOT NULL OR jsonb_array_length(coalesce(media, '[]'::jsonb)) > 0)`;
      erased = changed.count;
      await tx`UPDATE article_revisions SET body_text = NULL WHERE article_id = ANY(${ids}::text[]) AND body_text IS NOT NULL`;
      await tx`DELETE FROM translations WHERE article_id = ANY(${ids}::text[])`;
      await tx`DELETE FROM embeddings WHERE kind = 'article' AND ref_id = ANY(${ids}::text[])`;
    }
    await tx`DELETE FROM embeddings e USING articles a WHERE e.kind = 'article' AND e.ref_id = a.id AND NOT (${permissionCondition(sql`a.source_id`, "send_model", now)})`;
    await tx`UPDATE sources s SET icon_url = NULL, icon_checked_at = NULL WHERE icon_url IS NOT NULL
      AND (NOT (${permissionCondition(sql`s.id`, "use_images", now)}) OR NOT (${permissionCondition(sql`s.id`, "store_body", now)}))`;
    const images = await tx<{ id: string; body_html: string | null }[]>`SELECT a.id, a.body_html FROM articles a
      WHERE NOT (${permissionCondition(sql`a.source_id`, "use_images", now)})`;
    for (const a of images) {
      await tx`UPDATE articles SET media = '[]'::jsonb, raw = NULL,
        x_post = CASE WHEN x_post IS NULL THEN NULL ELSE (x_post - 'media' - 'avatarUrl') || CASE WHEN x_post ? 'quoted' THEN jsonb_build_object('quoted', (x_post->'quoted') - 'media') ELSE '{}'::jsonb END END,
        body_html = ${a.body_html === null ? null : withoutBodyImages(a.body_html)} WHERE id = ${a.id}`;
      const translations = await tx<{ lang: string; body_html: string }[]>`SELECT lang, body_html FROM translations WHERE article_id = ${a.id} AND body_html IS NOT NULL`;
      for (const tr of translations) await tx`UPDATE translations SET body_html = ${withoutBodyImages(tr.body_html)} WHERE article_id = ${a.id} AND lang = ${tr.lang}`;
    }
    // Keep financial identity/status/cost, remove protected raw material. Pending attempts are retried next run.
    const receipts = await tx<{ id: number; service: string; purpose: string; subject: string; request: Record<string, unknown>; created_at: Date }[]>`
      SELECT id, service, purpose, subject, request, created_at FROM receipts WHERE response_removed_at IS NULL AND status <> 'pending'`;
    const remove: number[] = [];
    for (const r of receipts) if (!await retainPaidResponse({ service: r.service, purpose: r.purpose, subject: r.subject, identity: {}, requestSummary: r.request }, tx, now, r.created_at)) remove.push(r.id);
    const removedReceipts = await removeReceiptResponses(remove, tx, now);
    return { erasedBodies: erased, erasedImageRows: images.length, removedQuoteTranslations: quoteIds.length, removedReceiptResponses: removedReceipts };
  });
}
