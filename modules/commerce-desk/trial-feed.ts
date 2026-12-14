import type { FastifyInstance } from "fastify";
import { escapeXml } from "@aihot/backend/lib/text";
import { rssChannel } from "@aihot/backend/publication/feeds";
import { siteUrl } from "@aihot/backend/publication/links";
import { publishedReferences } from "@aihot/backend/publication/reference-archive";
import { SITE } from "@aihot/site";
import { sendFeed } from "../../apps/api/src/routes/feeds.ts";
import { applications } from "./applications.ts";
import { trialPreviews } from "./editions.ts";

const path = "/feed/commerce-trials.xml";

export function trialFeed(now = new Date()) {
  const entries = trialPreviews(publishedReferences(applications, now));
  const items = entries.map(entry => {
    const url = escapeXml(siteUrl("/commerce-ai?app=" + encodeURIComponent(entry.slug) + "#field-test"));
    return `    <item>
      <title>${escapeXml(entry.question)}</title>
      <link>${url}</link>
      <guid isPermaLink="true">${url}</guid>
      <pubDate>${new Date(entry.reportedAt).toUTCString()}</pubDate>
      <description>${escapeXml(entry.result + " " + entry.limitation)}</description>
    </item>`;
  });
  return rssChannel({ title: SITE.name + " · 电商 AI 实测", description: "本站实际完成的商家实验、比较结果与适用范围。按实测发布时间更新。",
    homePath: "/commerce-ai?tested=1#cases", selfPath: path, ttl: 60 }, items);
}

export function registerTrialFeed(app: FastifyInstance) {
  app.options(path, (_req, reply) => reply.code(204).header("Allow", "GET, HEAD, OPTIONS").send());
  app.get(path, (req, reply) => sendFeed(req, reply, trialFeed(), "public, max-age=60, must-revalidate"));
}
