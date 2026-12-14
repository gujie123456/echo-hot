// The backend of the site's modules, installed by the api and the worker when they start (site/modules/index.ts).
import type { ServerModule } from "@aihot/backend/modules";
import { publishedReferences } from "@aihot/backend/publication/reference-archive";

import sourcePermissions from "@echo-hot/source-permissions/server";
import operatingPolicy from "@echo-hot/operating-policy/server";

import localReader from "../../modules/local-reader/server.ts";
import commerceDesk from "../../modules/commerce-desk/server.ts";
import { applications } from "../../modules/commerce-desk/applications.ts";
import localPublication from "../../modules/local-publication/server.ts";

export const SERVER_MODULES: readonly ServerModule[] = [
  sourcePermissions, operatingPolicy,
  localReader(now => publishedReferences(applications, now).map(entry => entry.platform)),
  commerceDesk, localPublication,
];
