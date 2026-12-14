// Register narrowly scoped regulator publications through the normal source and permission APIs.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { googleCommerceNotes, adobeAdvertisingNotes, adobeAdvertisingLicense, adobePaymentsNotes, adobePaymentsPage, adobeCommerceLicense, bagistoNotes, bagistoLicense, bagistoReleasePage, shopwareReleasesPage, shopwareLicense, shopwareNotes, vercelShopReleasesPage } from "../../modules/commerce-desk/ai-release-notes.ts";
import { adobeVipNotes, adobeVipPage } from "../../modules/commerce-desk/ai-release-notes.ts";
import { sellerSheetNotes, sellerSheetPage } from "../../modules/commerce-desk/ai-release-notes.ts";
import { woocommerceDirectory } from "../../modules/commerce-desk/ai-release-notes.ts";
import { euMarketplaceIndex, euMarketplaceLicense, euMarketplaceNews } from "../../modules/commerce-desk/eu-marketplace-notices.ts";
import { nbsRetailIndex, nbsRetailTerms } from "../../modules/commerce-desk/nbs-retail.ts";
import { samrNetworkIndex, samrNetworkRules, samrWebsiteTerms } from "../../modules/commerce-desk/samr-ecommerce-rules.ts";
import { ottomBenchmarkData, ottomMethodology } from "../../modules/commerce-desk/ottom-benchmark.ts";
import { ottomBenchmarkPage, ottomCredit, ottomSourceName, woocommerceCredit, woocommerceSourceName, woocommerceTaggedFiles } from "@aihot/site/pages/licensed-source-credit.ts";
import { cpscRecalls, hongKongBulletins, opssMarketplaceRemovals, rappelConsoRecords, rappelConsoDataset,
  rappelConsoLicense } from "../../modules/commerce-desk/regulatory-feeds.ts";
import { createSource, updateSource } from "@aihot/backend/admin/sources";
import { installModules } from "@aihot/backend/modules";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { closeDb, sql } from "@aihot/backend/db";
import type { SourceCapability } from "@aihot/contracts/source-permissions";
import { getPermission, updatePermission } from "../../modules/source-permissions/permissions.ts";

const actor = "echo-public-sources";
const reviewedAt = "2026-11-07T09:00:00Z";
const expiresAt = "2027-11-07T09:00:00Z";

const federal = new URL("https://www.federalregister.gov/api/v1/documents.json");
federal.search = new URLSearchParams({ "conditions[term]": "e-commerce", order: "newest", per_page: "20" }).toString();
for (const agency of [
  "food-and-nutrition-administration", "federal-trade-commission",
  "u-s-customs-and-border-protection", "consumer-product-safety-commission",
]) {
  federal.searchParams.append("conditions[agencies][]", agency);
}
const uk = new URL("https://www.gov.uk/api/search.json");
uk.search = new URLSearchParams({
  q: "online retailers",
  filter_organisations: "competition-and-markets-authority",
  filter_content_store_document_type: "press_release",
  fields: "title,link,description,public_timestamp",
  count: "15",
  order: "-public_timestamp",
}).toString();

const letters = new URL(uk);
letters.searchParams.set("filter_content_store_document_type", "correspondence");
letters.searchParams.set("count", "5");

const firstPublicationDate = {
  publishedAtSelector: 'meta[name="govuk:first-published-at"]',
  publishedAtAuthoritative: true,
};
const ukEvidence = "GOV.UK 条款默认按 Open Government Licence v3.0 提供未另行标示的公共部门信息。限 CMA 官方新闻或公开信的标题与发布机构摘要；详情核对首发时间。Contains public sector information licensed under the Open Government Licence v3.0. 不收录第三方文件、商标、照片、徽记。 https://www.gov.uk/help/terms-conditions https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/";

export const publicSources = [
  {
    id: "echo-us-federal-register-commerce",
    name: "美国《联邦公报》",
    kind: "json_list",
    config: {
      url: federal.href, itemsPath: "results",
      titlePaths: ["title"], summaryPaths: ["abstract"], summaryIsBody: false, fetchPublicContent: false,
      publishedAtPath: "publication_date", publishedAtUtcOffset: "-05:00",
      externalIdPath: "document_number", urlTemplate: "{raw:html_url}",
      allowUrlPrefixes: ["https://www.federalregister.gov/documents/"],
      _aihot: { initialBackfillLimit: 12, initialBackfillMonths: 2 },
    },
    capabilities: ["collect", "store_body", "send_model", "publish_summary"],
    evidence: "美国国家档案馆说明 1 CFR 2.6 允许复制和再发布已刊登的联邦公报材料。本订阅使用已刊登文件的标题、机构摘要、原刊日和链接，不收录预公示文件、图像、徽记或站外材料。 https://www.archives.gov/federal-register/faqs",
  },
  {
    id: "echo-uk-cma-retail",
    name: "英国竞争与市场管理局（GOV.UK · OGL v3.0）",
    kind: "json_list",
    config: {
      url: uk.href, itemsPath: "results",
      titlePaths: ["title"], summaryPaths: ["description"], summaryIsBody: false, fetchPublicContent: false,
      sourceUpdatedAtPath: "public_timestamp", urlTemplate: "https://www.gov.uk{raw:link}",
      allowUrlPrefixes: ["https://www.gov.uk/government/news/"],
      detail: { ...firstPublicationDate, maxFetches: 15 },
      _aihot: { initialBackfillLimit: 12, initialBackfillMonths: 2 },
    },
    capabilities: ["collect", "fetch_body", "store_body", "send_model", "publish_summary"],
    evidence: ukEvidence,
  },
  {
    id: "echo-uk-cma-retailer-letters",
    name: "英国竞争与市场管理局 · 零售商公开信（GOV.UK · OGL v3.0）",
    kind: "json_list",
    config: {
      url: letters.href, itemsPath: "results",
      titlePaths: ["title"], summaryPaths: ["description"], summaryIsBody: false, fetchPublicContent: false,
      sourceUpdatedAtPath: "public_timestamp", urlTemplate: "https://www.gov.uk{raw:link}",
      allowUrlPrefixes: ["https://www.gov.uk/government/publications/"],
      detail: { ...firstPublicationDate, maxFetches: 5 },
      _aihot: { initialBackfillLimit: 5, initialBackfillMonths: 2 },
    },
    capabilities: ["collect", "fetch_body", "store_body", "send_model", "publish_summary"],
    evidence: ukEvidence,
  },
  {
    id: "echo-cn-mofcom-commerce",
    name: "文章来源：商务部网站",
    kind: "web_list",
    config: {
      url: "https://www.mofcom.gov.cn/", adapter: "mofcom_originals",
      allowUrlPrefixes: ["https://www.mofcom.gov.cn/syxwfb/art/", "https://www.mofcom.gov.cn/xwfb/", "https://www.mofcom.gov.cn/zwgk/zcfb/art/"],
      _aihot: { initialBackfillLimit: 8, initialBackfillMonths: 2 },
    },
    capabilities: ["collect", "fetch_body", "store_body", "send_model", "publish_summary"],
    evidence: "商务部网站声明规定转载原创材料须注明“文章来源：商务部网站”。只收逐篇明确标注原创、来源是商务部且有正式发布日期的电商或零售消息；评分使用原文正文段落，公开只展示摘要、署名与原文链接。 https://www.mofcom.gov.cn/fzlm/wzsm/index.html",
  },
  {
    id: "echo-cn-nbs-online-retail",
    name: "引自国家统计局网站 · www.stats.gov.cn",
    kind: "web_list",
    config: { url: nbsRetailIndex, adapter: "nbs_retail_releases", materialScope: "excerpt",
      fetchPublicContent: false, allowUrlPrefixes: ["https://www.stats.gov.cn/sj/zxfb/"],
      _aihot: { initialBackfillLimit: 3, initialBackfillMonths: 3 } },
    capabilities: ["collect", "fetch_body", "store_body", "send_model", "publish_summary"],
    reviewedAt: "2026-11-23T10:17:00Z", expiresAt: "2027-11-23T10:17:00Z",
    evidence: "国家统计局正式提供最新发布 RSS。服务条款第三节允许下载与使用官方统计数据，第二节仅允许以新闻性或资料性公共免费信息为目的合理善意引用，要求醒目署名和站址。只读取国家统计局同域月度社会消费品零售总额原稿内的全国网上零售数字、对应同比和口径说明，保留原刊日期，给模型的只有这些节选。不收个人署名、转载、授权限制、图片、附件或其他稿件，不提供全文或再授权。公开输出仅为具名免费资料摘要，未取得专项 AI 或收费传播授权。 https://www.stats.gov.cn/wzgl/rss/ " + nbsRetailTerms,
  },
  {
    id: "echo-cn-samr-ecommerce-rules",
    name: "国家市场监督管理总局 · 网监司（规章摘要）",
    kind: "web_list",
    config: { url: samrNetworkIndex, adapter: "samr_ecommerce_rules", materialScope: "excerpt",
      fetchPublicContent: false, allowUrlPrefixes: [samrNetworkRules],
      _aihot: { initialBackfillLimit: 3, initialBackfillMonths: 12 } },
    capabilities: ["collect", "fetch_body", "store_body", "send_model", "publish_summary"],
    reviewedAt: "2026-11-24T02:02:00Z", expiresAt: "2027-11-24T02:02:00Z",
    evidence: "《中华人民共和国著作权法》第五条不适用于法律、法规及其他具有立法、行政、司法性质的正式文件。仅检查总局网监司首页规章制度栏中带总局令号、正式公布日和施行日的电商部门规章。保留必要条文供评分，公开只展示独立摘要、总局署名和原文链接。遵守网站声明，不商业性原样转载、篡改或传播第三方内容。不采新闻、解读、征求意见稿、图片、附件或全文；未获得另行的批量转载授权。 https://www.ncac.gov.cn/xxfb/flfg/flfg_532/202103/t20210309_50530.html " + samrWebsiteTerms,
  },
  {
    id: "echo-hk-postal-services",
    name: "香港政府新闻处（香港开放数据平台，版权属香港特区政府）",
    kind: "rss",
    config: {
      feedUrl: "https://www.info.gov.hk/gia/rss/general_zh.xml", summaryIsBody: true,
      allowUrlPrefixes: ["https://www.info.gov.hk/gia/general/"],
      ingestNoiseFilter: {
        requireTitleAny: ["郵遞服務", "郵政服務", "郵件派遞", "郵費", "郵政資費", "特快專遞", "空郵服務", "空郵包裹", "平郵服務", "非本地郵件"],
        dropMarkersTitleOnly: ["立法會", "郵票發行"],
      },
      _aihot: { initialBackfillLimit: 12, initialBackfillMonths: 2 },
    },
    capabilities: ["collect", "store_body", "send_model", "publish_summary"],
    evidence: "香港开放数据平台发布政府新闻处中文新闻公报资料，使用条款第3段允许有署名的商业及非商业复用。资料来源及知识产权属香港特别行政区政府及政府新闻处（香港开放数据平台）；只处理政府邮递服务通告、提供摘要与原文，不转载图片、标志或第三方附件。 https://data.gov.hk/sc-data/dataset/hk-isd-gnmis-gnmis https://data.gov.hk/sc/terms-and-conditions",
  },
  {
    id: "echo-google-ai-commerce-search", name: "Google Cloud（CC BY 4.0 · 中文摘译）", kind: "web_list",
    config: { url: googleCommerceNotes, adapter: "commerce_ai_releases", preserveUrlFragment: true,
      allowUrlPrefixes: [googleCommerceNotes], _aihot: { initialBackfillMonths: 2, initialBackfillLimit: 6 } },
    capabilities: ["collect", "store_body", "send_model", "publish_summary"],
    evidence: "Google AI Commerce Search 官方发布页明确内容按 CC BY 4.0 许可，节选译写、署名并链接原文与许可。仅采带发布日期的技术说明文字，排除代码、商标、图片及另外标注权利的材料。 https://developers.google.com/terms/site-policies https://creativecommons.org/licenses/by/4.0/ " + googleCommerceNotes,
  },
  {
    id: "echo-adobe-advertising-ai", name: "Adobe Advertising（© 2021 Adobe · MIT 文档摘译）", kind: "web_list",
    config: { url: adobeAdvertisingNotes, adapter: "commerce_ai_releases", preserveUrlFragment: true,
      allowUrlPrefixes: ["https://experienceleague.adobe.com/en/docs/advertising/search-social-commerce/home"],
      _aihot: { initialBackfillMonths: 2, initialBackfillLimit: 6 } },
    capabilities: ["collect", "store_body", "send_model", "publish_summary"],
    evidence: "AdobeDocs/advertising.en 本身是文档库。其 MIT 许可明确包含 associated documentation files；只读取该仓库已核验的官方版本表，将有日期的智能广告与预算控制变更编为摘要，保留署名和许可。 " + adobeAdvertisingLicense,
  },
  {
    id: "echo-adobe-commerce-payments", name: "Adobe Commerce Payment Services（© 2021 Adobe · MIT 文档摘译）", kind: "web_list",
    config: { url: adobePaymentsNotes, adapter: "commerce_ai_releases", preserveUrlFragment: true,
      allowUrlPrefixes: [adobePaymentsPage], _aihot: { initialBackfillMonths: 2, initialBackfillLimit: 6 } },
    capabilities: ["collect", "store_body", "send_model", "publish_summary"],
    reviewedAt: "2026-11-21T15:03:00Z", expiresAt: "2027-11-21T15:03:00Z",
    evidence: "AdobeDocs/commerce.en 官方文档库使用 MIT 许可，包含 associated documentation files。只读取 Payment Services 已发布版本章节的日期、适用版本与支付变更，提供具名中文摘要及原文链接；不采图片、代码块或另有权利声明的段落。© 2021 Adobe，完整许可在关于页保留。 " + adobeCommerceLicense,
  },
  {
    id: "echo-bagisto-merchant-releases", name: "Bagisto（Webkul Software · MIT 版本记录摘译）", kind: "web_list",
    config: { url: bagistoNotes, adapter: "commerce_ai_releases", preserveUrlFragment: true,
      allowUrlPrefixes: [bagistoReleasePage], _aihot: { initialBackfillMonths: 2, initialBackfillLimit: 6 } },
    capabilities: ["collect", "store_body", "send_model", "publish_summary"],
    reviewedAt: "2026-11-21T16:42:00Z", expiresAt: "2027-11-21T16:42:00Z",
    evidence: "仅使用 bagisto/bagisto 仓库内 CHANGELOG.md 的已发布版本说明；同仓库 MIT LICENSE 明确覆盖 associated documentation files，Copyright 2010-2025, Webkul Software。逐次核对完整许可，保留原刊日、版本及使用条件；可供模型处理并公开署名中文摘要，不采商业博客、图片、代码块、未发布版本或另有权利的材料。完整许可在关于页。GitHub 条款 H 与可接受使用政策已核对；仅普通读取两个固定公开文档，不使用 API、账户或个人信息，不绕过限流。 " + bagistoLicense + " https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#h-api-terms https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies",
  },
  {
    id: "echo-woocommerce-stable-releases", name: woocommerceSourceName, kind: "web_list",
    config: { url: woocommerceDirectory, adapter: "commerce_ai_releases", materialScope: "excerpt", fetchPublicContent: false,
      allowUrlPrefixes: [woocommerceTaggedFiles], _aihot: { initialBackfillMonths: 2, initialBackfillLimit: 1 } },
    capabilities: ["collect", "store_body", "send_model", "publish_summary"],
    reviewedAt: "2026-11-24T06:01:00Z", expiresAt: "2027-11-24T06:01:00Z",
    evidence: "WordPress.org 插件目录指南要求分发目录内全部内容使用 GPL 或兼容许可。只用公开插件目录 API 确认稳定版和同版本发布包，不留存目录介绍、评论或个人信息。先完整核对官方分发标签内的 license.txt，再读取同标签标明 GPLv3 的 readme.txt，仅留当版变更日志中与结账、优惠券、税费、配送和订单模板直接相关的小节条目，原刊日取版本章节明示日。GPLv3 第2节允许不外发情况下的本机处理，原文只供本机模型核对。公开只展示独立编辑的具名中文事实摘要，保留版本、原刊日、版权署名、原文链接和许可；不发布原文节选、图片、代码、第三方材料或商业博客文章。每次循正常公开路径读取并遵守 SVN 的三秒间隔。 " + woocommerceCredit.licenseUrl + " " + woocommerceCredit.guidanceUrl + " https://developer.wordpress.org/plugins/wordpress-org/detailed-plugin-guidelines/ https://developer.wordpress.org/plugins/wordpress-org/how-your-readme-txt-works/ https://plugins.svn.wordpress.org/robots.txt " + woocommerceTaggedFiles + "11.3.1/license.txt",
  },
  {
    id: "echo-shopware-merchant-ai", name: "Shopware（© 2019 shopware AG · MIT 版本文档摘译）", kind: "web_list",
    config: { url: shopwareReleasesPage, adapter: "commerce_ai_releases", materialScope: "excerpt",
      allowUrlPrefixes: [shopwareReleasesPage + "/tag/"], _aihot: { initialBackfillMonths: 2, initialBackfillLimit: 6 } },
    capabilities: ["collect", "store_body", "send_model", "publish_summary"],
    reviewedAt: "2026-11-21T17:57:00Z", expiresAt: "2027-11-21T17:57:00Z",
    evidence: "shopware/shopware 官方仓库 MIT LICENSE 明确包含 associated documentation files，Copyright 2019 shopware AG。只用同仓库 RELEASE_INFO-6.7.md 已发布版本的 MCP/agentic 商家 AI 接入小节文字，省去代码示例、图片和其他变更。公开署名中文摘要与原文链接，完整许可在关于页。不使用商业博客、另有权利的内容或 upcoming 章节。以普通公开发布目录的 released this 时刻核对原刊日，不用 Git 提交时间。每轮核对许可；robots 与 GitHub 条款已核对，普通读取三个固定公开页面，不访问 robots 禁止的 Atom；不使用 API、登录或个人信息，不绕过拒绝或限流。 " + shopwareLicense + " " + shopwareNotes + " https://github.com/robots.txt https://docs.github.com/en/site-policy/github-terms/github-terms-of-service https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies",
  },
  {
    id: "echo-hk-product-notices", name: "香港政府新闻处及发布部门 · DATA.GOV.HK · 香港特区政府版权所有", kind: "web_list",
    config: { url: hongKongBulletins, adapter: "hk_product_notices", fetchPublicContent: false,
      allowUrlPrefixes: ["https://www.info.gov.hk/gia/general/"], _aihot: { initialBackfillMonths: 1, initialBackfillLimit: 3 } },
    capabilities: ["collect", "store_body", "send_model", "publish_summary"],
    reviewedAt: "2026-11-21T18:17:00Z", expiresAt: "2027-11-21T18:17:00Z",
    evidence: "香港开放数据平台正式登记政府新闻处繁体新闻公报 RSS。使用条款 v1.2 第3段允许具名商业及非商业再用，FAQ Q4 禁止转售下载资料。仅以该开放再用范围将 RSS 自带文字供模型处理并公开原创摘要，不声称取得专项 AI 授权。试点只取明确在香港执行的商品停止供应、停售或召回通知，正文须有具体产品与措施；不取刑案、泛新闻、图片、附件、另有权利材料或 news.gov.hk 内容。逐条保留 +0800 原刊时刻及原文链接，署名香港政府新闻处、发布部门、DATA.GOV.HK 和香港特区政府产权，不公开全文或出售原始数据。 https://data.gov.hk/sc-data/dataset/hk-isd-gnmis-gnmis/resource/1bbc3e19-7820-4496-8eb6-245e7273b023 https://data.gov.hk/sc/terms-and-conditions https://data.gov.hk/sc/faq",
  },
  {
    id: "echo-us-cpsc-online-recalls", name: "美国消费品安全委员会（CPSC · 中文摘要）", kind: "web_list",
    config: {url:cpscRecalls, adapter:"cpsc_online_recalls", materialScope:"excerpt", fetchPublicContent:false,
      allowUrlPrefixes:["https://www.cpsc.gov/Recalls/"], _aihot:{initialBackfillMonths:1, initialBackfillLimit:6}},
    capabilities: ["collect","fetch_body","store_body","send_model","publish_summary"],
    reviewedAt:"2026-11-23T05:35:22Z", expiresAt:"2027-11-23T05:35:22Z",
    evidence: "CPSC 网站版权政策允许自由传播网页文字和召回通知，须给 CPSC 署名且不得暗示其背书。只读目录内涉及线上销售的正式召回，保留原刊日期和原文链接。评分只使用原文的商品、销售渠道、风险、数量、召回编号、范围及处置字段；对外只发布署名中文摘要，不公开全文、图片、消费者联系方式或第三方页面。官方 RSS 和召回详情都属 CPSC 域名，遵循常规公开访问规则。 https://www.cpsc.gov/About-CPSC/Policies-Statements-and-Directives/Privacy-Policy https://www.cpsc.gov/Newsroom/CPSC-RSS-Feed https://www.cpsc.gov/robots.txt",
  },
  {
    id: "echo-vercel-shop-merchant-ai", name: "Vercel Shop · © 2025 Vercel, Inc. · MIT 版本文档", kind: "web_list",
    config: { url: vercelShopReleasesPage, adapter: "commerce_ai_releases", materialScope: "excerpt", fetchPublicContent: false,
      allowUrlPrefixes: [vercelShopReleasesPage + "/tag/"], _aihot: { initialBackfillMonths: 1, initialBackfillLimit: 2 } },
    capabilities: ["collect", "store_body", "send_model", "publish_summary"],
    reviewedAt: "2026-11-23T05:43:35Z", expiresAt: "2027-11-23T05:43:35Z",
    evidence: "同一 Vercel Shop 正式标签内的 MIT LICENSE 明确涵盖 associated documentation files。每次先校对完整许可，再用该标签的 package.json 核对模板与导购依赖版本，只取 README 中导购功能与启用条件。GitHub 公开发布目录仅提供正式标签、原刊时刻和原文链接。许可范围限本仓库同版本资料，模型材料限已核对版本事实及 README 小节，对外发布署名中文摘要。完整许可在关于页。 https://github.com/vercel/shop/blob/template@2026.11.3/LICENSE https://github.com/vercel/shop/blob/template@2026.11.3/README.md https://github.com/robots.txt https://docs.github.com/en/site-policy/github-terms/github-terms-of-service https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies",
  },
  {
    id: "echo-adobe-vip-marketplace", name: "Adobe VIP Marketplace（© 2015–2020 Adobe · Apache 2.0）", kind: "web_list",
    config: { url: adobeVipNotes, adapter: "commerce_ai_releases", materialScope: "excerpt", fetchPublicContent: false,
      allowUrlPrefixes: [adobeVipPage], preserveUrlFragment: true,
      _aihot: { initialBackfillMonths: 1, initialBackfillLimit: 2, initialNewsAfter: "2026-11-23T00:00:00Z" } },
    capabilities: ["collect", "store_body", "send_model", "publish_summary"],
    reviewedAt: "2026-11-23T08:07:28Z", expiresAt: "2027-11-23T08:07:28Z",
    evidence: "AdobeDocs/VIPMP 的 COPYRIGHT 明确包括仓库全部文件，并指定 Apache License 2.0。每次复核完整 COPYRIGHT 和 LICENSE，只读取发布说明中有原刊日期的正式合作伙伴推荐、客户经营信号及相关报表文字。沙箱、预告、代码、图片、另有权利的材料及真实客户数据均不读取或展示。中文原创摘要保留 Adobe 署名、原刊日与原文链接，完整条款在关于页。 " + adobeVipNotes + " " + adobeVipPage + " https://github.com/AdobeDocs/VIPMP/blob/main/LICENSE https://github.com/AdobeDocs/VIPMP/blob/main/COPYRIGHT",
  },
  {
    id: "echo-uk-opss-online-removals", name: "英国 Office for Product Safety and Standards · GOV.UK · OGL v3.0", kind: "web_list",
    config: { url:opssMarketplaceRemovals, adapter:"opss_marketplace_removals", materialScope:"excerpt", fetchPublicContent:false,
      allowUrlPrefixes:["https://www.gov.uk/product-safety-alerts-reports-recalls/"],
      _aihot:{initialBackfillMonths:1,initialBackfillLimit:6} },
    capabilities: ["collect","fetch_body","store_body","send_model","publish_summary"],
    reviewedAt: "2026-11-23T08:16:20Z", expiresAt: "2027-11-23T08:16:20Z",
    evidence: "GOV.UK 条款允许其他应用缓存公开订阅，Content API 说明允许按 OGL v3.0 再用其未另注权利的内容。仅查官方线上销售平台下架订阅及其同站公开详情，核对发布部门、首次发布时间、商品编号和明确已下架的原文句子。排除仅建议下架、缺实质处置、另标版权和未核实的材料。只发布具名中文摘要，附原文和许可链接，不提供图片、附件或全文。 https://www.gov.uk/help/terms-conditions https://content-api.publishing.service.gov.uk/get-started.html https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/ https://www.gov.uk/robots.txt",
  },
  {
    id: "echo-sellersheet-amazon-ai", name: "SellerSheet Skills（© 2026 SellerSheet AI · Apache 2.0）", kind: "web_list",
    config: { url: sellerSheetNotes, adapter: "commerce_ai_releases", materialScope: "excerpt", fetchPublicContent: false,
      preserveUrlFragment: true, allowUrlPrefixes: [sellerSheetPage], _aihot: { initialBackfillMonths: 1, initialBackfillLimit: 6 } },
    capabilities: ["collect", "store_body", "send_model", "publish_summary"],
    reviewedAt: "2026-11-23T08:46:22Z", expiresAt: "2027-11-23T08:46:22Z",
    evidence: "SellerSheet 官方仓库 README 明确列出作者、Apache 2.0 许可与正式更新日志，NOTICE 署名 Copyright 2026 SellerSheet AI。每次完整核对 NOTICE 和 LICENSE。仅读正式、有原刊日、可落实到 SellerSheet 的亚马逊商品状态、广告分析及已连接店铺查询小节，并核对同仓库操作前提。同日同项更新合并。第三方材料、命令块、图片、未发布计划与商家数据均排除，不运行插件或连接账户。公开保留原刊日期、SellerSheet AI 署名、中文摘要、原文链接，关于页保留许可。 " + sellerSheetPage + " https://github.com/sellersheetai/sellersheet-skills/blob/main/README.md https://github.com/sellersheetai/sellersheet-skills/blob/main/NOTICE https://github.com/sellersheetai/sellersheet-skills/blob/main/LICENSE https://docs.github.com/en/site-policy/github-terms/github-terms-of-service",
  },
  {
    id: "echo-eu-dsa-marketplace", name: "欧盟委员会 · Digital Strategy（© 欧盟，CC BY 4.0，中文摘要）", kind: "web_list",
    config: { url: euMarketplaceIndex, adapter: "eu_marketplace_notices", materialScope: "excerpt", fetchPublicContent: false,
      allowUrlPrefixes: [euMarketplaceNews], _aihot: { initialBackfillMonths: 2, initialBackfillLimit: 8 } },
    capabilities: ["collect", "fetch_body", "store_body", "send_model", "publish_summary"],
    reviewedAt: "2026-11-23T10:19:26Z", expiresAt: "2027-11-23T10:19:26Z",
    evidence: "欧委会 Digital Strategy 的版权页允许依据 CC BY 4.0 复用欧盟自有文字，须署名并标注改写。只查该站的 DSA 电商平台案件索引与站内机构新闻稿。原文页须有与索引相同的原刊日，公共出口提供编辑中文摘要，条目详情给出原标题、欧盟署名、原文与许可证。第三方材料、发言引文、图片、附件及站外链接正文不入库。 " + euMarketplaceLicense + " https://creativecommons.org/licenses/by/4.0/",
  },
  {
    id: "echo-ottom-checkout-benchmark", name: ottomSourceName, kind: "web_list",
    config: { url: ottomBenchmarkData, adapter: "ottom_checkout_benchmark", materialScope: "excerpt", fetchPublicContent: false,
      allowUrlPrefixes: [ottomBenchmarkPage + "/"], _aihot: { initialBackfillMonths: 1, initialBackfillLimit: 1, initialNewsAfter: "2026-11-23T00:00:00Z" } },
    capabilities: ["collect", "fetch_body", "store_body", "send_model", "publish_summary"],
    reviewedAt: "2026-11-23T13:51:20Z", expiresAt: "2027-11-23T13:51:20Z",
    evidence: "Ottom 服务条款与公开基准明确允许按 CC BY 4.0 复用匿名聚合数据，须注明发布者、原文链接和改写。仅读不需要账号的全站样本聚合资料，保留公开主要版本的原刊日、90 日窗口、样本分母、方法及测试代理版本。核对正式归档与当前数据；普通夜间刷新、店铺明细、有账号要求的分组数据、品牌图片和全文均排除。到达付款环节与实际购买分开说明。 " + [ottomCredit.guidanceUrl, ottomBenchmarkPage, ottomMethodology, ottomCredit.licenseUrl].join(" "),
  },
] satisfies CatalogueEntry[];

interface CatalogueEntry {
  id: string; name: string; kind: "json_list" | "web_list" | "rss"; config: Record<string, unknown>;
  capabilities: SourceCapability[]; evidence: string;
  reviewedAt?: string; expiresAt?: string;
}

// A trial is registered only by its ID and cannot enter the editorial schedule or publication.
const isolatedTrialSources = [{
  id: "echo-fr-rappelconso-online", name: "法国 DGCCRF · RappelConso（Licence Ouverte v2.0）", kind: "web_list",
  config: { url: rappelConsoRecords, adapter: "rappelconso_online_recalls", materialScope: "excerpt", fetchPublicContent: false,
    allowUrlPrefixes: ["https://rappel.conso.gouv.fr/fiche-rappel/"],
    _aihot: { initialBackfillMonths: 1, initialBackfillLimit: 8 } },
  capabilities: ["collect", "store_body"],
  reviewedAt: "2026-11-23T09:34:50Z", expiresAt: "2027-11-23T09:34:50Z",
  evidence: "法国经济与财政部 DGCCRF 的 RappelConso V2 数据集列明 Licence Ouverte v2.0 授权第三方及商业复用，要求注明来源和原数据的最后更新日；本站也保留原文链接。仅收已明确在法国网售、首次刊登且有真实时刻的官方记录；只留召回编号、销售范围与渠道、商品与批号、风险及处置字段。排除图片、附件、联系方式。试点只采集和本机留存，已有更新但首发时间未知的版本先不录入。 https://rappel.conso.gouv.fr/support/open-data " + rappelConsoDataset + " " + rappelConsoLicense,
}] satisfies CatalogueEntry[];

export async function registerPublicSources(sourceIds: string[] = []) {
  const requested = new Set(sourceIds);
  const entries: CatalogueEntry[] = requested.size
    ? [...publicSources, ...isolatedTrialSources].filter(entry => requested.has(entry.id)) : publicSources;
  assert(!requested.size || requested.size === entries.length, "登记清单中有未知的信源");
  assert(entries.every(entry => Date.now() >= Date.parse(entry.reviewedAt ?? reviewedAt)
    && Date.now() < Date.parse(entry.expiresAt ?? expiresAt)), "当前日期不在使用条件的复核有效期内，请重新核对原站条款");
  for (const entry of entries) {
    const participation = isolatedTrialSources.some(trial => trial.id === entry.id) ? "isolated" : "editorial";
    if (!(await getPermission(entry.id))) {
      await createSource({
        id: entry.id, name: entry.name, kind: entry.kind, config: entry.config, tier: "T1",
        interval_minutes: 360, site_fulltext: false, syndicate_fulltext: false, participation_mode: participation,
      }, actor);
    }
    const [row] = await sql`SELECT kind, name, config, tier, site_fulltext, syndicate_fulltext, participation_mode, enabled, updated_at
      FROM sources WHERE id = ${entry.id}`;
    const { fetchPublicContent: policy, ...previousConfig } = entry.config as Record<string, unknown>;
    const correctSummary = policy === false && previousConfig.summaryIsBody === false && row
      && isDeepStrictEqual(row.config, { ...previousConfig, summaryIsBody: true });
    const { materialScope, ...unscopedConfig } = entry.config as Record<string, unknown>;
    const correctExcerpt = materialScope === "excerpt" && row && isDeepStrictEqual(row.config, unscopedConfig);
    assert(row && row.kind === entry.kind && row.name === entry.name && row.tier === "T1" &&
      !row.site_fulltext && !row.syndicate_fulltext && row.participation_mode === participation &&
      (isDeepStrictEqual(row.config, entry.config) || correctSummary || correctExcerpt), "已有配置不同或该端点已经另行登记：" + entry.id);
    // Only the exact former catalogue configuration is corrected; operator edits and permissions stay intact.
    if (correctSummary || correctExcerpt) await updateSource(entry.id, {
      version: row.updated_at.toISOString(), patch: { config: entry.config },
      reason: correctExcerpt ? "官方版本仅取明确小节，标明原文节选；不重评历史材料" : "官方目录仅提供摘要，纠正材料范围；不重评历史材料",
    }, actor);
    let permission = await getPermission(entry.id);
    if (row.enabled && permission?.revision === 0) {
      // If a run stopped between creating and approving a source, resume only our own creation.
      const [created] = await sql`SELECT 1 FROM audit_log
        WHERE action = 'source.create' AND actor = ${actor} AND subject = ${"source:" + entry.id} LIMIT 1`;
      if (created) {
        permission = await updatePermission(entry.id, {
          expectedRevision: 0, state: "approved", capabilities: entry.capabilities,
          validFrom: entry.reviewedAt ?? reviewedAt, expiresAt: entry.expiresAt ?? expiresAt, bodyRetentionDays: null,
          evidence: entry.evidence, reason: "按已核对的开放使用条款登记本栏目",
        }, actor);
      }
    }
    console.log(entry.name, row.enabled ? permission?.state : "paused");
  }
}

if (import.meta.main) {
  installModules(SERVER_MODULES);
  try {
    const args = process.argv.slice(2);
    if (!args.length) {
      console.log("已核对的公开信源（在目标库登记时添加 --register）");
      for (const entry of publicSources) console.log(entry.name, entry.config.url ?? entry.config.feedUrl, entry.evidence);
    } else {
      assert.deepEqual(args, ["--register"], "登记时只接受 --register");
      await registerPublicSources();
    }
  } finally {
    await closeDb();
  }
}
