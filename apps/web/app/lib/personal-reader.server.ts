/** Both processes must belong to the explicitly enabled loopback reader. */
export function hasLocalReader(): boolean {
  return process.env.AIHOT_ENVIRONMENT === "local-demo" && process.env.WEB_HOST === "127.0.0.1"
    && !!process.env.ECHO_LOCAL_FRONT_TOKEN && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(process.env.API_BASE_URL ?? "");
}

export function localReaderApiPath(pathAndQuery: string): string | null {
  if (!hasLocalReader()) return null;
  const queryAt = pathAndQuery.indexOf("?");
  const path = queryAt < 0 ? pathAndQuery : pathAndQuery.slice(0, queryAt);
  const feed = path === "/api/site/timeline" || path === "/api/site/pool" || path === "/api/site/search/suggestions";
  const section = path === "/api/site/retail-desks" || path === "/api/site/platform-originals" || path === "/api/site/merchant-agenda" || path === "/api/site/stats" || path === "/api/site/hot" || /^\/api\/site\/topics(?:\/[^/]+)?$/.test(path)
    || /^\/api\/site\/reports\/(?:daily|weekly|monthly)(?:\/(?:[^/]+|(?:navigation|months)\/[^/]+))?$/.test(path);
  const story = /^\/api\/site\/stories\/lh-[a-f\d]{64}(?:\/followups)?$/.test(path);
  const item = /^\/api\/site\/items\/lr-[a-f\d]{64}(?:\/original)?$/.test(path);
  const availability = path === "/api/site/items/availability" &&
    new URLSearchParams(pathAndQuery.slice(queryAt + 1)).get("ids")?.split(",").some(id => /^lr-[a-f\d]{64}$/.test(id));
  return feed || section || story || item || availability ? pathAndQuery.replace("/api/site/", "/internal/local-front/") : null;
}
