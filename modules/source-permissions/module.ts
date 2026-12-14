import type { ModuleDeclaration } from "@aihot/contracts/modules";

export default {
  name: "source-permissions",
  apiPaths: [/^\/api\/admin\/source-permissions(?:\/|$)/],
} satisfies ModuleDeclaration;
