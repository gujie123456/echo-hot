// The modules this site runs (modules/<name>/, see docs/architecture.md). A module has a line in each list
// it has an entry for: here for its addresses (module.ts), in server.ts for its backend, in web.ts for its
// pages' parts. Each list keeps the order its entries appear in on the site.
import type { ModuleDeclaration } from "@aihot/contracts/modules";

import sourcePermissions from "@echo-hot/source-permissions";
import operatingPolicy from "@echo-hot/operating-policy";

import localReader from "../../modules/local-reader/module.ts";
import commerceDesk from "../../modules/commerce-desk/module.ts";
import localPublication from "../../modules/local-publication/module.ts";

export const MODULES: readonly ModuleDeclaration[] = [sourcePermissions, operatingPolicy, localReader, commerceDesk, localPublication];
