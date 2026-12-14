// The backend's sockets for modules (modules/<name>/server.ts). The api and worker processes install the
// site's list when they start (site/modules/server.ts); the engine reads the sockets when it needs them and
// never imports a module, so it runs the same with none installed: the open-source edition, and the
// engine's own tests. Each socket names the engine file that reads it.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { WorkOptions } from "pg-boss";
import type { Candidate, SourceRow } from "./sources/types.ts";
import type { z } from "zod";
import type { Brand } from "@aihot/contracts/site";
import { sql, type Db } from "./db.ts";
import type { SourceCapability } from "@aihot/contracts/source-permissions";
import type { ReceiptRequest } from "./providers/receipts.ts";
import type { QueueOptions } from "./jobs/queue.ts";
import type { Finding } from "./notify/feishu.ts";
import type { Topic, TopicMember } from "./publication/topics.ts";

/** A cron schedule (Asia/Shanghai), recorded in job_runs like the engine's (apps/worker/src/schedules.ts). */
export interface Scheduled {
  name: string;
  cron: string;
  run: () => Promise<unknown>;
  missed?: "skip" | "once";
  /** Read when the worker starts, after the modules are installed: false removes the schedule and its execution queue; run history remains. */
  when?: () => boolean;
}

/** A model step (editorial/models.ts); its default model comes from site/models.ts, else `default`. */
export interface ModelStep {
  label: string;
  env: string;
  /** Receipt purposes it produces (for the admin statistics). */
  purposes: string[];
  /** The step needs a model that reads images. */
  vision?: boolean;
}

/**
 * Something Agents can ask: an address under /api/v1/agent (routes/agent.ts) and an MCP tool with the
 * same answer (routes/mcp.ts), named in the guide (publication/agent.ts) and in llms.txt.
 */
export interface AgentAbility {
  /** Address under /api/v1/agent: "/status". */
  path: string;
  /** Named in the guide's first sentence, after the engine's abilities: "服务状态". */
  title: string;
  /** The guide's table row: what the user wants to know. */
  ask: string;
  /** The Markdown answer. */
  answer: () => Promise<string>;
  etagPrefix: string;
  cacheControl: string;
  mcp: {
    /** The tool name after the site's prefix: "get_status". */
    tool: string;
    /** What the server's instructions say it is for: "for service status". */
    use: string;
    description: string;
    input: z.ZodObject;
    /** The text (the same answer) and the structured content. */
    run: (args: Record<string, unknown>) => Promise<{ text: string; structured: Record<string, unknown> }>;
  };
}

/** Lines of /llms.txt (publication/llms.ts), each placed in its section. */
export interface LlmsLines {
  /** The public API list, after the engine's news endpoints. */
  api?: string[];
  /** Polling rhythm, a clause each, before the RSS one ("X 每 10 分钟读一次 …；"). */
  pace?: string[];
  /** The site's main pages, after the topics. */
  pages?: string[];
  /** What the topics section's opening sentence goes on to say about the topic pages, a clause each after "；". */
  topics?: string[];
  /** Sentences after the access section's opening one. */
  access?: string[];
  /** The usage notes, after the engine's. */
  usage?: string[];
  /** Its clients built on the Agent guide, by name: the guide's line says Agents without them read it, and that they read it too. */
  guideClients?: string[];
  /** Ways in of its own beside MCP, RSS and the API, a line each after the guide's. */
  ways?: string[];
}

/**
 * A job queue of its own, beside the engine's (jobs/queue.ts): created with its options on first use, worked
 * by the worker (workModuleQueues), and filled with `enqueueOn`, which types the data by the queue.
 */
export interface ModuleQueue<T = never> {
  /** "<module>.<what>". */
  name: string;
  /** Policy, retries and expiry (pg-boss createQueue). */
  options: QueueOptions;
  /** How the worker takes its jobs (pg-boss work). */
  worker: WorkOptions;
  /** All jobs taken together (batchSize); a failure retries the whole batch. */
  run: (data: T[]) => Promise<unknown>;
}

export function defineQueue<T>(queue: ModuleQueue<T>): ModuleQueue<T> {
  return queue;
}

export interface SitemapEntry {
  loc: string;
  /** Stable public-content identity for update notifications; never rendered into the sitemap. */
  revision?: string;
  lastmod?: Date | null;
  changefreq?: string;
  priority?: number;
}

/**
 * What happened in the engine, for modules that act on it (`emit` below). A handler runs in the process
 * that made the change and, given one, inside its transaction.
 */
export interface EngineHooks {
  /** A claim can be refused atomically before paid network I/O. */
  paidRequestClaimed: (attempt: { request: ReceiptRequest; attemptId: number }, tx: Db) => Promise<void>;
  /** The claim rolled back; modules may persist their own refusal outside that transaction. */
  paidRequestBlocked: (failure: { request: ReceiptRequest; error: unknown }) => Promise<void>;
  /**
   * An article's public content changed; a former event is included when its membership moved.
   * `reduced`: something public is now shown less, as publication judged it (`PublishResult`).
   */
  articleChanged: (change: { id: string; kind: "detail" | "body" | "content"; reduced?: boolean; reason: string; previousStoryIds?: number[] }, tx: Db) => Promise<void>;
  /** A source's articles were published again after changing its public metadata or permissions. */
  sourceRepublished: (change: { sourceId: string }) => Promise<void>;
  /** A report was published, or what one shows changed. */
  reportsChanged: (change: { reason: string }, tx: Db) => Promise<void>;
  /** The api answered a request. Never awaited and must not throw. */
  requestAnswered: (req: FastifyRequest, reply: FastifyReply, path: string) => void;
  /**
   * A public exit took a client's request: "rss" (routes/feeds.ts, a feed is sent), "mcp" (routes/mcp.ts,
   * past its host and origin checks) or a module's own. Never awaited and must not throw.
   */
  exitServed: (exit: string, req: FastifyRequest) => void;
}

/** A use of sources a module declares (ServerModule.sourceUses). */
export interface SourceUse {
  /** Its name in the admin's source list. */
  label: string;
  /** The longest it lets its sources wait between reads, in minutes; a faster pace of their own stays. */
  minutes?: number;
}

/** What a topic page asks a module's part of it (publication/topics.ts loadTopicPage). */
export interface TopicPageAsk {
  topic: Topic;
  page: number;
  /** The topic's members, newest first, as the topic index read them (it is kept a minute). */
  members: readonly TopicMember[];
  /** What its `index` computed with that index. */
  index: unknown;
  /** The page's time. */
  now: Date;
}

/** A reminder in a JSON answer, as its top-level `notice`. */
export interface JsonNotice {
  notice: object;
  /** It depends on what shared caches do not tell apart (the User-Agent): the answer is then kept in none. */
  private?: boolean;
}

/** A reminder for the person behind a JSON request; the first module with one gives it. */
export interface RequestNotices {
  json: (req: FastifyRequest) => JsonNotice | null;
}

export interface ServerModule {
  /** Its folder under modules/. */
  name: string;
  /** Transactional permission to retain a paid response or raw failure. Every installed policy must agree. */
  canRetainPaidResponse?: (request: ReceiptRequest, db: Db) => Promise<boolean>;
  /** Current source rights, evaluated at acquisition, write, model-send and public-read boundaries. */
  sourceAccess?: {
    condition: (sourceId: ReturnType<typeof sql>, capability: SourceCapability, now: Date) => ReturnType<typeof sql>;
    bodyRetention?: (sourceId: ReturnType<typeof sql>, capturedAt: ReturnType<typeof sql>, now: Date) => ReturnType<typeof sql>;
  };
  /** Sources whose selected articles keep independent cards/seats without changing admission or event identity (publication/rules.ts, scope.ts). */
  independentSelectedSources?: readonly string[];
  /** Another account of an independent source's author, by source id: its post gives way to the article on the same news (events/cards.ts). */
  independentSelectedEchoes?: Readonly<Record<string, string>>;
  /** Its HTTP routes, and hooks on the app such as what to flush when it closes, registered before the engine's v1 fallbacks (apps/api/src/app.ts). */
  http?: (app: FastifyInstance) => void;
  agent?: {
    abilities?: AgentAbility[];
    /** The guide's "目前查不到的" list, after the engine's first entry. */
    unavailable?: string[];
    /** The guide's "请求" list (how to ask), after the engine's first entry. */
    requests?: string[];
  };
  llms?: () => Promise<LlmsLines> | LlmsLines;
  sitemap?: {
    /** After the stories. */
    entries?: () => Promise<SitemapEntry[]>;
  };
  models?: Record<string, ModelStep>;
  /** Cron schedules (the worker). */
  schedules?: Scheduled[];
  /** What is wrong now, for the owner's alerts (operations/alerts.ts), after the engine's problems. */
  alerts?: (now: number) => Promise<Finding[]>;
  /** Its share of the daily retention run (operations/retention.ts): what it deleted or aggregated. */
  retention?: (now: Date) => Promise<Record<string, unknown>>;
  on?: Partial<EngineHooks>;
  /** Topic pages (publication/topics.ts). */
  topics?: {
    /**
     * Its part of a topic page, under its name in TopicPage.modules; its web module draws it. The page names
     * reports only as they are now, so withdrawals and corrections apply although the index is a minute old.
     */
    page?: {
      /** Computed from every member of the topic index when the index is read, and kept with it. */
      index?: (members: readonly TopicMember[], now: Date) => Promise<unknown>;
      /**
       * The members it may name, read again with the page, and its part from them as they are now: one no
       * longer selected is missing, `topics` is its current membership. Null when it has no part on the page.
       * Work the part out inside `part`, from `current`: what `read` works out from `ask.members` is up to a
       * minute old, so a withdrawn or corrected report would stay on the page until the index is read again.
       */
      read: (ask: TopicPageAsk) => { recheck: string[]; part: (current: ReadonlyMap<string, TopicMember>) => unknown } | null;
    };
    /** Company marks by topic slug, drawn over the engine's monograms. */
    marks?: () => Promise<Record<string, Brand>>;
  };
  /**
   * Source kinds it collects in its own way (admin/sources.ts), by kind: `resumed` runs in the transaction
   * that enables a paused source of that kind, before its row is written; `fetchNow` takes over the admin's
   * manual fetch, and what it returns is recorded in the audit trail.
   */
  sourceKinds?: Record<string, {
    resumed?: (sourceId: string, tx: Db) => Promise<void>;
    fetchNow?: (source: { id: string; config: Record<string, unknown> }) => Promise<Record<string, unknown>>;
  }>;
  /** Site-registered web list readers whose publisher requires validation on each item. */
  webListAdapters?: { name: string; read: (source: SourceRow) => Promise<Candidate[]> }[];
  /**
   * Uses of sources besides the news pipeline, by name (sources.uses, sources/uses.ts): the module reads the
   * articles of the sources that name one itself, so nothing is collected twice.
   */
  sourceUses?: Record<string, SourceUse>;
  /** Lines of the Monday source-health report (operations/reports.ts), after the source counts. */
  sourceHealth?: (now: number) => Promise<string[]>;
  /** Job queues of its own (jobs/queue.ts). */
  queues?: ModuleQueue[];
  /** Follow-ups (level later), after the engine's (operations/alerts.ts). */
  followUps?: (now: number) => Promise<Finding[]>;
  /** Reminders for the person behind a JSON request (RequestNotices). */
  notices?: Partial<RequestNotices>;
  /** More keys a feedback sender is known by; a ban under any of them holds (operations/feedback.ts). */
  feedbackKeys?: (ip: string) => string[];
}

export function defineServerModule(module: ServerModule): ServerModule {
  return module;
}

let installed: readonly ServerModule[] = [];

/** Called once by each process's entry point, and by a module's tests for that module. */
export function installModules(modules: readonly ServerModule[]): void {
  installed = modules;
}

export function serverModules(): readonly ServerModule[] {
  return installed;
}

export function webListAdapter(name: unknown) {
  return installed.flatMap(module => module.webListAdapters ?? []).find(adapter => adapter.name === name);
}

export function sourceAccessEnabled(): boolean {
  return installed.some(m => !!m.sourceAccess);
}

/** No installed policy preserves the framework's previous behavior. Multiple policies intersect. */
export function sourceAccessCondition(sourceId: ReturnType<typeof sql>, capability: SourceCapability, now = new Date()): ReturnType<typeof sql> {
  let condition: ReturnType<typeof sql> = sql`TRUE` as ReturnType<typeof sql>;
  for (const module of installed) if (module.sourceAccess) condition = sql`(${condition}) AND (${module.sourceAccess.condition(sourceId, capability, now)})`;
  return condition;
}

export function sourceBodyRetentionCondition(sourceId: ReturnType<typeof sql>, capturedAt: ReturnType<typeof sql>, now = new Date()): ReturnType<typeof sql> {
  return sql`${sourceAccessCondition(sourceId, "store_body", now)} AND ${sourceRetentionAgeCondition(sourceId, capturedAt, now)}`;
}

function sourceRetentionAgeCondition(sourceId: ReturnType<typeof sql>, capturedAt: ReturnType<typeof sql>, now = new Date()): ReturnType<typeof sql> {
  let condition: ReturnType<typeof sql> = sql`TRUE` as ReturnType<typeof sql>;
  for (const module of installed) if (module.sourceAccess?.bodyRetention) condition = sql`(${condition}) AND (${module.sourceAccess.bodyRetention(sourceId, capturedAt, now)})`;
  return condition;
}

export class SourceAccessDenied extends Error {
  code = "source_permission_denied";
  status = 403;
  constructor(sourceId: string, capability: SourceCapability) {
    super(`Source ${sourceId} is not currently authorized for ${capability}`);
  }
}

export async function assertSourceAccess(sourceId: string, capability: SourceCapability, opts: { db?: Db; now?: Date } = {}): Promise<void> {
  if (!sourceAccessEnabled()) return;
  const db = opts.db ?? sql;
  if (db !== sql) await db`SELECT id FROM sources WHERE id = ${sourceId} FOR SHARE`;
  const [allowed] = await db`SELECT 1 WHERE ${sourceAccessCondition(sql`${sourceId}::text`, capability, opts.now)}`;
  if (!allowed) throw new SourceAccessDenied(sourceId, capability);
}

export async function sourceAccessAllowed(sourceId: string, capability: SourceCapability, opts: { db?: Db; now?: Date } = {}): Promise<boolean> {
  try { await assertSourceAccess(sourceId, capability, opts); return true; }
  catch (error) { if (error instanceof SourceAccessDenied) return false; throw error; }
}

export async function canRetainPaidResponse(request: ReceiptRequest, db: Db): Promise<boolean> {
  for (const module of installed) if (module.canRetainPaidResponse && !await module.canRetainPaidResponse(request, db)) return false;
  return true;
}

/** Explicit provider provenance, resolved before claiming a paid call and again before its network callback. */
export async function providerSourceIds(input: { sourceIds?: readonly string[]; articleIds?: readonly string[] }, capability: "collect" | "fetch_body"): Promise<string[]> {
  const ids = new Set(input.sourceIds ?? []);
  const articles = [...new Set(input.articleIds ?? [])];
  const rows = articles.length ? await sql<{ id: string; source_id: string }[]>`SELECT id, source_id FROM articles WHERE id = ANY(${articles}::text[])` : [];
  if (sourceAccessEnabled() && rows.length !== articles.length) throw new SourceAccessDenied("unknown provenance", capability);
  for (const row of rows) ids.add(row.source_id);
  if (sourceAccessEnabled() && !ids.size) throw new SourceAccessDenied("unknown provenance", capability);
  for (const id of ids) await assertSourceAccess(id, capability);
  return [...ids];
}

export async function assertArticleSourceAccess(articleIds: readonly string[], capability: SourceCapability, opts: { db?: Db } = {}): Promise<void> {
  if (!sourceAccessEnabled()) return;
  const ids = [...new Set(articleIds)];
  const db = opts.db ?? sql;
  const rows = ids.length ? await db<{ id: string; source_id: string }[]>`SELECT id, source_id FROM articles WHERE id = ANY(${ids}::text[])` : [];
  if (!ids.length || rows.length !== ids.length) throw new SourceAccessDenied("unknown provenance", capability);
  for (const row of rows) await assertSourceAccess(row.source_id, capability, opts);
  if (capability === "store_body" || capability === "send_model") {
    const [expired] = await db`SELECT 1 FROM articles guarded_article WHERE guarded_article.id = ANY(${ids}::text[]) AND NOT (${capability === "store_body" ? sourceBodyRetentionCondition(sql`guarded_article.source_id`, sql`guarded_article.discovered_at`) : sourceRetentionAgeCondition(sql`guarded_article.source_id`, sql`guarded_article.discovered_at`)}) LIMIT 1`;
    if (expired) throw new SourceAccessDenied("body retention expired", capability);
  }
}

/** Callers include every source represented in a prompt, not just its primary article. */
export async function assertModelSourceAccess(input: { subject: string; sourceIds?: readonly string[]; articleIds?: readonly string[]; images?: boolean }): Promise<string[]> {
  const enabled = sourceAccessEnabled();
  const ids = new Set(input.sourceIds ?? []);
  const articleIds = [...new Set(input.articleIds ?? [])];
  const article = /^article:([^@:#]+)/.exec(input.subject)?.[1];
  if (article) articleIds.push(article);
  if (articleIds.length) {
    await assertArticleSourceAccess(articleIds, "send_model");
    const rows = await sql<{ id: string; source_id: string; quoted_url: string | null }[]>`SELECT id, source_id, x_post->'quoted'->>'url' AS quoted_url FROM articles WHERE id = ANY(${articleIds}::text[])`;
    if (enabled && rows.length !== new Set(articleIds).size) throw new SourceAccessDenied("unknown provenance", "send_model");
    for (const row of rows) {
      ids.add(row.source_id);
      if (row.quoted_url) {
        const [quoted] = await sql<{ id: string; source_id: string }[]>`SELECT id, source_id FROM articles WHERE url = ${row.quoted_url} OR x_post->>'tweetId' = substring(${row.quoted_url} from '/status/([0-9]+)') LIMIT 1`;
        if (!quoted && enabled) throw new SourceAccessDenied("unknown quoted provenance", "send_model");
        if (quoted) { await assertArticleSourceAccess([quoted.id], "send_model"); ids.add(quoted.source_id); }
      }
    }
  }
  // The quoting account's rights never authorize someone else's quoted words.
  const quote = /^quote:([0-9]+)$/.exec(input.subject)?.[1];
  if (quote) {
    const originals = await sql<{ id: string; source_id: string }[]>`SELECT id, source_id FROM articles WHERE x_post->>'tweetId' = ${quote} OR substring(url from '/status/([0-9]+)') = ${quote}`;
    if (!originals.length && enabled) throw new SourceAccessDenied("unknown quoted provenance", "send_model");
    if (originals.length) await assertArticleSourceAccess(originals.map(row => row.id), "send_model");
    for (const row of originals) ids.add(row.source_id);
  }
  if (enabled && !ids.size) throw new SourceAccessDenied("unknown provenance", "send_model");
  for (const id of ids) {
    await assertSourceAccess(id, "send_model");
    if (input.images) await assertSourceAccess(id, "use_images");
  }
  return [...ids];
}

/** The first installed module's reminder for the person behind this request, at this exit. */
export function requestNotice<K extends keyof RequestNotices>(exit: K, ...args: Parameters<RequestNotices[K]>): ReturnType<RequestNotices[K]> | null {
  for (const m of installed) {
    const ask = m.notices?.[exit] as ((...a: Parameters<RequestNotices[K]>) => ReturnType<RequestNotices[K]>) | undefined;
    const notice = ask?.(...args);
    if (notice) return notice;
  }
  return null;
}

/** Tells every installed module that handles it, one after another. */
export async function emit<K extends Exclude<keyof EngineHooks, "requestAnswered" | "exitServed">>(hook: K, ...args: Parameters<EngineHooks[K]>): Promise<void> {
  for (const m of installed) {
    const handler = m.on?.[hook] as ((...a: Parameters<EngineHooks[K]>) => Promise<void>) | undefined;
    if (handler) await handler(...args);
  }
}
