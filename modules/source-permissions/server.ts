import { defineServerModule } from "@aihot/backend/modules";
import { actorOf } from "@aihot/backend/admin/auth";
import { adminHandler } from "@aihot/api/routes/admin-auth";
import { bodyRetentionCondition, getPermission, listPermissions, permissionCondition, updatePermission } from "./permissions.ts";
import { eraseUnauthorizedMaterial, retainPaidResponse } from "./retention.ts";

export default defineServerModule({
  name: "source-permissions",
  sourceAccess: { condition: permissionCondition, bodyRetention: bodyRetentionCondition },
  canRetainPaidResponse: retainPaidResponse,
  http(app) {
    // Source permissions can expire between requests: no public response may outlive that check.
    app.addHook("onSend", async (_req, reply, payload) => {
      reply.header("Cache-Control", "no-store");
      reply.header("X-Accel-Expires", "0");
      return payload;
    });
    app.get("/api/admin/source-permissions", adminHandler(async () => ({ permissions: await listPermissions() })));
    app.get<{ Params: { id: string } }>("/api/admin/source-permissions/:id", adminHandler(async (req, reply) => {
      const value = await getPermission((req.params as { id: string }).id);
      return value ?? reply.code(404).send({ code: "not_found" });
    }));
    app.put<{ Params: { id: string } }>("/api/admin/source-permissions/:id", adminHandler(async (req, reply, admin) => {
      const value = await updatePermission((req.params as { id: string }).id, req.body, actorOf(admin), req.id);
      if (value) await eraseUnauthorizedMaterial();
      return value ?? reply.code(404).send({ code: "not_found" });
    }));
  },
  retention: eraseUnauthorizedMaterial,
});
