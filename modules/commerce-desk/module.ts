import { defineModule } from "@aihot/contracts/modules";

export default defineModule({
  name: "commerce-desk",
  apiPaths: [/^\/api\/site\/(?:commerce-ai|merchant-agenda)$/],
});
