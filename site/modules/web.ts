// What the site's modules add to the web pages (site/modules/index.ts).
import type { WebModule } from "@aihot/web/modules";

import commerceDesk from "../../modules/commerce-desk/web.tsx";

export const WEB_MODULES: readonly WebModule[] = [commerceDesk];
