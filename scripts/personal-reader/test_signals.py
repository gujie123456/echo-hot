import unittest

from signals import business_signals


CHECKED = "2030-11-06T22:00:00+08:00"


def article(excerpt, path="one", date=CHECKED):
    return {"url": "https://example.invalid/" + path, "title": "订阅快讯", "publishedAt": date, "excerpt": excerpt}


def channel(items, source="媒体甲", status="ok"):
    return {"source": source, "name": source + "栏目", "status": status, "items": items}


def snapshot(*channels):
    return {"checkedAt": CHECKED, "channels": list(channels)}


class MerchantSignals(unittest.TestCase):
    def test_split_mixed_brief_and_link_exact_evidence_and_article_score(self):
        line = "巨量引擎取消代理商返点"
        notice = "京东调整退货规则，11月15日起正式施行"
        campaign = "天猫开启商家报名，报名截止至11月20日"
        item = article(f"{line}；{notice}；{campaign}；天猫举办活动刷新销量纪录；京东新手机售价899元。")
        data = snapshot(channel([item]))
        report = {"checkedAt": CHECKED, "results": [{**item, "score": 55}]}
        results = business_signals(data, report)
        self.assertEqual([(r["evidence"], r["category"]) for r in results],
                         [(line, "费用变化"), (notice, "平台规则"), (campaign, "活动变化")])
        fee, rule, event = results
        self.assertEqual(fee["audience"], "代理商")
        self.assertIsNone(fee["effectiveDate"])
        self.assertEqual(rule["effectiveDate"], "11月15日")
        self.assertEqual(event["deadline"], "11月20日")
        for card in results:
            self.assertIn(card["evidence"], item["excerpt"])
            self.assertTrue(card["recent"])
            self.assertNotIn("score", card)
            self.assertEqual(card["sources"][0]["url"], item["url"])
            self.assertEqual(card["sources"][0]["articleScore"], 55)
        report["results"][0]["excerpt"] = "另一份材料"
        self.assertIsNone(business_signals(data, report)[0]["sources"][0]["articleScore"])

    def test_merge_repeated_quote_and_retain_new_terms_and_historical_records(self):
        quote = "淘宝下调代理商返点"
        first = article(quote)
        republication = article(quote, "two")
        other_terms = article(quote + "，仅限上海地区", "three")
        old = article(quote, "four", "2029-01-01T06:00:00Z")
        data = snapshot(channel([first, other_terms, old]), channel([first]), channel([republication], "媒体乙"))
        cards = business_signals(data, None)
        self.assertEqual(len(cards), 3)
        self.assertEqual(len({c["id"] for c in cards}), 3)
        merged = next(c for c in cards if len(c["sources"]) == 2)
        self.assertEqual({s["source"] for s in merged["sources"]}, {"媒体甲", "媒体乙"})
        self.assertEqual(merged["id"], business_signals(snapshot(channel([first])), None)[0]["id"])
        self.assertFalse(cards[-1]["recent"])
        self.assertTrue(all(c["recent"] for c in cards[:-1]))

    def test_omit_unusable_material_and_non_changes(self):
        items = [article("京东下调服务费", "future", "2031-02-01T00:00:00Z"),
                 article("京东下调服务费", "unknown", None),
                 article("美团开放商家报名", "old", "2030-11-04T13:59:59Z"),
                 article("京东下调服务费", "boundary", "2030-11-04T14:00:00Z"),
                 article("京东下调服务费。平台随后辟谣。", "false"),
                 article("拼多多上调手机售价；京东未调整服务费；美团下调佣金收入预测；小红书推66元会员卡", "noise"),
                 article("京东是否取消服务费？", "question"),
                 article("管理部门发布住房销售新规", "housing")]
        stale = channel([article("天猫下调佣金", "stale")], status="error")
        results = business_signals(snapshot(channel(items), stale), None)
        self.assertEqual([(c["platform"], c["recent"]) for c in results], [("京东", True), ("美团", False)])

    def test_related_fee_reports_keep_conflicting_terms_with_their_own_dates_and_urls(self):
        newest = article("天猫推90天免佣两年扶持新商")
        earlier = article("天猫升级新商政策，90天免佣延至两年", "two", "2030-11-04T16:00:00+08:00")
        different = article("天猫取消新商保证金", "three")
        too_old = article("天猫新商免佣三个月", "four", "2029-11-04T16:00:00+08:00")
        cards = business_signals(snapshot(channel([newest, earlier, different, too_old])), None)
        card = next(item for item in cards if item["evidence"] == newest["excerpt"])
        self.assertEqual([(s["url"], s["evidence"], s["publishedAt"]) for s in card["relatedSources"]],
                         [(earlier["url"], earlier["excerpt"], earlier["publishedAt"])])

    def test_recruitment_headline_is_a_lead_without_converting_member_price_to_merchant_fees(self):
        item = article("小红书上线会员卡，会员年费66元。")
        item["title"] = "小红书电商会员卡开启招商"
        unrelated = {**item, "url": item["url"] + "other", "excerpt": "行业热点盘点"}
        foreign = {**channel([article("京东下调佣金", "foreign")]), "market": "cross_border"}
        cards = business_signals(snapshot(channel([item, unrelated]), foreign), None)
        self.assertEqual([(c["evidence"], c["evidenceOrigin"], c["category"]) for c in cards],
                         [(item["title"], "报道标题", "活动变化")])
        self.assertIsNone(cards[0]["deadline"])
        self.assertIsNone(cards[0]["effectiveDate"])


if __name__ == "__main__":
    unittest.main()
