import { defineModule } from "@aihot/contracts/modules";

export default defineModule({
  name: "local-reader",
  apiPaths: [/^\/api\/admin\/local-reader$/],
});
