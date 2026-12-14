import { merchantBrief, reviewedRuleQuote } from "./merchant-briefs.ts";
// Only verified news is retained. Its original publication time determines the daily edition.
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { SELECTION } from "@aihot/industry/selection";
import { EDITION_TIMES } from "@aihot/site";
import { beijingAt, beijingDate, dailyEditionKey, isoWeekLabel, isValidDate, monthRange } from "@aihot/contracts/time";
import type { EditionSearchResponse, ReportCitation, ReportDetail, ReportIndexEntry, ReportLatestPage } from "@aihot/contracts/site";
import { newsAnchor, officialEventSchema } from "./official-event.ts";
import { localArticleId } from "./article.ts";
import { correctedExcerpt, correctionFor } from "./corrections.ts";
import { isPublishedNews, isRecentPublishedNews } from "./publication.ts";
import { priorPublicationDecisions, readLocalSnapshot, scoreFirst, type Snapshot } from "./snapshot.ts";
import type { LocalArticle } from "./types.ts";
import { readerUpdateHistory } from "./update-history.ts";
import { keywordSearch } from "@aihot/contracts/keyword-search";

const sourceUrl = z.url().refine(value => {
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
});
const grade = z.number().int().min(0).max(100);
const proof = z.object({ firstScore: grade, secondScore: grade, score: grade, threshold: grade, evidence: z.string().min(1),
  confirmedOccurrence: z.literal(true) });
const clipping = z.object({ title: z.string().min(1), url: sourceUrl, summary: z.string(), source: z.string(),
  officialEvent: officialEventSchema.optional(), sourceExcerpt: z.string().optional(),
  publishedAt: z.iso.datetime({ offset: true }).nullable(), updatedAt: z.iso.datetime({ offset: true }).nullable().optional(), firstParty: z.boolean(), proof: proof.optional() });
// Pre-selection-only archives have an extra "reading" array. Never import its clippings.
const edition = z.object({ key: z.string().refine(isValidDate), recordedAt: z.iso.datetime({ offset: true }), selected: z.array(clipping) });
type Edition = z.infer<typeof edition>;
type ReaderEdition = Edition & { period?: NonNullable<ReportDetail["localEdition"]>["period"] };
type Clipping = z.infer<typeof clipping>;
const cutoff = (key: string) => beijingAt(key, EDITION_TIMES.daily).getTime();
const archiveDir = (dir: string) => join(dir, "daily-editions");

function issueKey(at: string) {
  return dailyEditionKey(at, EDITION_TIMES.daily);
}

async function readEditions(dir: string): Promise<Edition[]> {
  let files: string[];
  try { files = await readdir(archiveDir(dir)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const editions = await Promise.all(files.filter(f => f.endsWith(".json") && isValidDate(f.slice(0, -5))).map(async file => {
    let raw: string;
    try { raw = await readFile(join(archiveDir(dir), file), "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const issue = edition.parse(JSON.parse(raw));
    if (issue.key !== file.slice(0, -5)) throw new Error("Invalid local daily edition");
    return issue;
  }));
  return editions.filter((issue): issue is Edition => issue !== null).sort((a, b) => b.key.localeCompare(a.key));
}

// Only called after the full publication decision passed.
function clip(row: LocalArticle): Clipping {
  return { title: row.title, url: row.url, source: row.source, summary: row.officialEvent?.summary ?? row.excerpt,
    ...(row.officialEvent && { officialEvent: row.officialEvent, sourceExcerpt: row.excerpt }),
    firstParty: row.tier === "T1", publishedAt: row.publishedAt, updatedAt: row.updatedAt,
    proof: { confirmedOccurrence: true, evidence: row.evidence, firstScore: row.firstScore!, secondScore: row.secondScore!,
      score: row.score!, threshold: row.threshold! } };
}

function verifiedArchive(snapshot: Snapshot, now: Date, retaining = false) {
  const current = new Map(snapshot.articles.map(row => [row.url, row]));
  const sources = new Set(snapshot.channels.filter(c => (retaining || c.status === "ok") && c.refreshMode !== "reviewed").map(c => c.source));
  return (c: Clipping): Clipping | null => {
    const excerpt = c.sourceExcerpt ?? c.summary;
    if (!sources.has(c.source) || !newsAnchor(c) || correctionFor(c.url)?.held || correctedExcerpt(c.url, excerpt) !== excerpt
        || (c.officialEvent && (!c.sourceExcerpt || c.summary !== c.officialEvent.summary))) return null;
    const row = current.get(c.url);
    if (row) {
      if (row.title !== c.title || row.excerpt !== excerpt || row.source !== c.source || row.publishedAt !== c.publishedAt
          || JSON.stringify(row.officialEvent) !== JSON.stringify(c.officialEvent)) return null;
      if (isPublishedNews(row, now)) return clip(row);
      // Aging out of the 48h scoring window doesn't revoke an otherwise unchanged selection.
      // Transient errors may keep the proof on disk, but never qualify a clipping for public display.
      if (row.status !== "historical" && !(retaining && (row.status === "unscored" || row.status === "failed"))) return null;
    }
    if (!c.proof) return null;
    const prior: LocalArticle = { title: c.title, url: c.url, source: c.source, excerpt, officialEvent: c.officialEvent,
      publishedAt: c.publishedAt, publicationDay: null, publicationMonth: null, updatedAt: null, reason: "", channels: [],
      tier: c.firstParty ? "T1" : "T2", ...row, ...c.proof, status: "selected",
      feedActive: retaining || !row || row.feedActive === true };
    return isPublishedNews(prior, now) ? c : null;
  };
}

// The collector finishes before scoring. Only an unchanged, still-active clipping that was
// already published may bridge that interval. Staff continue to see the new batch as pending.
async function previousSelections(dir: string, snapshot: Snapshot, saved: Edition[], now: Date) {
  if (snapshot.scoreState !== "pending" || !snapshot.checkedAt) return;
  const decisions = await priorPublicationDecisions(dir, snapshot.checkedAt);
  const previous = new Map<string, {clipping: Clipping; key: string}>();
  for (const issue of saved) {
    if (Date.parse(issue.recordedAt) >= Date.parse(snapshot.checkedAt) || Date.parse(issue.recordedAt) > now.getTime()) continue;
    for (const c of issue.selected) {
      const anchor = newsAnchor(c);
      if (anchor && issueKey(anchor) === issue.key) previous.set(c.url, {clipping:c, key:issue.key});
    }
  }
  snapshot.articles = snapshot.articles.map(row => {
    const archived = previous.get(row.url);
    const c = archived?.clipping;
    const last = decisions.get(row.url);
    if (!last || last.title !== row.title || last.source !== row.source || last.tier !== row.tier ||
        last.excerpt !== row.excerpt || (last.publishedAt ?? null) !== row.publishedAt ||
        (last.publicationDay ?? null) !== row.publicationDay ||
        (last.publicationMonth ?? null) !== row.publicationMonth ||
        JSON.stringify(last.officialEvent) !== JSON.stringify(row.officialEvent)) return row;
    if (!c?.proof || !row.feedActive || !row.tier || row.status !== "unscored" || row.reviewedAt || row.publicationMonth
      || c.proof.threshold !== SELECTION.thresholds[row.tier] || c.firstParty !== (row.tier === "T1")
      || c.title !== row.title || c.source !== row.source || (c.sourceExcerpt ?? c.summary) !== row.excerpt
      || c.publishedAt !== row.publishedAt || (c.updatedAt ?? null) !== row.updatedAt
      || JSON.stringify(c.officialEvent) !== JSON.stringify(row.officialEvent)) return row;
    if (last.threshold !== c.proof.threshold) return row;
    const candidate = { ...row, ...c.proof, status: "selected" as const, reason: "上次已核对入选，当前批次正在评分。" };
    if (last.status === "historical") {
      // An unchanged, closed edition may keep its original proof. It never regains a live selected seat.
      if (cutoff(archived!.key) > now.getTime() || !isPublishedNews(candidate, now) || isRecentPublishedNews(candidate, now)) return row;
      return {...row, status:"historical" as const, reason:"已出刊历史资料，当前批次正在评分。"};
    }
    if (last.evidence !== c.proof.evidence || last.firstScore !== c.proof.firstScore || last.secondScore !== c.proof.secondScore) return row;
    return isRecentPublishedNews(candidate, now) ? candidate : row;
  });
}

export async function readerSnapshot(dir: string, now: Date) {
  const snapshot = await readLocalSnapshot(dir);
  if (snapshot.scoreState === "pending") await previousSelections(dir, snapshot, await readEditions(dir), now);
  return snapshot;
}

/** Invoked only by the local refresh worker under its existing exclusive lock. */
export async function retainLocalEditions(dir: string, clock = new Date()) {
  const snapshot = await readLocalSnapshot(dir);
  if (snapshot.scoreState !== "complete" || !snapshot.scoredAt || !snapshot.checkedAt) return;
  const now = new Date(Math.max(Date.parse(snapshot.scoredAt), Date.parse(snapshot.checkedAt)));
  if (!Number.isFinite(now.getTime()) || now.getTime() > clock.getTime()) return;
  const saved = await readEditions(dir);
  const validate = verifiedArchive(snapshot, now, true);
  const byDay = new Map<string, Map<string, Clipping>>();
  const add = (c: Clipping) => {
    const key = issueKey(newsAnchor(c)!);
    if (!byDay.has(key)) byDay.set(key, new Map());
    byDay.get(key)!.set(c.url, c);
  };
  for (const issue of saved) for (const c of issue.selected) {
    const verified = validate(c);
    if (verified) add(verified);
  }
  for (const row of snapshot.articles) if (isPublishedNews(row, now)) add(clip(row));

  await mkdir(archiveDir(dir), { recursive: true, mode: 0o700 });
  for (const key of new Set([...byDay.keys(), ...saved.map(e => e.key)])) {
    const selected = [...(byDay.get(key)?.values() ?? [])].sort((a, b) =>
      b.proof!.score - a.proof!.score || Date.parse(newsAnchor(b)!) - Date.parse(newsAnchor(a)!) || a.url.localeCompare(b.url));
    const path = join(archiveDir(dir), key + ".json");
    if (!selected.length) { await rm(path, { force: true }); continue; }
    const old = saved.find(e => e.key === key);
    if (JSON.stringify(old?.selected) === JSON.stringify(selected)) continue;
    const tmp = join(archiveDir(dir), randomUUID() + ".tmp");
    try {
      await writeFile(tmp, JSON.stringify({ key, recordedAt: now.toISOString(), selected }), { flag: "wx", mode: 0o600 });
      await rename(tmp, path);
    } finally { await rm(tmp, { force: true }); }
  }
}

function periodEditions(closed: Edition[], kind: "weekly" | "monthly", today: string): ReaderEdition[] {
  const periodKey = (date: string) => kind === "weekly" ? isoWeekLabel(date) : date.slice(0, 7);
  const groups = new Map<string, Edition[]>();
  for (const day of closed) {
    const key = periodKey(day.key);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(day);
  }
  return Array.from(groups, ([key, days]) => {
    const selected = days.flatMap(day => day.selected);
    const recordedAt = new Date(Math.max(...days.map(day => Date.parse(day.recordedAt)))).toISOString();
    return { key, recordedAt, selected, period: { dailyKeys: days.map(day => day.key), accumulating: key === periodKey(today) } };
  });
}

async function closedEditions(dir: string, now: Date) {
  const [saved, snapshot] = await Promise.all([readEditions(dir), readLocalSnapshot(dir)]);
  await previousSelections(dir, snapshot, saved, now);
  const validate = verifiedArchive(snapshot, now);
  const closed = snapshot.scoreState !== "unavailable" ? saved.flatMap(issue => {
    if (cutoff(issue.key) > now.getTime() || Date.parse(issue.recordedAt) > now.getTime()) return [];
    const selected = issue.selected.flatMap(c => {
      const verified = validate(c);
      return verified && issueKey(newsAnchor(verified)!) === issue.key ? [verified] : [];
    });
    return selected.length ? [{ ...issue, selected }] : [];
  }) : [];
  return {closed, snapshot};
}

export async function searchEditions(dir: string, keywords: string, requestedPage: string, omitRecent: boolean, now = new Date()): Promise<EditionSearchResponse> {
  const {query, matches: matchesText} = keywordSearch(keywords);
  const {closed, snapshot} = await closedEditions(dir, now);
  const seen = new Set(omitRecent ? snapshot.articles.filter(r => isRecentPublishedNews(r, now)).map(r => r.url) : []);
  const matches = [];
  for (const edition of closed) for (const entry of edition.selected) {
    if (seen.has(entry.url)) continue;
    const brief = merchantBrief(entry.url, entry.sourceExcerpt ?? entry.summary);
    const title = brief?.title ?? entry.title, summary = brief?.summary ?? entry.summary;
    if (!matchesText([title, summary, entry.title, entry.source, edition.key].join(" "))) continue;
    seen.add(entry.url);
    matches.push({edition: edition.key, anchor: "r-" + localArticleId(entry.url), title, summary, source: entry.source, url: entry.url});
  }
  const size = 20, pageCount = Math.max(1, Math.ceil(matches.length / size));
  const page = Math.min(pageCount, Math.max(1, Number.isSafeInteger(+requestedPage) ? +requestedPage : 1));
  return {query, page, pageCount, total: matches.length, items: matches.slice((page-1)*size, page*size)};
}

export type EditionSearch = EditionSearchResponse;

async function localDailyState(dir: string, snapshot: Snapshot, now: Date): Promise<NonNullable<ReportLatestPage["localDailyState"]>> {
  const scoredAt = Date.parse(snapshot.scoredAt ?? "");
  const latestBatchAt = Math.max(Date.parse(snapshot.checkedAt ?? "") || 0, scoredAt || 0);
  const { days } = await readerUpdateHistory(dir, now);
  const latest = days.find(day => day.latest)?.latest;
  if (latest?.interrupted && Date.parse(latest.observedAt) > latestBatchAt) {
    return latest.interrupted === "collection" ? "source_incomplete" : "scoring_incomplete";
  }
  const subscriptions = snapshot.channels.filter(channel => !channel.refreshMode);
  if (!subscriptions.length) return "waiting";
  if (subscriptions.some(channel => channel.status === "error")) return "source_incomplete";
  if (snapshot.scoreState !== "complete" || !Number.isFinite(scoredAt)) return "scoring_incomplete";
  if (snapshot.articles.some(row => row.feedActive && (row.status === "failed" || (row.status === "unscored" && row.threshold !== null)))) {
    return "scoring_incomplete";
  }
  return "complete";
}

export async function localReportResponse(dir: string, kind: string, tail = "", now = new Date()) {
  if (kind !== "daily" && kind !== "weekly" && kind !== "monthly") return null;
  const {closed, snapshot} = await closedEditions(dir, now);
  const all: ReaderEdition[] = kind === "daily" ? closed : periodEditions(closed, kind, beijingDate(now));
  const brief = (c: Clipping) => merchantBrief(c.url, c.sourceExcerpt ?? c.summary);
  const index = (entries: Edition[]): ReportIndexEntry[] => entries.map(e => ({
    key: e.key, issueNumber: all.length - all.indexOf(e), title: brief(e.selected[0]!)?.title ?? e.selected[0]!.title, count: e.selected.length,
  }));
  if (tail === "") return { kind, items: index(all) };
  if (tail.startsWith("navigation/") && /^(\d{4}-\d\d-\d\d|\d{4}-W\d\d|\d{4}-\d\d)$/.test(tail.slice(11))) return { items: index(all) };
  if (kind === "daily" && tail.startsWith("months/") && monthRange(tail.slice(7))) return { items: index(all.filter(e => e.key.startsWith(tail.slice(7)))) };
  const latest = tail === "latest-page";
  const readable = snapshot.articles.filter(r => isPublishedNews(r, now));
  const linked = new Set(readable.map(r => r.url));
  const citationSummary = (c: Clipping) => {
    const summary = brief(c)?.summary || c.summary || null;
    const quote = c.firstParty && c.officialEvent && c.sourceExcerpt && reviewedRuleQuote(c.url, c.sourceExcerpt);
    return quote ? `官方原文：“${quote}” ${summary ?? ""}`.trimEnd() : summary;
  };
  const cite = (c: Clipping): ReportCitation => ({
    sectionAnchor: "r-" + localArticleId(c.url),
    itemId: linked.has(c.url) ? localArticleId(c.url) : null,
    title: brief(c)?.title ?? c.title, summary: citationSummary(c), sourceName: c.source, sourceUrl: c.url, sourceIconUrl: null,
    firstParty: c.firstParty, publishedAt: c.publishedAt, available: true,
  });
  const nextKey = issueKey(now.toISOString());
  const pending = latest && kind === "daily"
    ? readable.filter(r => issueKey(newsAnchor(r)!) === nextKey).sort(scoreFirst).map(r => cite(clip(r))) : [];
  const listing = { index: index(all), ...(pending.length && { pendingSelections: {
    cutoffAt: new Date(cutoff(nextKey)).toISOString(), items: pending,
  } }) };
  const issue = latest ? all[0] : all.find(e => e.key === tail);
  if (!issue) {
    if (!latest) return null;
    return { report: null, ...listing, ...(kind === "daily" && !pending.length && { localDailyState: await localDailyState(dir, snapshot, now) }) };
  }
  const selected = issue.selected.map(cite);
  const lead = selected[0]!;
  const pos = all.indexOf(issue);
  const report: ReportDetail = {
    kind, key: issue.key, issueNumber: all.length - pos, title: lead.title, generatedAt: issue.recordedAt,
    lead: { title: lead.title, leadParagraph: lead.summary ?? "" }, leadItemId: lead.itemId, overview: null, highlights: selected.slice(0, 4),
    sections: [{ label: "本期精选", summary: null, items: selected }],
    flashes: [], cover: null, metrics: { selectedCount: selected.length, sourcesCount: new Set(selected.map(c => c.sourceName)).size },
    readingMinutes: Math.max(1, Math.ceil(issue.selected.reduce((sum, c) => sum + c.title.length + c.summary.length, 0) / 450)),
    prev: all[pos + 1]?.key ?? null, next: all[pos - 1]?.key ?? null,
    localEdition: { cutoffTime: EDITION_TIMES.daily, selectedCount: selected.length, period: issue.period },
  };
  return latest ? { report, ...listing } : report;
}
