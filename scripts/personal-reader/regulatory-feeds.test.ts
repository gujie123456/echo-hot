import assert from "node:assert/strict";
import test from "node:test";
import * as sourceReaders from "../../modules/commerce-desk/regulatory-feeds.ts";
import { euMarketplaceLinks, euMarketplaceNews, parseEuMarketplaceRelease } from "../../modules/commerce-desk/eu-marketplace-notices.ts";
import { cpscOnlineRecall, opssMarketplaceLinks, opssMarketplaceRemovals, opssMarketplaceReport, regulatoryFeeds,
  regulatoryLinks, parseRegulatoryArticle } from "../../modules/commerce-desk/regulatory-feeds.ts";

test("the EU case feed keeps original marketplace actions, not the index update, external news or photos", () => {
  const url = euMarketplaceNews + "temu-preliminary-finding";
  const row = (stage: string, day: string, href: string) => `<li>${day}: ${stage} (<a href="${href}">press release</a>)</li>`;
  const card = (service: string, rows: string) => `<div class="ecl-container">
    <div class="ecl-row"><div>Designated service</div><div class="ecl-col-8">${service}</div></div>
    <div class="ecl-row"><div>DSA enforcement actions</div><ul>${rows}</ul></div></div>`;
  const index = `<p>Information updated on 23 November 2026.</p>`
    + card("Google Search", row("information request", "23.11.2026", euMarketplaceNews + "search"))
    + card("Temu", row("preliminary findings", "17.11.2026", url) + row("preliminary findings", "17.11.2026", url)
      + row("future announcement", "24.11.2026", euMarketplaceNews + "future")
      + row("old decision", "16.10.2026", "https://elsewhere.example/press.release"));
  const links = euMarketplaceLinks(index, new Date("2026-11-23T18:00:00Z"));
  assert.deepEqual(links, [{ url, day: "2026-11-17", service: "Temu" }]);
  const page = `<link rel="canonical" href="${url}"><h1>Preliminary findings on the marketplace Temu</h1>
    <ul><li class="ecl-page-header__meta-item">PRESS RELEASE</li><li class="ecl-page-header__meta-item">Publication 17 November 2026</li></ul>
    <div class="cnt-teaser">The Commission has issued preliminary findings following an investigation of the marketplace's trader checks.</div>
    <div class="cnt-main-body"><p>Temu may respond to the preliminary findings. The Commission has not adopted a final decision in this proceeding.</p>
    <blockquote><p>A promotional quote from a third-party publication.</p></blockquote><figure>Unlicensed image © publisher</figure></div>`;
  const notice = parseEuMarketplaceRelease(links[0]!, page);
  assert.equal(notice?.publicationTime, "2026-11-17");
  assert.match(notice?.excerpt ?? "", /preliminary findings.*investigation[\s\S]*not adopted a final decision/);
  assert.doesNotMatch(notice?.excerpt ?? "", /promotional quote|Unlicensed image/);
  assert.equal(parseEuMarketplaceRelease(links[0]!, page.replace("Temu may respond", "All rights reserved. Temu may respond")), null);
  assert.throws(() => parseEuMarketplaceRelease(links[0]!, page.replace("Publication 17", "Publication 18")), /刊发日/);
  assert.throws(() => euMarketplaceLinks("<h1>Navigation only</h1>"), /未能识别/);
});

test("CPSC retains a dated official online recall and omits images, contacts and unrelated products", () => {
  const url = "https://www.cpsc.gov/Recalls/2027/Example-Recalls-Product";
  const item = {url, title:"Example Recalls Product", publishedAt:new Date("2026-11-19T05:00:00Z"), publicationTime:"2026-11-19"};
  const row = (label:string, value:string) => `<div class="view-rows"><div class="recall-product__field-title">${label}:</div>${value}</div>`;
  const page = `<link rel="canonical" href="${url}"><h1>${item.title}</h1>`
    + row("Recall Date","November 19, 2026") + row("Hazard","A part may detach.") + row("Remedy","Refund")
    + row("Recall number","27-090") + row("Name of Product","Example Item") + row("Sold Online At","Amazon.com")
    + row("Consumer Contact","unused@example.invalid") + '<img alt="advertisement" src="other.jpg">';
  const saved = cpscOnlineRecall(item,page);
  assert.equal(saved?.publicationTime,"2026-11-19");
  assert.match(saved?.bodyText ?? "",/Recall number: 27-090/);
  assert.match(saved?.bodyText ?? "",/Sales channel: Amazon.com/);
  assert.match(saved?.bodyText ?? "",/Remedy: Refund/);
  assert.doesNotMatch(saved?.bodyText ?? "",/advertisement|unused@example/);
  assert.equal(cpscOnlineRecall(item,page.replace("Sold Online At","Sold At").replace("Amazon.com","Hardware stores")),null);
  assert.throws(()=>cpscOnlineRecall({...item,publicationTime:"2026-11-20"},page),/原刊日期/);
  assert.throws(()=>cpscOnlineRecall(item,page.replace(url,url.replace("www.cpsc.gov","external.example"))),/链接/);
});

test("RappelConso retains named online sales with verified French scope and the first publication time", () => {
  // Fields from French ministry record 24116, with contact information represented by a sentinel.
  const record = {
    id: 24116, numero_fiche: "2026-11-0125", numero_version: 1, date_publication: "2026-11-20T15:01:31+00:00",
    libelle: "friton de canard", marque_produit: "maison ginisty", modeles_ou_references: "verrine 190g",
    identification_produits: ["$286$date de durabilité minimale$2029-11-21$"],
    nature_juridique_rappel: "volontaire (sans arrêté préfectoral)", zone_geographique_de_vente: "france entière",
    distributeurs: "vendu en remise directe au magasin et sur bienmanger.com", motif_rappel: "vs insuffisante",
    risques_encourus: "défaut de fabrication", conduites_a_tenir_par_le_consommateur: "ne plus consommer|rapporter le produit au point de vente",
    modalites_de_compensation: "remboursement", numero_contact: "test contact sentinel",
    lien_vers_la_fiche_rappel: "https://rappel.conso.gouv.fr/fiche-rappel/24116/interne",
  };
  const now = new Date("2026-11-23T10:00:00Z");
  assert.equal(typeof sourceReaders.rappelConsoOnlineRecalls, "function");
  const read = (records: unknown[]) => sourceReaders.rappelConsoOnlineRecalls({ total_count: records.length, results: records }, now);
  const [item] = read([record, record]);
  assert.equal(read([record, record]).length, 1);
  assert.equal(item?.url, record.lien_vers_la_fiche_rappel);
  assert.equal(item?.publicationTime, "2026-11-20T15:01:31.000Z");
  assert.equal(item?.sourceUpdatedAt?.toISOString(), "2026-11-20T15:01:31.000Z");
  assert.match(item?.bodyText ?? "", /法国.*RappelConso.*Licence Ouverte v2\.0/);
  assert.match(item?.bodyText ?? "", /资料最后更新：2026-11-20/);
  assert.match(item?.bodyText ?? "", /france entière/);
  assert.match(item?.bodyText ?? "", /bienmanger\.com/);
  assert.match(item?.bodyText ?? "", /286/);
  assert.doesNotMatch(item?.bodyText ?? "", /test contact sentinel/);
  assert.equal(read([{ ...record, distributeurs: "amazon, 1001innovations .com, cdiscount" }]).length, 1);
  const rejected = [
    { distributeurs: "magasins jour de  fete et fete ci fete ca" },
    { distributeurs: "sites de vente en ligne" },
    { distributeurs: "site internet de la marque" },
    { distributeurs: "magasins Carrefour (voir la liste sur www.carrefour.fr)" },
    { distributeurs: "ne sont pas vendus sur bienmanger.com" },
    { zone_geographique_de_vente: "suisse entière" },
    { numero_version: 2 },
    { date_publication: undefined },
    { date_publication: "2026-11-20T15:01:31" },
    { date_publication: "2026-02-30T15:01:31+00:00" },
    { date_publication: "2026-11-24T15:01:31+00:00" },
    { date_publication: "2026-11-01T15:01:31+00:00" },
    { lien_vers_la_fiche_rappel: "https://rappel.conso.gouv.fr/fiche-rappel/24141/interne" },
  ];
  for (const change of rejected) assert.deepEqual(read([{ ...record, ...change }]), [], JSON.stringify(change));
  assert.throws(() => sourceReaders.rappelConsoOnlineRecalls({ results: [] }, now), /RappelConso/);
  assert.deepEqual(read([]), []);
});

test("OPSS uses the first original publication and retains actual online listing removal and seller identifiers", () => {
  const base_path = "/product-safety-alerts-reports-recalls/product-safety-report-example-sold-via-amazon-2501-0001";
  const listed = { url: "https://www.gov.uk" + base_path, title: "Product Safety Report: Example sold via Amazon (2501-0001)",
    publishedAt: new Date("2025-01-09T10:54:59Z"), publicationTime: "2025-01-09T10:54:59Z" };
  const document = {
    base_path, title: listed.title, document_type: "product_safety_alert_report_recall",
    first_published_at: "2025-01-08T10:54:59+00:00",
    public_updated_at: "2025-01-09T10:54:59+00:00",
    links: { organisations: [{ title: "Office for Product Safety and Standards" }] },
    details: {
      metadata: { product_measure_type: ["import-rejected-at-border", "removal-of-listing-by-online-marketplace"],
        product_recall_alert_date: "2025-01-04" },
      body: '<h2 id="summary">Summary</h2><p>Product: Example sold via Amazon</p><p>Hazard: Packaging presents a choking risk.</p>'
        + '<h2 id="product-information">Product information</h2><table><tr><th>Amazon ASIN</th><td>AB1234</td></tr>'
        + '<tr><td>Product report</td><td><a href="https://private.example.invalid/">External files</a></td></tr></table>'
        + '<h2 id="corrective-action">Corrective action</h2>'
        + '<p>Contact external@example.invalid. The import has been rejected at the border and the listing removed by the online marketplace (Amazon).'
        + '<img alt="External image" src="external.jpg"></p><h3>Additional information</h3><p>Do not retain</p>',
    },
  };
  const item = opssMarketplaceReport(listed, document);
  assert.equal(item?.publicationTime, "2025-01-08T10:54:59.000Z");
  assert.equal(item?.bodyHtml, null);
  assert.deepEqual(item?.media, []);
  assert.match(item?.bodyText ?? "", /PSD notice: 2501-0001/);
  assert.match(item?.bodyText ?? "", /Amazon ASIN: AB1234/);
  assert.match(item?.bodyText ?? "", /listing removed by the online marketplace/);
  assert.doesNotMatch(item?.bodyText ?? "", /example\.invalid|External image|External files|Do not retain/);

  assert.equal(opssMarketplaceReport(listed, { ...document, details: { ...document.details,
    metadata: { product_measure_type: ["import-rejected-at-border"] } } }), null);
  assert.equal(opssMarketplaceReport(listed, { ...document, details: { ...document.details,
    body: document.details.body.replace("listing removed", "listing has not been removed") } }), null);
  assert.equal(opssMarketplaceReport(listed, { ...document, details: { ...document.details,
    body: document.details.body + "<p>All rights reserved.</p>" } }), null);
  assert.equal(opssMarketplaceReport(listed, { ...document, first_published_at: "2999-01-08T10:54:59Z" }), null);
  assert.throws(() => opssMarketplaceReport(listed, { ...document, first_published_at: undefined }), /首次发布/);
  assert.throws(() => opssMarketplaceReport({ ...listed, url: listed.url.replace("www.gov.uk", "redirect.example.invalid") }, document), /发布机构不一致/);
  assert.throws(() => opssMarketplaceReport(listed, { ...document, links: { organisations: [{ title: "Unknown" }] } }), /发布机构不一致/);
});

test("OPSS discovers a bounded set of canonical notices without adopting the Atom's update clocks", () => {
  const entries = Array.from({ length: 10 }, (_, i) => {
    const id = "2501-" + String(i).padStart(4, "0");
    const url = "https://www.gov.uk/product-safety-alerts-reports-recalls/product-recall-example-" + id;
    return { url, title: "Product Recall: Example " + id };
  });
  const render = ({ url, title }: { url: string; title: string }) => '<entry><title>' + title
    + '</title><updated>2025-02-20T15:00:00Z</updated><link rel="alternate" href="' + url + '"/></entry>';
  const xml = '<feed xmlns="http://www.w3.org/2005/Atom"><link rel="self" href="' + opssMarketplaceRemovals + '"/>'
    + render({ ...entries[0]!, url: entries[0]!.url.replace("www.gov.uk", "external.example.invalid") })
    + render(entries[0]!) + entries.map(render).join("") + '</feed>';
  assert.deepEqual(opssMarketplaceLinks(xml), entries.slice(0, 8));
  assert.throws(() => opssMarketplaceLinks(xml.replace(opssMarketplaceRemovals, "https://www.gov.uk/other.atom")), /线上下架频道/);
});

test("regulatory indexes pick merchant originals on the same official channel, leaving other links alone", () => {
  const ministry = regulatoryFeeds[0].feedUrl;
  const path = "/syxwfb/art/2026/art_" + "a".repeat(32) + ".html";
  const official = new URL(path, ministry).href;
  const link = (url: string, title: string) => `<a href="${url}" title="${title}">${title}</a>`;
  assert.deepEqual(regulatoryLinks(ministry, [
    link(path, "电商月启动"), link(path, "电商月启动"), link("https://example.invalid" + path, "电商"),
    link(path.replace("a".repeat(32), "b".repeat(32)), "两国会谈"),
  ].join("")), [official]);
  assert.deepEqual(regulatoryLinks(ministry, link(path, "两国会谈")), []);
  assert.throws(() => regulatoryLinks(ministry, "<p>暂不可用</p>"), /目录/);
});

test("short ministry excerpts use official metadata, Beijing publication time and the ministry's original label", () => {
  const feed = regulatoryFeeds[0].feedUrl;
  const url = new URL("/syxwfb/art/2026/art_" + "a".repeat(32) + ".html", feed).href;
  const raw = '<meta name="ArticleTitle" content="电商活动开幕"><meta name="PubDate" content="2026-11-07 13:14">'
    + '<meta name="ContentSource" content="商务部新闻办公室"><meta name="Description" content="上海启动电商活动。">'
    + '<section class="article-tool">类型：原创</section>';
  assert.deepEqual(parseRegulatoryArticle(feed, url, raw), { title: "电商活动开幕", url, publishedAt: "2026-11-07T13:14:00+08:00", excerpt: "上海启动电商活动。" });
  const withBody = raw + '<div class="art-con"><p>启动仪式。</p><p>11月7日至30日，东盟网购节开放参与。</p></div><footer><p>推广链接</p></footer>';
  assert.equal(parseRegulatoryArticle(feed, url, withBody, true)?.sourceText, "启动仪式。\n\n11月7日至30日，东盟网购节开放参与。");
  assert.equal(parseRegulatoryArticle(feed, url, withBody)?.sourceText, undefined);
  assert.equal(parseRegulatoryArticle(feed, url, withBody.replace("原创", "转载"), true), null);
  assert.equal(parseRegulatoryArticle(feed, url, raw.replace("商务部新闻办公室", "新华社")), null);
  assert.throws(() => parseRegulatoryArticle(feed, url, raw.replace("11-07", "02-30")), /日期/);
  const credited = raw.replace("类型：原创", '<div class="at-left"><p>来源：商务部新闻办公室'
    + '<span>类型：原创</span><span>分类：新闻</span><span> 2026-11-07 13:09</span></p></div>')
    + '<div class="related"><span>2026-11-10 18:00</span></div>';
  assert.equal(parseRegulatoryArticle(feed, url, credited)?.publishedAt, "2026-11-07T13:09:00+08:00");
  assert.equal(parseRegulatoryArticle(feed, url, credited.replace('name="PubDate"', 'name="Unused"'))?.publishedAt,
    "2026-11-07T13:09:00+08:00");
});

test("Hainan credits only local originals and retains a bounded extract even when the page has a long body", () => {
  const feed = regulatoryFeeds[1].feedUrl;
  const path = "./202611/t20261104_4173427.html";
  const [url] = regulatoryLinks(feed, '<div class="gly-r-nr2"><ul><li><a href="' + path + '">双十一合规提示</a></li>'
    + '<li><a href="https://example.invalid/">平台收费</a></li></ul></div>');
  assert.equal(url, "https://amr.hainan.gov.cn/yw/gzdt/202611/t20261104_4173427.html");
  const raw = '<meta name="AtricleTitle" content="双十一合规提示"><meta name="PubDate" content="2026-11-04 16:57">'
    + '<meta name="ContentSource" content="海南省市场监督管理局"><div class="zx-xxxqy-nr"><div class="trs_web">' + "规范促销。".repeat(80) + '</div></div>';
  const item = parseRegulatoryArticle(feed, url!, raw);
  assert.equal(item?.excerpt?.length, 180);
  assert.equal(item?.publishedAt, "2026-11-04T16:57:00+08:00");
  assert.equal(parseRegulatoryArticle(feed, url!, raw.replace("海南省市场监督管理局", "外部媒体")), null);
});
