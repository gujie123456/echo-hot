import { defineServerModule } from "@aihot/backend/modules";
import { publishedReferences } from "@aihot/backend/publication/reference-archive";
import { merchantAgenda } from "@aihot/backend/publication/merchant-agenda";
import { operatingDates } from "@aihot/industry/operating-dates";
import { readCommerceAiReleases } from "./ai-release-notes.ts";
import { readEuMarketplaceNotices } from "./eu-marketplace-notices.ts";
import { readNbsRetailReleases } from "./nbs-retail.ts";
import { readSamrEcommerceRules } from "./samr-ecommerce-rules.ts";
import { readOttomBenchmark } from "./ottom-benchmark.ts";
import { readCpscOnlineRecalls, readMinistryOriginals, readHongKongProductNotices, readOpssMarketplaceRemovals,
  readRappelConsoOnlineRecalls } from "./regulatory-feeds.ts";
import { registerTrialFeed } from "./trial-feed.ts";
import { applications } from "./applications.ts";
import type { CommerceAIResponse } from "./types.ts";

export default defineServerModule({
  name: "commerce-desk",
  webListAdapters: [
    { name: "mofcom_originals", read: readMinistryOriginals },
    { name: "nbs_retail_releases", read: readNbsRetailReleases },
    { name: "samr_ecommerce_rules", read: readSamrEcommerceRules },
    { name: "hk_product_notices", read: readHongKongProductNotices },
    { name: "cpsc_online_recalls", read: readCpscOnlineRecalls },
    { name: "opss_marketplace_removals", read: readOpssMarketplaceRemovals },
    { name: "eu_marketplace_notices", read: readEuMarketplaceNotices },
    { name: "ottom_checkout_benchmark", read: readOttomBenchmark },
    { name: "rappelconso_online_recalls", read: readRappelConsoOnlineRecalls },
    { name: "commerce_ai_releases", read: readCommerceAiReleases },
  ],
  http(app) {
    registerTrialFeed(app);
    app.get("/api/site/merchant-agenda", () => merchantAgenda(operatingDates));
    app.get("/api/site/commerce-ai", (): CommerceAIResponse => ({ items: publishedReferences(applications) }));
  },
});
