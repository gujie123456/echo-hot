import type { ModuleDeclaration } from "@aihot/contracts/modules";

export default {
  name: "local-publication",
  apiPaths: [/^\/api\/admin\/local-publication(?:\/|$)/],
} satisfies ModuleDeclaration;
