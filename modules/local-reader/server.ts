import { timingSafeEqual } from "node:crypto";
import { isAbsolute } from "node:path";
import { adminHandler } from "@aihot/api/routes/admin-auth";
import { q } from "@aihot/api/routes/admin";
import { defineServerModule } from "@aihot/backend/modules";
import { InvalidCursorError } from "@aihot/backend/lib/cursor";
import { itemAvailability } from "@aihot/backend/publication/availability";
import { ARTICLE_ID_PATTERN } from "@aihot/contracts/taxonomy";
import { nativeAvailability, nativeDetail, nativePool, nativeTimeline } from "./front.ts";
import { nativeHot, nativeStory } from "./hot.ts";
import { nativeTopic, nativeTopics } from "./topics.ts";
import { localReportResponse, readerSnapshot, searchEditions } from "./reports.ts";
import { localAgenda } from "./agenda.ts";
import { isRecentPublishedNews } from "./publication.ts";
import { localArticleId } from "./article.ts";
import { latestFirst, localReaderView } from "./snapshot.ts";
import { platformOriginals } from "./platform-originals.ts";
import { retailDesks } from "./retail-desks.ts";
import { readerUpdateHistory } from "./update-history.ts";

export default (practicePlatforms: (now: Date) => readonly string[]) => defineServerModule({
  name: "local-reader",
  http(app) {
    const dir = process.env.ECHO_LOCAL_READER_DIR;
    if (process.env.AIHOT_ENVIRONMENT !== "local-demo" || process.env.API_HOST !== "127.0.0.1" || !dir || !isAbsolute(dir)) return;
    const topicsForReader = (now = new Date()) => nativeTopics(dir, now, practicePlatforms(now));
    app.get("/api/admin/local-reader", adminHandler(async (request) => localReaderView(dir, q(request))));

    // Internal projections are never advertised in module.apiPaths. The web
    // server supplies this credential only for recognized local reader reads.
    const token = process.env.ECHO_LOCAL_FRONT_TOKEN;
    if (!token) return;
    const expected = Buffer.from(token);
    app.register(async reader => {
      reader.addHook("onRequest", async (req, reply) => {
        reply.header("Cache-Control", "private, no-store");
        const header = req.headers["x-echo-local-front"];
        const incoming = typeof header === "string" ? Buffer.from(header) : null;
        const peer = req.raw.socket.remoteAddress;
        if ((peer !== "127.0.0.1" && peer !== "::ffff:127.0.0.1") || incoming?.length !== expected.length || !timingSafeEqual(incoming, expected)) {
          return reply.code(404).send();
        }
      });
      reader.addHook("preHandler", async (req, reply) => {
        if (Object.values(q(req)).some(value => typeof value !== "string")) return reply.code(400).send();
      });
      reader.setErrorHandler((error, _req, reply) => {
        if (error instanceof InvalidCursorError || error instanceof RangeError) return reply.code(400).send();
        throw error;
      });
      reader.get("/retail-desks", async (req, reply) => {
        const { platform, page, range, section, q: keywords } = q(req);
        return await retailDesks(dir, platform ?? "", page ?? "1", new Date(), range, section, keywords) ?? reply.code(404).send();
      });
      reader.get("/platform-originals", async (req, reply) => await platformOriginals(dir, q(req)) ?? reply.code(404).send());
      reader.get("/merchant-agenda", () => localAgenda(dir));
      reader.get("/timeline", req => nativeTimeline(dir, q(req)));
      reader.get("/pool", req => nativePool(dir, q(req)));
      reader.get("/hot", () => nativeHot(dir));
      reader.get<{ Params: { id: string } }>("/stories/:id", async (req, reply) =>
        await nativeStory(dir, req.params.id) ?? reply.code(404).send());
      reader.get<{ Params: { id: string } }>("/stories/:id/followups", async (req, reply) => {
        const story = await nativeStory(dir, req.params.id);
        if (!story) return reply.code(404).send();
        const items = story.developments.filter(fact => fact.representative.selected).map(({ factId, representative }) => ({
          factId, representative: { id: representative.id, title: representative.title, source: { name: representative.source.name }, timelineAt: representative.publishedAt },
        }));
        return { items, more: false };
      });
      reader.get("/stats", async () => {
        const [snapshot, index] = await Promise.all([readerSnapshot(dir, new Date()), localReportResponse(dir, "daily")]);
        const now = new Date();
        const published = snapshot.articles.filter(row => isRecentPublishedNews(row, now)).sort(latestFirst);
        const names = new Set(snapshot.channels.map(channel => channel.source));
        return {
          sources: names.size, items: published.length, selected: published.length,
          dailies: index && "items" in index && index.items ? index.items.length : 0,
          sourceKinds: {}, day: null,
          sampleSources: Array.from(names, name => ({ name, kind: "subscription", heatOnly: false })),
          latest: published.slice(0, 6)
            .map(a => ({ id: localArticleId(a.url), title: a.title, source: a.source })),
        };
      });
      reader.get("/topics", () => topicsForReader());
      reader.get<{ Params: { slug: string } }>("/topics/:slug", async (req, reply) =>
        await nativeTopic(dir, req.params.slug, Number(q(req).page ?? 1)) ?? reply.code(404).send());
      reader.get("/search/suggestions", async () => {
        const [topics, hot] = await Promise.all([topicsForReader(), nativeHot(dir)]);
        return {
          topics: topics.topics.map(({ slug, name, group }) => ({ slug, name, group })),
          hot: hot.entries.slice(0, 5).map(({ rank, story }) => ({ rank, title: story.title, to: `/story/${story.publicId}` })),
        };
      });
      reader.get("/reports/daily/search", req => {
        const query = q(req);
        return searchEditions(dir, query.q ?? "", query.page ?? "1", query.omitRecent === "1");
      });
      reader.get("/reports/daily/updates", () => readerUpdateHistory(dir));
      for (const route of ["/reports/:kind", "/reports/:kind/*"]) {
        reader.get<{ Params: { kind: string; "*"?: string } }>(route, async (req, reply) =>
          await localReportResponse(dir, req.params.kind, req.params["*"] ?? "") ?? reply.code(404).send());
      }
      reader.get("/items/availability", async req => {
        const ids = [...new Set((q(req).ids ?? "").split(",").filter(id => ARTICLE_ID_PATTERN.test(id)))].slice(0, 100);
        const local = ids.filter(id => id.startsWith("lr-"));
        const ordinary = ids.filter(id => !id.startsWith("lr-"));
        return { ...await itemAvailability(ordinary), ...await nativeAvailability(dir, local) };
      });
      for (const path of ["/items/:id", "/items/:id/original"]) {
        reader.get<{ Params: { id: string } }>(path, async (req, reply) => {
          if (!/^lr-[a-f0-9]{64}$/.test(req.params.id)) return reply.code(404).send();
          return await nativeDetail(dir, req.params.id) ?? reply.code(404).send();
        });
      }
    }, { prefix: "/internal/local-front" });
  },
});
