import { dirname } from "node:path";
import { defineServerModule } from "@aihot/backend/modules";
import { actorOf } from "@aihot/backend/admin/auth";
import { Conflict } from "@aihot/backend/audit";
import { ReportQualityError } from "@aihot/backend/reports/quality";
import { adminHandler } from "@aihot/api/routes/admin-auth";
import { lastPublicationCycle } from "./cycle.ts";
import { editionOverview, repairEdition } from "./reports.ts";
import { collectionStatus } from "./collection.ts";

export default defineServerModule({
  name: "local-publication",
  http(app) {
    const dataDir = process.env.AIHOT_DATA_DIR;
    if (process.env.AIHOT_ENVIRONMENT !== "local-formal" || !dataDir) return;
    app.get("/api/admin/local-publication/availability", adminHandler(async () => ({ available: true })));
    app.get("/api/admin/local-publication/cycle", adminHandler(async (_req, reply) => {
      try { return await lastPublicationCycle(dirname(dataDir)); }
      catch (error) {
        app.log.error({ err: error }, "unable to read local publication cycle");
        return reply.code(503).send({ detail: "本机运行记录暂时无法读取。" });
      }
    }));
    app.get("/api/admin/local-publication/editions", adminHandler(async (req) => {
      const query = req.query as { day?: string };
      return editionOverview(query.day);
    }));
    app.get("/api/admin/local-publication/collection/:sourceId", adminHandler(async (req) =>
      collectionStatus((req.params as { sourceId: string }).sourceId)));
    app.post("/api/admin/local-publication/editions/repair", adminHandler(async (req, _reply, admin) => {
      try { return await repairEdition(req.body, actorOf(admin), req.id); }
      catch (error) {
        if (error instanceof ReportQualityError) throw new Conflict("恢复未通过原文与日期核对，请先更正相关稿件。");
        if (error instanceof Error && /nothing judged in its window|no daily entries in the period/.test(error.message)) {
          throw new Conflict("本期没有可用内容，仍保留暂停状态。");
        }
        throw error;
      }
    }));
  },
});
