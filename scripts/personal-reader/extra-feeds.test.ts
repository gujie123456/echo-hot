import assert from "node:assert/strict";
import test from "node:test";
import { extraFeeds, isExtraDirectory, parseEbrunFlash, parseEbrunIndex, parsePaiRetail } from "./extra-feeds.ts";

import { checkChwangPublication } from "./chwang-dates.ts";
import { datedNewsCard, newsroomCards, parseMerchantNewsroom, parseAlibabaNewsroom, alibabaArticlePreview } from "./retail-newsrooms.ts";

test("retail index cards match each publisher synopsis to the dated desktop original", () => {
  const card = (url: string, stamp: string) => `<section class="news-item" data-acpos="web_label_feed">
    <h3 class="title"><a href="${url}">免佣变化</a></h3><p class="desc">平台公布适用范围。</p><p class="date">${stamp}</p></section>`;
  const url = "https://www.ebrun.com/20261105/123456.shtml";
  assert.deepEqual(parseEbrunIndex(card(url, "2026-11-05 17:35:28") + card(url, "2026-11-05 17:35:28")
      + card("https://example.com/20261105/123456.shtml", "2026-11-05 17:35:28")), [
    {url, title: "免佣变化", excerpt: "平台公布适用范围。", publishedAt: "2026-11-05T17:35:28.000+08:00"},
  ]);
  assert.throws(() => parseEbrunIndex("<p>内容暂不可用</p>"));
});

test("Ebrun flash cards use their visible date groups and remain separate from platform labels", () => {
  const heading = (year: string, day: string) => `<li class="quick-list__item quick-list__first">
    <p class="quick-list__item-year">${year}</p><p class="quick-list__item-date">${day}</p></li>`;
  const card = (url: string, time: string, visible = "true") => `<li class="quick-list__item" data-show="${visible}">
    <p class="quick-list__item-date">${time}</p><h3 class="quick-list__item-title"><a href="${url}">平台调整费用</a></h3>
    <p class="quick-list__item-desc">适用店铺与生效日 ...</p></li>`;
  const first = "https://www.ebrun.com/ebrungo/zb/100001.shtml";
  const second = "https://www.ebrun.com/20261231/100002.shtml";
  const html = `<ul id="quick-list">${heading("2027", "1.1")}${card(first + "?from=feed", "00:03")}
    ${card(first, "00:03")}${card("https://example.com/ebrungo/zb/100003.shtml", "00:02")}
    ${card("https://www.ebrun.com/ebrungo/zb/100004.shtml", "00:01", "false")}
    ${heading("2026", "12.31")}${card(second, "23:58")}</ul>
    <aside>${card("https://www.ebrun.com/ebrungo/zb/100005.shtml", "23:59")}</aside>`;
  assert.deepEqual(parseEbrunFlash(html), [
    {url:first, title:"平台调整费用", excerpt:"适用店铺与生效日 ...", publishedAt:"2027-01-01T00:03:00.000+08:00"},
    {url:second, title:"平台调整费用", excerpt:"适用店铺与生效日 ...", publishedAt:"2026-12-31T23:58:00.000+08:00"},
  ]);
  const feed = extraFeeds.find(feed => feed.feedUrl === "https://www.ebrun.com/newest/");
  assert.equal(feed?.source, "亿邦动力");
  assert.equal(feed?.name, "亿邦动力 · 电商快讯");
  assert.equal(isExtraDirectory(feed!.feedUrl), true);
});

test("Ebrun flash cards never inherit a date across a missing or invalid day heading", () => {
  const card = (id: number, time: string) => `<li class="quick-list__item" data-show="true">
    <p class="quick-list__item-date">${time}</p><h3 class="quick-list__item-title">
    <a href="/ebrungo/zb/${id}.shtml">平台公告</a></h3></li>`;
  const heading = (year: string, day: string) => `<li class="quick-list__item quick-list__first">
    <p class="quick-list__item-year">${year}</p><p class="quick-list__item-date">${day}</p></li>`;
  const html = `<ul id="quick-list">${card(1, "10:00")}${heading("2026", "11.21")}${card(2, "09:00")}
    ${card(3, "25:01")}${card(6, "24:00")}${card(7, "12:60")}${heading("2026", "11.31")}${card(4, "08:30")}
    ${heading("", "11.20")}${card(5, "08:00")}</ul>`;
  const items = parseEbrunFlash(html);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.url, "https://www.ebrun.com/ebrungo/zb/2.shtml");
  assert.equal(items[0]!.publishedAt, "2026-11-21T09:00:00.000+08:00");
  assert.throws(() => parseEbrunFlash("<p>暂不可用</p>"), /原刊日期/);
  assert.throws(() => parseEbrunFlash(`<ul id="quick-list">${card(1, "10:00")}</ul>`), /原刊日期/);
});

test("retain visible retail cards, pairing absolute publication times only with the matching headline", () => {
  const nodes = [
    {url:"/p/one",title:"平台调整活动条件",published_at:"2026-11-05 08:01:02",summary:"内部字段不展示"},
    {url:"/p/two",title:"先前的题目",published_at:"2026-11-04 11:00:00"},
    {url:"/p/hidden",title:"未在列表显示",published_at:"2026-11-05 09:00:00"},
  ];
  const block = {json:{rehydrate:{list:{data:{posts:{edges:nodes.map(node=>({node}))}}}}}};
  const dateScript = '<script>(window[Symbol.for("ApolloSSRDataTransport")] ??= []).push(' + JSON.stringify(block) + ')</script>';
  const cards = '<h3><a href="/p/one">平台调整活动条件</a></h3><div class="break-all">报名条件及优惠调整。</div>'
    + '<time>2小时前</time><h3><a href="/p/two">标题已修订</a></h3><h3><a href="/p/one">平台调整活动条件</a></h3>';
  assert.deepEqual(parsePaiRetail(dateScript+cards), [
    {title:"平台调整活动条件",url:"https://www.pai.com.cn/p/one",publishedAt:"2026-11-05T08:01:02.000+08:00",excerpt:"报名条件及优惠调整。"},
    {title:"标题已修订",url:"https://www.pai.com.cn/p/two",publishedAt:null,excerpt:null}
  ]);
  assert.throws(()=>parsePaiRetail(cards), /发布日期/);
});

test("flash articles retain the visible brief and do not inherit related or invisible headlines", () => {
  const node = {url:"/news/retail", title:"支付方式已开放", published_at:"2026-11-05 12:05:20"};
  const data = {json:{rehydrate:{a:{data:{posts:{edges:[{node}]}}}}}};
  const html = '<script>(window[Symbol.for("ApolloSSRDataTransport")] ??= []).push(' + JSON.stringify(data) + ')</script>' +
    '<ol><li><time>1天前</time><h3><a href="/news/retail">支付方式已开放</a></h3><div>支持商家核对交易流水。</div></li></ol>' +
    '<aside><h3><a href="/p/other">其他新闻</a></h3></aside>';
  assert.deepEqual(parsePaiRetail(html, "https://www.pai.com.cn/news"), [{title:node.title,
    url:"https://www.pai.com.cn/news/retail", publishedAt:"2026-11-05T12:05:20.000+08:00", excerpt:"支持商家核对交易流水。"
  }]);
});


test("conflicting feed and original clocks never surface future stories or move an event into a newer day", () => {
  const item = {url:"https://www.chwang.com/news/123", title:"新公告", excerpt:"细则", publishedAt:"2026-11-07T07:51:13Z"};
  const html = (later: string) => '<link rel="canonical" href="' + item.url + '"><meta property="bytedance:published_time" content="'+item.publishedAt+'">' +
    '<script type="application/ld+json">'+JSON.stringify({headline:item.title,datePublished:later})+'</script>';
  assert.equal(checkChwangPublication(item,html("2026-11-07T15:51:13Z"), Date.parse("2026-11-07T10:00:00Z")),false);
  assert.equal(checkChwangPublication(item,html("2026-11-07T15:51:13Z"), Date.parse("2026-11-07T16:15:00Z")),true);
  assert.equal(checkChwangPublication(item,html("2026-11-07T16:01:00Z"), Date.parse("2026-11-08T08:00:00Z")),false);
  assert.equal(checkChwangPublication(item,"<p>Missing story</p>",Date.now()),false);
});

test("an original must confirm the same headline and full publication timestamp", () => {
  const jd = "https://jdcorporateblog.com/posts/";
  const item = {url:jd, title:"Merchant update", excerpt:null, publishedAt:null};
  const meta = '<link rel="canonical" href="'+jd+'"><meta property="article:published_time" content="2026-11-03T03:08:16+00:00"><meta property="og:description" content="Options for sellers">';
  assert.deepEqual(datedNewsCard(item,meta+'<h1>Merchant update</h1>'),{...item,publishedAt:"2026-11-03T11:08:16.000+08:00",excerpt:"Options for sellers"});
  assert.deepEqual(datedNewsCard(item,meta+'<h1>Different page</h1>'),item);
  const foreign = '<div class="card-list__content"><a href="https://other.example/article/10.html"><h3>外围广告</h3></a></div>';
  assert.throws(()=>newsroomCards("https://www.jiemian.com/lists/847.html", foreign));
  const card = '<a href="/news/NN123"><h2>平台商家公告</h2><div>范围说明</div><span>商家生态</span><span>2026-10-23</span></a>';
  assert.deepEqual(parseMerchantNewsroom(card),[{title:"平台商家公告",url:"https://www.meituan.com/news/NN123",excerpt:"范围说明",publicationDay:"2026-10-23",publishedAt:null}]);
  assert.throws(()=>parseMerchantNewsroom(card.replace("商家生态","其他栏目")));
});


test("official company announcements preserve day precision and require the matching original", () => {
  const card = (id: string, date: string, title: string) => `<a class="component-news-list-item" href="/en-US/document-${id}">
    <div class="component-title">${title}</div><div class="date-date">${date}</div></a>`;
  const first = card("123", "November 19, 2026", "Results announced");
  const items = parseAlibabaNewsroom(first + first + card("124", "November 6, 2026", "Results scheduled")
    + card("125", "November 31, 2026", "Invalid") + card("../foreign", "November 20, 2026", "Other"));
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], {url:"https://home.alibabagroup.com/en-US/document-123", title:"Results announced", excerpt:null, publishedAt:null, publicationDay:"2026-11-19"});
  assert.equal(items[1]!.publicationDay,"2026-11-06");
  assert.throws(() => parseAlibabaNewsroom("<p>Temporarily unavailable</p>"), /原刊日期/);
  const detail = `<div class="doc-detail"><div class="content-container"><div class="inner-inner-title">Results announced</div><div class="date">November 19, 2026</div><div class="document-content"><p>Merchants can use the <a href="https://example.test/feature">new feature</a>.</p></div></div></div>`;
  assert.equal(alibabaArticlePreview(items[0]!, detail).excerpt, "Merchants can use the new feature.");
  assert.equal(alibabaArticlePreview(items[0]!, detail.replace("Results announced", "Other")).excerpt, null);
  assert.equal(alibabaArticlePreview(items[0]!, detail.replace("November 19", "November 20")).excerpt, null);
  assert.equal(alibabaArticlePreview(items[0]!, detail.replace(/<p>.*?<\/p>/, "<p>This press release is available in PDF version only.</p>")).excerpt, null);
});
