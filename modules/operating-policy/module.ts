import { defineModule } from "@aihot/contracts/modules";

export default defineModule({
  name: "operating-policy",
  apiPaths: [/^\/api\/admin\/operating-policy(?:\/|$)/],
});
