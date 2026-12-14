// Inspect the publishers' anonymous news indexes. Only retain short extracts credited to the issuing office.
import { load } from "cheerio";
import { beijingIso } from "@aihot/contracts/time";
import { guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { collapseWhitespace } from "@aihot/backend/lib/text";
import { assertSourceAccess } from "@aihot/backend/modules";
import { fetchRss } from "@aihot/backend/sources/rss";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import type { Candidate, SourceRow } from "@aihot/backend/sources/types";

interface RegulatoryItem { title: string; url: string; publishedAt: string; excerpt: string | null; sourceText?: string }

const commerce = "https://www.mofcom.gov.cn/";
const hainan = "https://amr.hainan.gov.cn/yw/gzdt/index.html";
export const hongKongBulletins = "https://www.info.gov.hk/gia/rss/general_zh.xml";
export const cpscRecalls = "https://www.cpsc.gov/Newsroom/CPSC-RSS-Feed/Recalls-RSS";
export const opssMarketplaceRemovals = "https://www.gov.uk/product-safety-alerts-reports-recalls.atom?product_measure_type%5B%5D=removal-of-listing-by-online-marketplace";
export const rappelConsoRecords = "https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/rappelconso-v2-gtin-espaces/records";
export const rappelConsoDataset = "https://www.data.gouv.fr/datasets/rappelconso-v2-rappels-de-produits";
export const rappelConsoLicense = "https://www.data.gouv.fr/pages/legal/licences/etalab-2-0";
const rappelConsoOriginal = "https://rappel.conso.gouv.fr/fiche-rappel/";

export const regulatoryFeeds = [
  { source: "商务部网站", name: "商务部网站 · 电商与零售发布", sourcePage: commerce, feedUrl: commerce, tier: "T1", kind: "html" },
  { source: "海南省市场监督管理局", name: "海南省市场监督管理局 · 网络经营监管", sourcePage: hainan, feedUrl: hainan, tier: "T1", kind: "html", category: "compliance" },
] as const;

export const isRegulatoryFeed = (url: string) => regulatoryFeeds.some(feed => feed.feedUrl === url);

const merchantTopic = /电子商务|电商|网购|网络(?:经营|交易|销售|零售|购物|餐饮|促销)|网上(?:零售|销售|购物)|直播(?:带货|营销)|平台(?:经营|企业|收费|经济|规则)|(?:即时|新|批发和)零售|外卖|双(?:十一|11)|网售|快递/;
const commerceArticle = /^\/(?:syxwfb|xwfb\/(?:sjfzrfb|xwfyrth)|zwgk\/zcfb)\/art\/\d{4}\/art_[a-f\d]{32}\.html$/;
const hainanArticle = /^\/yw\/gzdt\/\d{6}\/t\d{8}_\d+\.html$/;

export function regulatoryLinks(feedUrl: string, html: string): string[] {
  if (!isRegulatoryFeed(feedUrl)) throw new Error("未登记的政府栏目");
  const $ = load(html);
  const national = feedUrl === commerce;
  const links = national ? $("a[href]") : $(".gly-r-nr2 > ul > li > a[href]");
  const articlePath = national ? commerceArticle : hainanArticle;
  const selected = new Set<string>();
  let recognized = 0;
  for (const el of links) {
    const link = $(el);
    const url = URL.parse(link.attr("href")!, feedUrl);
    if (!url || url.origin !== new URL(feedUrl).origin || url.username || url.password
        || url.search || url.hash || !articlePath.test(url.pathname)) continue;
    recognized++;
    if (merchantTopic.test(link.attr("title") || link.text())) selected.add(url.href);
  }
  if (!recognized) throw new Error("未能识别政府栏目中的原文目录");
  // Bound page reads per daily check even if a special event fills the index.
  return [...selected].slice(0, 8);
}

export function parseRegulatoryArticle(feedUrl: string, url: string, html: string, includeMinistryParagraphs = false): RegulatoryItem | null {
  if (!isRegulatoryFeed(feedUrl)) throw new Error("未登记的政府栏目");
  const $ = load(html);
  const meta = (key: string) => collapseWhitespace($(`meta[name="${key}"]`).first().attr("content") ?? "");
  const national = feedUrl === commerce;
  const title = meta(national ? "ArticleTitle" : "AtricleTitle") || collapseWhitespace($("h2").first().text());
  const source = meta("ContentSource");
  const timestamp = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
  // On ministry originals the time printed beside the credit can precede the CMS metadata.
  const byline = national ? $(".article-tool .at-left > p > span").map((_, el) => collapseWhitespace($(el).text())).get()
    .find(text => timestamp.test(text)) : undefined;
  const pub = byline ?? meta("PubDate");
  if (!title || !source || !timestamp.test(pub)) throw new Error("政府原文缺少可核对的标题、来源或发布时间");
  const publishedAt = pub.replace(" ", "T") + ":00+08:00";
  if (!Number.isFinite(Date.parse(publishedAt)) || beijingIso(publishedAt).slice(0, 16) !== publishedAt.slice(0, 16)) {
    throw new Error("政府原文提供的日期无效");
  }
  if (national) {
    // The ministry labels its own material 原创 and requires credit to 商务部网站.
    if (!/^商务部|^中华人民共和国商务部/.test(source) || !/类型[：:]\s*原创/.test($(".article-tool").text())) return null;
  } else if (source !== "海南省市场监督管理局") return null;
  if (!merchantTopic.test(title)) return null;
  const text = national ? meta("Description") : collapseWhitespace($(".zx-xxxqy-nr .trs_web").first().text());
  // Preserve the source's words and show when the short local preview ends mid-sentence.
  const clipped = text.length > 180 ? text.slice(0, 179) + "…" : text;
  const item: RegulatoryItem = { title, url, publishedAt, excerpt: clipped && clipped !== title ? clipped : null };
  if (national && includeMinistryParagraphs) {
    // The ministry puts dates and conditions after introductory remarks. Only score paragraphs inside the credited original.
    const paragraphs = $(".art-con p").map((_, el) => collapseWhitespace($(el).text())).get().filter(Boolean);
    const body = paragraphs.join("\n\n").slice(0, 3000);
    if (body) item.sourceText = body;
  }
  return item;
}

async function page(url: string) {
  return requireOk(await guardedFetch(url, { redirectPolicy: "same-origin", timeoutMs: 12_000, maxBytes: 2_000_000 }), "政务公开栏目").text();
}

export async function readRegulatory(feedUrl: string, includeMinistryParagraphs = false): Promise<RegulatoryItem[]> {
  if (!isRegulatoryFeed(feedUrl)) throw new Error("未登记的政府栏目");
  const urls = regulatoryLinks(feedUrl, await page(feedUrl));
  const items: RegulatoryItem[] = [];
  for (const url of urls) {
    const item = parseRegulatoryArticle(feedUrl, url, await page(url), includeMinistryParagraphs);
    if (item) items.push(item);
  }
  return items;
}

/** Normal worker reads only ministry originals and scores credited original paragraphs. */
export async function readMinistryOriginals(source: SourceRow): Promise<Candidate[]> {
  if (source.config.url !== commerce) throw new Error("商务部原创栏目只能读取商务部官网");
  await assertSourceAccess(source.id, "fetch_body");
  const items = await readRegulatory(commerce, true);
  return items.filter(item => item.sourceText || item.excerpt).map(item => ({
    url: item.url, title: item.title, excerpt: item.excerpt, publishedAt: new Date(item.publishedAt),
    publicationTime: item.publishedAt, bodyText: item.sourceText ?? item.excerpt, bodyStatus: "ok",
  }));
}

/** This small pilot admits only explicit Hong Kong product withdrawal notices, not general enforcement news. */
export function hongKongProductNotices(candidates: Candidate[]): Candidate[] {
  const action = /(?:禁止|不得)(?:在(?:本)?港)?供應|停止(?:在(?:本)?港)?(?:供應|出售|銷售)|停售|回收|召回/;
  const denial = /(?:毋須|無須|不須|不必|不會|取消|撤銷|未有要求|沒有要求).{0,20}(?:回收|召回|停售|停止|禁止)/;
  const excluded = /拘捕|被捕|清洗黑錢|洗黑錢|毒品|判囚|判刑|刑事|刑案|立法會|致辭/;
  const items: Candidate[] = [];
  for (const candidate of candidates) {
    const url = URL.parse(candidate.url);
    if (!url || url.origin !== "https://www.info.gov.hk" || url.search || url.hash
        || !/^\/gia\/general\/\d{6}\/\d{2}\/P\d+\.htm$/.test(url.pathname)) continue;
    if (!action.test(candidate.title) || denial.test(candidate.title) || excluded.test(candidate.title)) continue;
    if (!candidate.publishedAt || !candidate.publicationTime?.includes("T") || candidate.publishedAt.getTime() > Date.now()) continue;
    if (!candidate.bodyHtml) continue;
    const $ = load(candidate.bodyHtml);
    $("script,style,img,figure,video,audio,iframe,object,embed").remove();
    $("a").each((_, el) => { $(el).replaceWith($(el).text()); });
    $("br").replaceWith(" ");
    $("td,th,li,p").prepend(" ").append(" ");
    const bodyText = collapseWhitespace($.text());
    if (/拘捕|被捕|涉嫌(?:洗黑錢|販毒)|刑事案件|案件仍在調查/.test(bodyText)) continue;
    const product = /(?:產品名稱|商品名稱|品牌|牌子)\s*[：:]\s*\S{2}/.test(bodyText)
      || /(?:品牌|牌子).{0,40}(?:型號|批號|批次|參考編號)/.test(bodyText) && /[A-Za-z0-9][A-Za-z0-9-]{3,}/.test(bodyText);
    const localMeasure = bodyText.split(/[。；]/).some(sentence => /香港|本港|在港/.test(sentence)
      && action.test(sentence) && !denial.test(sentence));
    if (!product || !localMeasure || /另有版權|另有版权|all rights reserved|©/i.test(bodyText)) continue;
    if (bodyText.length > 30_000) throw new Error("香港商品供应通知超出已核对的文字范围");
    // The licensed RSS supplies text; neither its images nor linked documents are ingested.
    items.push({ ...candidate, bodyText, bodyHtml: null, excerpt: bodyText.slice(0, 500), bodyStatus: "ok", media: [] });
  }
  return items;
}

export async function readHongKongProductNotices(source: SourceRow): Promise<Candidate[]> {
  if (source.config.url !== hongKongBulletins) throw new Error("香港商品供应通知只能读取已登记的政府新闻公报 RSS");
  // Reuse per-item RSS dates. The channel's build date and a filename are not publication evidence.
  const feed = await fetchRss({ ...source, kind: "rss", cursor: null,
    config: { feedUrl: hongKongBulletins, summaryIsBody: true, publishedAtUtcOffset: "+08:00" } }, { force: true });
  return hongKongProductNotices(feed.candidates);
}

function cpscOriginal(url: string): boolean {
  const parsed = URL.parse(url);
  return !!parsed && parsed.origin === "https://www.cpsc.gov" && !parsed.username && !parsed.password
    && !parsed.search && !parsed.hash && /^\/Recalls\/\d{4}\/[a-z\d-]+$/i.test(parsed.pathname);
}

export function cpscOnlineRecall(listed: Candidate, html: string): Candidate | null {
  const $ = load(html);
  const header = collapseWhitespace($("h1").first().text());
  const canonical = $('link[rel="canonical"]').first().attr("href");
  if (!cpscOriginal(listed.url) || canonical !== listed.url || header !== collapseWhitespace(listed.title)) {
    throw new Error("CPSC 原文与官方订阅中的标题或链接不一致");
  }
  const fields = new Map<string,string>();
  $(".view-rows > .recall-product__field-title").each((_, el) => {
    const label = collapseWhitespace($(el).text()).replace(/:$/u, "");
    if (fields.has(label)) return;
    const block = $(el).parent().clone();
    block.children(".recall-product__field-title").remove();
    block.find("script,style,img,figure,video,audio,iframe").remove();
    fields.set(label, collapseWhitespace(block.text()));
  });
  const published = readPublicationDate(fields.get("Recall Date"), "-05:00");
  if (!published.publishedAt || published.publicationTime !== listed.publicationTime) {
    throw new Error("CPSC 原文与订阅中的原刊日期不一致");
  }
  const sold = fields.get("Sold Online At") || fields.get("Sold At");
  if (!sold || (!fields.has("Sold Online At") && !/\bonline\b|\b(?:amazon|ebay|etsy|walmart|target)\.com\b/i.test(sold))) return null;
  const info = ["Recall number","Name of Product","Hazard","Remedy","Units","Description"].flatMap(label => {
    const value = fields.get(label);
    return value ? [label + ": " + value] : [];
  });
  const number = fields.get("Recall number");
  if (!number || !/^\d{2}-\d{3,5}$/u.test(number) || !fields.get("Hazard") || !fields.get("Remedy")) {
    throw new Error("CPSC 召回缺少编号、风险或处理方式");
  }
  const bodyText = ["Sales channel: " + sold, ...info].join("\n\n");
  if (bodyText.length > 12_000) throw new Error("CPSC 召回资料超出已核对的字段范围");
  return {url:listed.url, ...published, title:header, excerpt:bodyText.slice(0,500), bodyText, bodyHtml:null, bodyStatus:"ok", media:[]};
}

export async function readCpscOnlineRecalls(source: SourceRow): Promise<Candidate[]> {
  if (source.config.url !== cpscRecalls) throw new Error("CPSC 召回只能读取该委员会的官方订阅");
  await assertSourceAccess(source.id, "fetch_body");
  const list = await fetchRss({...source, kind:"rss", cursor:null, config:{feedUrl:cpscRecalls, publishedAtUtcOffset:"-05:00"}}, {force:true});
  const originals = list.candidates.filter(c => cpscOriginal(c.url) && c.publishedAt && c.publicationTime?.length === 10);
  if (!originals.length) throw new Error("CPSC 订阅未返回可识别的日期与正式召回链接");
  const current = originals.filter(c => c.publishedAt!.getTime() <= Date.now()).slice(0,12);
  const items: Candidate[] = [];
  for (const original of current) {
    const item = cpscOnlineRecall(original, await page(original.url));
    if (item) items.push(item);
  }
  return items;
}

const frenchRecallDays = 14 * 86_400_000;
const frenchRecallLimit = 100;
const frenchRecallFields = [
  "id", "numero_fiche", "numero_version", "date_publication", "lien_vers_la_fiche_rappel",
  "libelle", "marque_produit", "modeles_ou_references", "identification_produits", "nature_juridique_rappel",
  "zone_geographique_de_vente", "distributeurs", "motif_rappel", "risques_encourus",
  "conduites_a_tenir_par_le_consommateur", "modalites_de_compensation", "date_de_fin_de_la_procedure_de_rappel",
] as const;
type FrenchRecallField = typeof frenchRecallFields[number];
const namedOnlineMarkets = /^(?:amazon|cdiscount|aliexpress|etsy|ebay|temu|vinted)$/i;
const salesOnSite = /\b(?:vendu(?:e?s?)|ventes?)\b.{0,120}\bsur\s+(?:le site(?: internet)?\s+)?(?:https?:\/\/)?(?:[a-z\d-]+\.)+[a-z]{2,6}\b/i;
const distributorWebsite = /^(?:site (?:internet|web)\s+|(?:https?:\/\/|www\.))(?:[a-z\d-]+\.)+[a-z]{2,6}(?:\/\S*)?$/i;
const namedMarketplace = /^marketplace\s+(?:fnac|darty|rakuten|amazon|carrefour|cdiscount)$/i;

function hasFrenchOnlineDistributor(distributors: string) {
  if (/\b(?:ne|n['’])\b.{0,50}\b(?:pas|plus|jamais)\b|\b(?:voir|consulter)\b.{0,60}\bliste\b/i.test(distributors)) return false;
  return salesOnSite.test(distributors) || distributors.split(/[¤,;|]|\s+-\s+/).some(part => {
    const channel = part.trim();
    return namedOnlineMarkets.test(channel) || namedMarketplace.test(channel) || distributorWebsite.test(channel);
  });
}

export function rappelConsoOnlineRecalls(data: unknown, now: Date): Candidate[] {
  const response = data as { total_count?: number; results?: unknown[] } | null;
  if (!response || !Number.isSafeInteger(response.total_count) || !Array.isArray(response.results)
      || response.total_count! < response.results.length || response.results.length > frenchRecallLimit) {
    throw new Error("RappelConso 未返回已核对的官方数据格式");
  }
  const items = new Map<string, Candidate>();
  const floor = now.getTime() - frenchRecallDays;
  for (const value of response.results) {
    if (!value || typeof value !== "object") continue;
    const row = value as Partial<Record<FrenchRecallField, unknown>>;
    const field = (key: FrenchRecallField) => typeof row[key] === "string" ? collapseWhitespace(row[key]) : "";
    // New versions replace the earlier publication. The export dates that version and does
    // not expose its original date. It must not be presented as a new recall.
    if (row.numero_version !== 1) continue;
    const printed = field("date_publication");
    if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:Z|[+-]\d{2}:\d{2})$/.test(printed)) continue;
    const published = readPublicationDate(printed);
    const at = published.publishedAt?.getTime();
    if (at === undefined || at > now.getTime() || at < floor) continue;
    const reference = field("numero_fiche");
    const url = field("lien_vers_la_fiche_rappel");
    if (!/^\d{4}-\d{2}-\d{4}$/.test(reference) || !Number.isSafeInteger(row.id)
        || url !== rappelConsoOriginal + row.id + "/interne" || items.has(reference)) continue;
    const scope = field("zone_geographique_de_vente");
    const distribution = field("distributeurs");
    const product = field("libelle");
    const reason = field("motif_rappel");
    const instructions = field("conduites_a_tenir_par_le_consommateur");
    if (!/^france (?:entière|métropolitaine)$/i.test(scope) || !hasFrenchOnlineDistributor(distribution)
        || !product || !reason || !instructions) continue;
    const identifiers = Array.isArray(row.identification_produits)
      ? row.identification_produits.filter(x => typeof x === "string").join("\n") : "";
    const credit = "资料来源：法国经济与财政部 DGCCRF / RappelConso（Licence Ouverte v2.0）";
    const display = [
      ["召回编号", reference], ["资料最后更新", printed.slice(0, 10)], ["销售范围", scope],
      ["销售渠道", distribution], ["商品", product], ["品牌", field("marque_produit")],
      ["型号", field("modeles_ou_references")], ["批号与识别信息", identifiers],
      ["召回性质", field("nature_juridique_rappel")], ["召回原因", reason], ["风险", field("risques_encourus")],
      ["消费者处理方式", instructions], ["补偿方式", field("modalites_de_compensation")],
      ["召回处理截止日", field("date_de_fin_de_la_procedure_de_rappel")],
    ].filter(([, content]) => content).map(([label, content]) => label + "：" + content);
    const bodyText = [credit, ...display].join("\n");
    if (bodyText.length > 8_000) continue;
    items.set(reference, { url, title: "法国商品召回：" + product, ...published, sourceUpdatedAt: published.publishedAt,
      bodyStatus: "ok", bodyText, excerpt: bodyText.slice(0, 500) });
  }
  return [...items.values()];
}

export async function readRappelConsoOnlineRecalls(source: SourceRow): Promise<Candidate[]> {
  if (source.config.url !== rappelConsoRecords) throw new Error("法国召回只能读取已核对的 RappelConso 数据接口");
  const now = new Date();
  const floor = new Date(now.getTime() - frenchRecallDays).toISOString().slice(0, 10);
  const url = new URL(rappelConsoRecords);
  url.search = new URLSearchParams({
    limit: String(frenchRecallLimit), order_by: "date_publication desc",
    where: `date_publication >= date'${floor}'`, select: frenchRecallFields.join(","),
  }).toString();
  const reading = await guardedFetch(url.href, { redirectPolicy: "same-origin", timeoutMs: 12_000, maxBytes: 600_000 });
  return rappelConsoOnlineRecalls(JSON.parse(requireOk(reading, "RappelConso 公开数据").text()), now);
}

const ukGov = "https://www.gov.uk";
const listingRemoval = "removal-of-listing-by-online-marketplace";
type OpssListing = Pick<Candidate, "url" | "title">;

function opssPath(url: string) {
  const parsed = URL.parse(url);
  if (!parsed || parsed.origin !== ukGov || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  return /^\/product-safety-alerts-reports-recalls\/product-(?:safety-report|recall)-[a-z\d-]+-\d{4}-\d{4}$/.test(parsed.pathname)
    ? parsed.pathname : null;
}

interface OpssDocument {
  base_path?: string;
  document_type?: string;
  title?: string;
  first_published_at?: string;
  links?: { organisations?: { title?: string }[] };
  details?: { body?: string; metadata?: { product_measure_type?: string[] } };
}

export function opssMarketplaceLinks(xml: string): OpssListing[] {
  const $ = load(xml, { xmlMode: true });
  const feed = $('feed[xmlns="http://www.w3.org/2005/Atom"]');
  if (feed.length !== 1 || feed.children('link[rel="self"]').attr("href") !== opssMarketplaceRemovals) {
    throw new Error("英国商品安全订阅未返回已登记的线上下架频道");
  }
  const entries = feed.children("entry");
  const originals = new Map<string, OpssListing>();
  for (const entry of entries.toArray()) {
    const url = $(entry).children('link[rel="alternate"]').attr("href");
    const title = collapseWhitespace($(entry).children("title").text());
    if (url && title && opssPath(url) && !originals.has(url)) originals.set(url, { url, title });
  }
  if (entries.length && !originals.size) throw new Error("英国商品安全订阅未返回可识别的原文链接");
  return [...originals.values()].slice(0, 8);
}

export function opssMarketplaceReport(listed: OpssListing, doc: OpssDocument | null): Candidate | null {
  const path = opssPath(listed.url);
  if (!path || doc?.base_path !== path || doc?.document_type !== "product_safety_alert_report_recall"
      || typeof doc.title !== "string" || collapseWhitespace(doc.title) !== collapseWhitespace(listed.title)
      || !Array.isArray(doc.links?.organisations)
      || !doc.links.organisations.some(org => org?.title === "Office for Product Safety and Standards")) {
    throw new Error("英国商品安全原文与订阅标题、链接或发布机构不一致");
  }
  const measures = doc.details?.metadata?.product_measure_type;
  if (!Array.isArray(measures) || !measures.includes(listingRemoval)) return null;
  // The Atom update stamp and the alert date can both differ from the document's first publication.
  const time = doc.first_published_at;
  if (typeof time !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(time)) {
    throw new Error("英国商品安全原文缺少准确的首次发布时间");
  }
  const publication = readPublicationDate(time, "+00:00");
  if (!publication.publishedAt || !publication.publicationTime) throw new Error("英国商品安全原刊日期无效");
  if (publication.publishedAt.getTime() > Date.now()) return null;
  const body = doc.details?.body;
  if (typeof body !== "string" || /©|all rights reserved|reproduced (?:by|with) permission/i.test(body)) return null;
  const $ = load(body);
  $("script,style,figure,img,video,audio,iframe,object,embed,.attachment-inline").remove();
  const paragraphs = (section: string) => $(section).nextUntil("h2,h3").filter("p").toArray().map(p => collapseWhitespace($(p).text()));
  const summary = paragraphs("#summary");
  const product = summary.find(p => /^Product:\s*\S/i.test(p));
  const hazard = summary.find(p => /^Hazard:\s*\S/i.test(p));
  const removal = [...paragraphs("#corrective-action"), ...summary].flatMap(p => p.split(/(?<=[.!?])(?=\s*[A-Z])/))
    .map(collapseWhitespace)
    .find(p => /\blistings? (?:ha(?:s|ve) been |was |were )?(?:removed|taken down)\b|\b(?:removed|taken down) the (?:product )?listings?\b/i.test(p)
      && !/\b(?:requested|recommended|planned|not yet|may be|would be)\b/i.test(p));
  if (!product || !hazard || !removal) return null;
  const identifiers = $("#product-information").nextUntil("h2,h3").find("tr").toArray().flatMap(row => {
    const columns = $(row).children("td,th");
    if (columns.length !== 2) return [];
    const label = collapseWhitespace(columns.eq(0).text());
    const value = collapseWhitespace(columns.eq(1).text());
    return value && /^(?:brand|model(?: number)?|barcode(?: number)?|batch(?: number)?|SKU|(?:Amazon |AliExpress |Wish |eBay |TikTok |Temu |Shein )?(?:ASIN|item code|product ID|item ID|listing ID))$/i.test(label)
      ? [label + ": " + value] : [];
  });
  const bodyText = [product, "PSD notice: " + path.slice(-9), ...identifiers, hazard, removal].join("\n\n");
  if (bodyText.length > 5000) throw new Error("英国商品安全原文超出已核对的字段范围");
  return { url: listed.url, title: collapseWhitespace(doc.title), ...publication, excerpt: bodyText.slice(0, 500),
    bodyText, bodyHtml: null, bodyStatus: "ok", media: [] };
}

export async function readOpssMarketplaceRemovals(source: SourceRow): Promise<Candidate[]> {
  if (source.config.url !== opssMarketplaceRemovals) throw new Error("英国线上商品下架栏目只能读取已登记的官方订阅");
  await assertSourceAccess(source.id, "fetch_body");
  const originals = opssMarketplaceLinks(await page(opssMarketplaceRemovals));
  const items: Candidate[] = [];
  for (const original of originals) {
    const document = JSON.parse(await page(ukGov + "/api/content" + new URL(original.url).pathname)) as OpssDocument | null;
    const item = opssMarketplaceReport(original, document);
    if (item) items.push(item);
  }
  return items;
}
