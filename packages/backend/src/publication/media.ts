// Signed links can outlive source licences and article visibility. Check before a cached image, a
// validator response, or queued conversion. Older unscoped links are usable on sites without licences.
import { sql } from "../db.ts";
import { sourceAccessCondition, sourceAccessEnabled } from "../modules.ts";
import { fulltextCondition, listedCondition, publicRightsCondition } from "./scope.ts";

export function sourceIconCondition(id: ReturnType<typeof sql>) {
  return sql`${sourceAccessCondition(id, "use_images")} AND ${sourceAccessCondition(id, "store_body")} AND ${sourceAccessCondition(id, "publish_summary")}`;
}

export async function imageScopeAllowed(scope: string | undefined): Promise<boolean> {
  if (!sourceAccessEnabled()) return true;
  if (!scope) return false;
  let values: unknown;
  try { values = JSON.parse(scope); } catch { return false; }
  if (!Array.isArray(values) || values.length !== 3) return false;
  const [source, article, fulltext] = values;
  if (typeof source !== "string" || !source) return false;
  if (article === null && fulltext === null) {
    const [row] = await sql`SELECT 1 FROM sources s WHERE s.id=${source} AND s.icon_url IS NOT NULL AND ${sourceIconCondition(sql`s.id`)}`;
    return !!row;
  }
  if (typeof article !== "string" || (fulltext !== "site_fulltext" && fulltext !== "syndicate_fulltext")) return false;
  // Editorial details can remain readable outside the pool. The full RSS feed requires a listed item.
  const readable = fulltext === "site_fulltext"
    ? sql`p.body_mode='full' AND p.visibility='public' AND s.participation_mode='editorial' AND ${publicRightsCondition()}`
    : sql`p.syndicate AND ${listedCondition(new Date())}`;
  const [row] = await sql`SELECT 1 FROM publications p JOIN sources s ON s.id=p.source_id
    WHERE p.article_id=${article} AND p.source_id=${source} AND ${readable} AND ${fulltextCondition(fulltext)}
    AND ${sourceAccessCondition(sql`p.source_id`, "use_images")}`;
  return !!row;
}
