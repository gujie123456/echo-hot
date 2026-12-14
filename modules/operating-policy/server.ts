import { z } from "zod";
import { adminHandler } from "@aihot/api/routes/admin-auth";
import { audit } from "@aihot/backend/audit";
import { sql } from "@aihot/backend/db";
import type { ServerModule } from "@aihot/backend/modules";
import { overview, recordInfrastructure, rememberBlock, reserve, saveTariff, settle, tariffInput, unlock } from "./budget.ts";
import { operatingFindings, retainOperatingData } from "./operations.ts";

const reason = z.string().trim().min(5).max(1000);
const evidence = z.string().trim().min(20).max(10_000);
const money = z.number().int().min(0).max(1_000_000_000_000);

const module: ServerModule = {
  name: "operating-policy",
  on: { paidRequestClaimed: reserve, paidRequestBlocked: rememberBlock },
  alerts: operatingFindings,
  retention: retainOperatingData,
  http(app) {
    const base = "/api/admin/operating-policy";
    app.get(base, adminHandler(async () => overview()));
    app.post(`${base}/prices`, adminHandler(async (req, _reply, admin) => saveTariff(tariffInput.parse(req.body), admin.name)));
    app.post(`${base}/reconcile`, adminHandler(async (req, _reply, admin) => {
      const value = z.object({ attemptId: z.number().int().positive(), amountMicros: money, evidence, reason }).strict().parse(req.body);
      return settle(value.attemptId, value.amountMicros, value.evidence, admin.name, value.reason);
    }));
    app.post(`${base}/unlock`, adminHandler(async (req, _reply, admin) => unlock(admin.name, z.object({ reason }).strict().parse(req.body).reason)));
    app.post(`${base}/infrastructure`, adminHandler(async (req, _reply, admin) => {
      const value = z.object({ amountMicros: money, incurredAt: z.iso.datetime({ offset: true }), evidence }).strict().refine(v => new Date(v.incurredAt).getTime() <= Date.now(), "Cannot record a future bill").parse(req.body);
      const requestId = z.uuid().parse(req.headers["idempotency-key"]);
      return recordInfrastructure(value.amountMicros, value.incurredAt, value.evidence, admin.name, requestId);
    }));
    app.post(`${base}/restore-drill`, adminHandler(async (req, _reply, admin) => {
      const value = z.object({ completedAt: z.iso.datetime({ offset: true }), durationMinutes: z.number().positive().max(10_080), evidence, reason }).strict()
        .refine(v => new Date(v.completedAt).getTime() <= Date.now(), "Cannot certify a future drill").parse(req.body);
      return sql.begin(async tx => {
        const [before] = await tx`SELECT value FROM settings WHERE key='echo.restore-drill.last' FOR UPDATE`;
        await tx`INSERT INTO settings(key,value,updated_by) VALUES ('echo.restore-drill.last',${tx.json(value)},${admin.name}) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()`;
        await audit(admin.name,"operating-policy.restore-drill","backup",value.reason,before?.value ?? null,value,{ db: tx });
        return { recorded: true, meetsRto: value.durationMinutes <= 240 };
      });
    }));
  },
};
export default module;
