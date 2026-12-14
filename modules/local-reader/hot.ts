import { merchantBrief } from "./merchant-briefs.ts";
import { readerSnapshot } from "./reports.ts";
// Rank only corroborated events in the local subscriptions. A digest may report
// several events; attach its matching clause, never its other headlines.
import { HEAT_WINDOW_HOURS, heatIndex } from "@aihot/backend/events/hot";
import type { HotEntryView, HotResponse, HotStripEntry, StoryDetail, StoryRef } from "@aihot/contracts/site";
import { IDENTITY_LEXICON } from "@aihot/industry/taxonomy";
import { localArticleId } from "./article.ts";
import { isPublishedNews, isRecentPublishedNews } from "./publication.ts";
import { type Snapshot } from "./snapshot.ts";
import type { LocalArticle } from "./types.ts";

const HOUR = 3600_000;
const WINDOW = HEAT_WINDOW_HOURS * HOUR;
const roundup = /日报|晚报|早报|点聊电商|简报|快讯汇总|一周回顾|[；;｜|]/;
const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
const quantities = (s: string) => s.normalize("NFKC").match(/\d+(?:\.\d+)?\s*(?:亿|万)?(?:美元|日元|欧元|元|%|款|单|台|件)/g) ?? [];
// A shared number and a company alone are not a common event. Require a
// shared subject of measurement too, such as the membership fee or ad revenue.
const measures = [/会员卡/, /非会员月费/, /费用与广告/, /销售佣金/, /物流费用/, /净利润/, /成交额/, /订单量/];
const markets = /美国|中国|英国|日本|德国|法国|印度|新加坡|马来西亚|东南亚|欧盟|巴西|墨西哥|加拿大|澳大利亚/g;
const qualifiers = /[a-z][a-z0-9+.-]{2,}|自营|第三方|年度|季度|首批|首月|续费|跨境/gi;
const uncertain = /传闻|传言|辟谣|不实|否认|尚未|并未|取消|撤回|假消息|拟议|计划|预计|将于|可能|[?？]/;
interface Claim { text: string; key: string; names: string[]; amounts: string[]; measures: number[]; markets: string[]; qualifiers: string[] }
function claim(text: string): Claim {
  return { text, key: normalize(text), names: IDENTITY_LEXICON.filter(e => e.patterns.some(p => p.test(text))).map(e => e.id),
    amounts: quantities(text), markets: text.match(markets) ?? [], qualifiers: text.toLowerCase().match(qualifiers) ?? [],
    measures: measures.flatMap((p, i) => p.test(text) ? [i] : []) };
}
function corroborates(anchor: Claim, other: Claim) {
  // Require a complete, distinctive headline or a named, quantified fact.
  if (uncertain.test(other.text) || uncertain.test(anchor.text)) return false;
  if (anchor.markets.length && other.markets.length && !anchor.markets.some(m => other.markets.includes(m))) return false;
  if (anchor.key.length >= 10 && other.key.includes(anchor.key)) return true;
  return anchor.names.length === 1 && other.names.length === 1 && anchor.names[0] === other.names[0]
    && anchor.qualifiers.some(q => other.qualifiers.includes(q)) && anchor.amounts.some(q => other.amounts.includes(q)) && anchor.measures.some(m => other.measures.includes(m));
}

interface Report { row: LocalArticle; at: number; quote: string }
interface Event { anchor: Report; reports: Report[]; ref: StoryRef }
const eventId = (url: string) => localArticleId(url).replace("lr-", "lh-");
function events(rows: LocalArticle[], from: number, to: number, savedAnchor?: string) {
  const asOf = new Date(to);
  const list = rows.flatMap(row => {
    const at = Date.parse(row.publishedAt ?? "");
    if (!Number.isFinite(at) || at <= from || !isRecentPublishedNews(row, asOf)) return [];
    const credit = row.excerpt.match(/(?:^|[（(。\s])(?:转载自|转自|来源[：:])\s*([^，,。；;）)\s]+)/)?.[1];
    if (credit && credit !== row.source) return [];
    const digest = roundup.test(row.title);
    // A roundup can contain an unrelated or unconfirmed headline. Its selection
    // verifies the quoted evidence only, not every clause of the source excerpt.
    const parts = row.evidence.split(/[;；。！？\n]/u).filter(s => s.trim().length >= 6);
    const primary = claim(row.title);
    const quotes = parts.map(claim);
    return [{ row, at, digest, primary, quotes, claims: digest ? quotes : [primary, ...quotes] }];
  }).sort((a, b) => Number(b.row.url === savedAnchor) - Number(a.row.url === savedAnchor) || a.at - b.at || a.row.url.localeCompare(b.row.url));
  // A syndicated copy can become its own anchor later in the loop unless it
  // is removed before pairing. Keep the earliest publisher of identical copy.
  const firstPublisher = new Map<string, string>();
  const distinct = list.filter(({ row }) => {
    const copy = normalize(row.excerpt.trim().length >= 20 ? row.excerpt : row.title + row.excerpt);
    const publisher = firstPublisher.get(copy);
    if (publisher) return publisher === row.source;
    firstPublisher.set(copy, row.source);
    return true;
  });
  const found: Event[] = [];
  const grouped = new Set<string>();
  for (const entry of distinct) {
    if (entry.digest || grouped.has(entry.row.url)) continue;
    const anchors = [entry.primary, ...entry.quotes.filter(q => q.names.length === 1 && q.names[0] === entry.primary.names[0] && q.measures.length)];
    const anchor = { row: entry.row, at: entry.at, quote: entry.row.evidence };
    const reports: Report[] = [anchor];
    for (const other of distinct) {
      if (other === entry || Math.abs(entry.at - other.at) >= WINDOW || (!other.digest && grouped.has(other.row.url))) continue;
      const match = other.claims.find(q => anchors.some(a => corroborates(a, q)));
      // Identical syndicated copy at different URLs is not a second witness.
      if (match && !reports.some(r => r.row.source !== other.row.source && r.row.excerpt.trim() === other.row.excerpt.trim())) reports.push({ row: other.row, at: other.at, quote: match.text.trim() });
    }
    if (new Set(reports.map(r => r.row.source)).size < 2) continue;
    for (const r of reports) if (!roundup.test(r.row.title)) grouped.add(r.row.url);
    found.push({ anchor, reports, ref: { publicId: eventId(entry.row.url), title: merchantBrief(entry.row.url, entry.row.excerpt)?.title ?? entry.row.title } });
  }
  return found;
}

function rank(groups: Event[], at: number) {
  return groups.flatMap(event => {
    const times = new Map<string, number>();
    for (const r of event.reports) if (r.at <= at && r.at > at - WINDOW) times.set(r.row.source, Math.max(times.get(r.row.source) ?? 0, r.at));
    if (times.size < 2) return [];
    const raw = [...times.values()].reduce((s, time) => s + 0.5 ** ((at - time) / (24 * HOUR)), 0);
    const names = [...times.keys()];
    return [{ event, raw, latest: Math.max(...times.values()), names }];
  }).sort((a, b) => b.raw - a.raw || b.latest - a.latest || a.event.ref.publicId.localeCompare(b.event.ref.publicId)).slice(0, 10);
}
function view(e: ReturnType<typeof rank>[number], i: number): HotEntryView {
  return { rank: i + 1, story: e.event.ref, heat: heatIndex(e.raw), trend: "unknown", trendPct: null, badges: [],
    participantCount: e.names.length, sourceCount: e.names.length, sourceNames: e.names, participants: e.names.map(name => ({ name, kind: "editorial" })),
    spark: [], summary: merchantBrief(e.event.anchor.row.url, e.event.anchor.row.excerpt)?.summary ?? e.event.anchor.quote, latest: null, cover: null };
}

export async function nativeHot(dir: string, now = Date.now()): Promise<HotResponse> {
  const snapshot = await readerSnapshot(dir, new Date(now));
  const groups = events(snapshot.articles, now - WINDOW, now);
  return { computedAt: snapshot.checkedAt, windowHours: HEAT_WINDOW_HOURS, entries: rank(groups, now).map(view) };
}

export function localHotStrip(snapshot: Snapshot, now = Date.now()): HotStripEntry[] | null {
  const ranked = rank(events(snapshot.articles, now - WINDOW, now), now);
  if (ranked.length < 3) return null;
  return ranked.slice(0, 5).map((e, i) => ({ rank: i + 1, title: e.event.ref.title, heat: heatIndex(e.raw), trend: "unknown",
    storyPublicId: e.event.ref.publicId, itemId: localArticleId(e.event.anchor.row.url), participants: e.names.map(name => ({ name, kind: "editorial" })), participantCount: e.names.length }));
}

function eventsNear(snapshot: Snapshot, row: LocalArticle, now: number) {
  const when = Date.parse(row.publishedAt ?? "");
  const end = Math.min(now, when + WINDOW);
  return events(snapshot.articles, when - WINDOW, end, row.url);
}

export function storyForArticle(snapshot: Snapshot, row: LocalArticle, now = Date.now()): StoryRef | null {
  // A multi-event digest has no single parent event.
  if (roundup.test(row.title) || !isPublishedNews(row, new Date(now))) return null;
  const groups = events(snapshot.articles, now - WINDOW, now);
  const match = groups.find(e => e.reports.some(r => r.row.url === row.url));
  return match?.ref ?? null;
}

export async function nativeStory(dir: string, id: string, now = Date.now()): Promise<(StoryDetail & { snapshotAt: string }) | null> {
  const snapshot = await readerSnapshot(dir, new Date(now));
  const anchor = snapshot.articles.find(row => eventId(row.url) === id);
  if (!anchor || roundup.test(anchor.title) || !isPublishedNews(anchor, new Date(now))) return null;
  const groups = events(snapshot.articles, now - WINDOW, now);
  const event = groups.find(e => e.ref.publicId === id) ?? eventsNear(snapshot, anchor, now).find(e => e.ref.publicId === id);
  if (!event) return null;
  const reports = [...event.reports].sort((a, b) => b.at - a.at);
  const timeline = reports.map(r => ({ id: localArticleId(r.row.url), title: merchantBrief(r.row.url, r.row.excerpt)?.title ?? r.row.title, summary: r.quote, source: { name: r.row.source, firstParty: r.row.tier === "T1" },
    publishedAt: r.row.publishedAt!, selected: r.row.status === "selected" }));
  const ranked = rank(groups, now).findIndex(e => e.event.ref.publicId === event.ref.publicId);
  const active = ranked >= 0;
  const sources = new Set(reports.map(r => r.row.source));
  const first = new Map<string, number>();
  for (const r of reports) first.set(r.row.source, r.at);
  return { ...event.ref, snapshotAt: snapshot.checkedAt!, status: active ? "watching" : "settled", reportCount: reports.length, sourceCount: sources.size,
    firstReportAt: timeline.at(-1)!.publishedAt, latestAt: timeline[0]!.publishedAt, digest: null, digestUpdatedAt: null, summary: null,
    excerpt: { text: event.anchor.quote, sourceName: event.anchor.row.source }, latest: null, latestReport: null, whyHot: {
      participants48h: active ? sources.size : 0, newParticipants6h: active ? [...first.values()].filter(t => t > now - 6 * HOUR).length : 0,
      recentReports24h: active ? reports.filter(r => r.at > now - 24 * HOUR).length : 0, observationComplete: false, rank: active ? ranked + 1 : null },
    developments: [], officialReports: timeline.filter(r => r.source.firstParty), timeline, heat: [], related: [], topics: [] };
}
