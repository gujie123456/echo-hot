"""Local reader decisions. Run with python3 -B -m unittest discover -s scripts/personal-reader."""
import json
import unittest
from pathlib import Path
from unittest.mock import patch

from score import INDEXED_EVIDENCE, article_rows, digest, gate, grade_form, metadata_only, paired_pai_articles, parsed_date, score_form, select
from evaluate import evaluate, evaluate_prefilter, extract


RULES = {"prefilterPrompt": "pre", "scorePrompt": "score", "scoreCalls": 2,
         "historicalAfterHours": 48, "thresholds": {"T1": 60, "T2": 76}}
CHECKED = "2030-03-03T12:00:00+08:00"
URL = "https://example.invalid/one"


def article(url=URL, title="演练通知", excerpt="平台已公布新的发货规则，下周五起执行。", date=CHECKED):
    return {"url": url, "title": title, "excerpt": excerpt, "publishedAt": date}


def snapshot(*channels):
    return {"checkedAt": CHECKED, "channels": [
        {"source": source, "name": source + "演练", "status": "ok", "items": items}
        for source, items in channels]}


class LocalSelection(unittest.TestCase):
    def test_summary_fallback_rechecks_cached_scores_that_treated_it_as_full_text(self):
        data = snapshot(("亿邦动力", [article()]))
        data["channels"][0]["tier"] = "T2"
        def infer(system, content):
            if system == "pre":
                return {"label": "PASS"}
            self.assertIn("【仅摘要（未提供完整原文）】\n"+article()["excerpt"], content)
            return {"attentionScore": 70}

        body = article_rows(data)[0]
        inputs = body.pop("modelInput")
        body.pop("sourceTier")
        report = select(data, RULES, model_id="fixture", model_fingerprint="same", infer=infer)
        row = report["results"][0]
        self.assertEqual(row["score"], 70)
        labels = {"checkedAt": CHECKED, "cases": [{"url": URL, "tier": "T2", "inputHash": row["materialHash"]}]}
        self.assertEqual(extract(labels, data), data)
        old = {**row, "materialHash": digest([body, inputs]), "firstScore": 50, "secondScore": 50}
        rescored = select(data, RULES, model_id="fixture", model_fingerprint="same", infer=infer,
                          previous={"results": [old]})
        self.assertEqual(rescored["results"][0], row)
        cached = select(data, RULES, model_id="fixture", model_fingerprint="same",
                        infer=lambda *args: self.fail("correctly labeled scores should be reused"), previous=report)
        self.assertEqual(cached["results"][0], row)

    def test_pai_pairing_requires_exact_unambiguous_publisher_and_time(self):
        from copy import deepcopy
        post = article("https://www.pai.com.cn/p/one", "平台 已公布调整", "正式公告。",
                       "2030-03-03T11:59:53+08:00")
        flash = article("https://www.pai.com.cn/news/two", "平台  已公布调整", "平台已公布正式公告，明确了费用调整。")
        base = article_rows(snapshot(("电商派", [post, flash])))
        check = lambda rows: paired_pai_articles(rows, parsed_date(CHECKED))
        self.assertEqual(check(base), {post["url"]: flash["url"]})
        for field, value in [
            ("source", "另一家媒体"), ("url", "https://other.example/p/one"),
            ("publishedAt", "2030-03-03T11:57:00+08:00"), ("publishedAt", "2030-03-03T12:00:01+08:00"),
            ("publishedAt", None), ("publicationDay", "2030-03-03"), ("publicationMonth", "2030-03"),
            ("reviewNote", True), ("officialEvent", {"phase": "announced"}), ("editorialHold", True),
            ("feedActive", False), ("excerpt", ""), ("title", "平台发布另一项调整"),
        ]:
            with self.subTest(field=field, value=value):
                rows = deepcopy(base)
                rows[0][field] = value
                self.assertEqual(check(rows), {})
        boundary = deepcopy(base)
        boundary[0]["publishedAt"] = CHECKED
        boundary[1]["publishedAt"] = "2030-03-03T11:58:00+08:00"
        self.assertEqual(len(check(boundary)), 1)
        boundary[1]["publishedAt"] = "2030-03-03T11:57:59+08:00"
        self.assertEqual(check(boundary), {})
        ambiguous = deepcopy(base) + [{**base[0], "url": "https://www.pai.com.cn/p/three"}]
        self.assertEqual(check(ambiguous), {})
        both_posts = deepcopy(base)
        both_posts[0]["url"] = "https://www.pai.com.cn/p/four"
        both_posts[1]["url"] = "https://www.pai.com.cn/p/five"
        self.assertEqual(check(both_posts), {})

    def test_pai_pair_reuses_representative_scores_and_keeps_both_originals(self):
        post = article("https://www.pai.com.cn/p/one", excerpt="费用下调。",
                       date="2030-03-03T11:59:53+08:00")
        flash = article("https://www.pai.com.cn/news/two", excerpt="平台已公布费用下调，调整适用条件见公告。")
        make = lambda items: {**snapshot(("电商派", items)), "channels": [
            {"source": "电商派", "name": "电商派快讯", "status": "ok", "tier": "T2", "items": items},
            {"source": "电商派", "name": "电商派零售", "status": "ok", "tier": "T2", "items": [post]},
        ]}
        for points in (90, 50):
            with self.subTest(points=points):
                calls = []
                def infer(system, content):
                    calls.append(system)
                    if system == "pre":
                        return {"label": "PASS"}
                    if system == "score":
                        return {"attentionScore": points}
                    material = json.loads(content)["material"]
                    return {"decision": "select", "occurrence": "confirmed", "quote": material["excerpt"],
                            "reason": "已公布调整", "match": 0}
                paired = make([flash, post])
                result = select(paired, RULES, model_id="fixture", model_fingerprint="same", infer=infer)
                rows = {r["url"]: r for r in result["results"]}
                self.assertEqual(set(rows), {post["url"], flash["url"]})
                self.assertEqual(calls.count("score"), 2)
                self.assertEqual(calls.count("pre"), 1)
                self.assertEqual(rows[flash["url"]]["status"], "selected" if points == 90 else "below_threshold")
                duplicate = rows[post["url"]]
                self.assertEqual((duplicate["status"], duplicate["duplicateOf"]), ("duplicate", flash["url"]))
                self.assertIsNone(duplicate["score"])
                self.assertEqual(duplicate["excerpt"], post["excerpt"])
                self.assertFalse(duplicate.get("confirmedOccurrence"))
                reused = select(paired, RULES, model_id="fixture", model_fingerprint="same",
                                infer=lambda *args: self.fail("valid representative cache should be reused"), previous=result)
                self.assertEqual(reused["results"], result["results"])
                # A removed representative makes the remaining original independently eligible.
                calls.clear()
                restored = select(make([post]), RULES, model_id="fixture", model_fingerprint="same", infer=infer, previous=result)
                self.assertEqual(len(restored["results"]), 1)
                self.assertEqual(calls.count("score"), 2)
                self.assertNotIn("duplicateOf", restored["results"][0])

    def test_numbered_dates_and_launch_caveats_are_not_substantive_official_evidence(self):
        for line in ["8.2.本规范自2026年【11】月【21】日起生效。",
                     "本规范将于2026年12月09日正式生效，感谢您的关注与支持！",
                     "本规范适用于商家在平台发布、销售兽药的行为。",
                     "规则预计于2026年【11】月【27】日生效，公示期满平台将另行发布正式生效规则。",
                     "本规则于2026年11月20日修订，于2026年12月2日正式生效（具体以产品实际上线时间为准）。"]:
            self.assertTrue(metadata_only(line), line)
        self.assertFalse(metadata_only("3.6.1.商家应在儿童化妆品详情页展示小金盾标志。"))
        self.assertFalse(metadata_only("12月2日起，支付到揽收时长考核权重为15%。"))

    def test_cached_date_only_official_selection_rechecks_evidence_without_rescoring(self):
        date_line = "8.2.本规范自2026年【11】月【21】日起生效。"
        clause = "3.6.1.商家应在儿童化妆品详情页展示小金盾标志。"
        item = article(title="儿童化妆品详情页须展示小金盾", date=None, excerpt=date_line + "\n" + clause)
        item["officialEvent"] = {"phase": "effective", "eventDay": "2030-03-03", "effectiveDay": "2030-03-03",
                                 "checkedAt": CHECKED, "summary": "要求商家展示标识。", "relatedUrls": []}
        data = snapshot(("官方", [item]))
        data["channels"][0].update(tier="T1", refreshMode="verified")
        verdict = {"decision": "select", "occurrence": "confirmed", "reason": "原文支持要求", "match": 0}
        def earlier(system, _):
            if system == "pre": return {"label": "PASS"}
            if system == "score": return {"attentionScore": 79}
            return {**verdict, "quote": date_line}
        with patch("score.OFFICIAL_QUOTE_VERSION", "substantive-official-quote-v2"), patch("score.metadata_only", return_value=False):
            old = select(data, RULES, model_id="fixture", model_fingerprint="same-model", infer=earlier)
        self.assertEqual(old["results"][0]["evidence"], date_line)
        calls = []
        def review(system, content):
            self.assertNotIn(system, {"pre", "score"})
            material = json.loads(content)["material"]
            calls.append(material)
            if "evidenceLines" not in material:
                return {**verdict, "quote": date_line}
            self.assertEqual(material["evidenceLines"], [{"id": 1, "text": clause}])
            return {**verdict, "evidenceLine": 1}
        result = select(data, RULES, model_id="fixture", model_fingerprint="same-model", infer=review, previous=old)["results"][0]
        self.assertEqual(len(calls), 2)
        self.assertEqual((result["firstScore"], result["secondScore"], result["evidence"], result["status"]), (79, 79, clause, "selected"))

    def test_rejection_review_migrates_only_exact_prior_acceptances_without_rescoring(self):
        data = snapshot(("Shopify", [article()]))
        for label in ("PASS", "UNKNOWN"):
            def earlier(system, _):
                if system == "pre":
                    return {"label": label}
                if system == "score":
                    return {"attentionScore": 77}
                return {"decision": "select", "occurrence": "confirmed", "quote": article()["excerpt"], "reason": "已公布", "match": 0}
            with patch("score.VERSION", "private-rss-v7"), patch("score.OFFICIAL_QUOTE_VERSION", "substantive-official-quote-v2"):
                old = select(data, RULES, model_id="fixture", model_fingerprint="same-model", infer=earlier)
            rules = {**RULES, "prefilterReviewPrompt": "review"}
            def unexpected(*_):
                self.fail("an unchanged accepted v7 item must keep its scores and matching gate")
            migrated = select(data, rules, model_id="fixture", model_fingerprint="same-model", infer=unexpected, previous=old)
            row = migrated["results"][0]
            self.assertEqual((row["prefilter"], row["score"], row["status"]), (label, 77, "selected"))
            self.assertNotEqual(row["ruleVersion"], old["ruleVersion"])
            for changed_data, changed_rules, fingerprint in [
                    (data, {**rules, "scorePrompt": "changed-score"}, "same-model"),
                    (data, rules, "new-model"),
                    (snapshot(("Shopify", [article(excerpt="另一项实际操作说明。")])), rules, "same-model"),
                    (data, {**rules, "thresholds": {**rules["thresholds"], "T1": 70}}, "same-model")]:
                calls = []
                def fresh(system, _):
                    calls.append(system)
                    return {"label": "PASS"} if system == "pre" else {"attentionScore": 30}
                result = select(changed_data, changed_rules, model_id="fixture", model_fingerprint=fingerprint, infer=fresh, previous=old)
                self.assertEqual(result["results"][0]["score"], 30)
                self.assertEqual(calls, ["pre", changed_rules["scorePrompt"], changed_rules["scorePrompt"]])
        with patch("score.VERSION", "private-rss-v7"), patch("score.OFFICIAL_QUOTE_VERSION", "substantive-official-quote-v2"):
            rejected = select(data, RULES, model_id="fixture", model_fingerprint="same-model", infer=lambda *_: {"label": "BLOCK"})
        seen = []
        def review(system, _):
            seen.append(system)
            if system == "pre": return {"label": "BLOCK"}
            if system == "review": return {"label": "PASS"}
            return {"attentionScore": 30}
        revived = select(data, rules, model_id="fixture", model_fingerprint="same-model", infer=review, previous=rejected)
        self.assertEqual(revived["results"][0]["status"], "below_threshold")
        self.assertEqual(seen, ["pre", "review", "score", "score"])

    def test_block_requires_independent_confirmation_but_never_bypasses_scoring(self):
        rules = {**RULES, "prefilterReviewPrompt": "review"}
        for first, second, expected, reviews, scores in [
                ("PASS", "BLOCK", "below_threshold", 0, 2),
                ("UNKNOWN", "BLOCK", "below_threshold", 0, 2),
                ("BLOCK", "PASS", "below_threshold", 1, 2),
                ("BLOCK", "UNKNOWN", "below_threshold", 1, 2),
                ("BLOCK", "BLOCK", "irrelevant", 1, 0),
                ("BLOCK", "invalid", "failed", 1, 0)]:
            with self.subTest(first=first, second=second):
                calls = []
                def infer(system, user):
                    calls.append((system, user))
                    if system in {"pre", "review"}:
                        return {"label": first if system == "pre" else second, "reason": "材料关联判断"}
                    if system == "score":
                        return {"attentionScore": 30}
                    self.fail("low scores must not reach the selection gate")
                data = snapshot(("Shopify", [article()]))
                report = select(data, rules, model_id="fixture", model_fingerprint="hash", infer=infer)
                row = report["results"][0]
                self.assertEqual(row["status"], expected)
                self.assertEqual(sum(s == "review" for s, _ in calls), reviews)
                self.assertEqual(sum(s == "score" for s, _ in calls), scores)
                if reviews:
                    self.assertEqual(calls[0][1], calls[1][1], "the review must not receive the first verdict")
                if expected != "failed":
                    def unexpected(*_):
                        self.fail("an unchanged completed relevance review was called again")
                    reused = select(data, rules, model_id="fixture", model_fingerprint="hash", infer=unexpected, previous=report)
                    self.assertEqual(reused["results"][0]["prefilterChecks"], row["prefilterChecks"])

    def test_prefilter_recall_keeps_unknown_and_requires_identical_complete_materials(self):
        labels = {"cases": [{"url": "guide", "inputHash": "a", "expected": "PASS"},
                            {"url": "energy", "inputHash": "b", "expected": "BLOCK"}]}
        first = [{"url": "guide", "inputHash": "a", "label": "UNKNOWN"},
                 {"url": "energy", "inputHash": "b", "label": "BLOCK"}]
        second = [{**first[0], "label": "BLOCK"}, {**first[1], "label": "PASS"}]
        result = evaluate_prefilter(labels, {"runs": [first, second]})
        self.assertEqual(result["runs"][0]["relevantRetained"], 1)
        self.assertEqual(result["runs"][0]["unrelatedBlocked"], 1)
        self.assertEqual(result["runs"][1]["missedRelevant"], ["guide"])
        self.assertEqual(result["runs"][1]["unrelatedRetained"], ["energy"])
        self.assertEqual(result["unstableLabels"], ["guide", "energy"])
        for invalid in [first[:1], first + first[:1], [{**first[0], "inputHash": "changed"}, first[1]]]:
            with self.assertRaises(ValueError):
                evaluate_prefilter(labels, {"runs": [invalid]})

    def test_local_form_applies_the_site_weights_and_evidence_cap(self):
        rubric = (Path(__file__).resolve().parents[2] / "industry/prompts/selection-score.md").read_text()
        _, weights = score_form(rubric)
        grades = {"kind": "industry_event", "sig": 7, "nov": 6, "cred": 9, "reson": 8, "act": 5, "unsupported": False}
        self.assertEqual(grade_form(grades, weights), 77)
        self.assertEqual(grade_form({**grades, "unsupported": True}, weights), 30)
        with self.assertRaises(ValueError):
            grade_form({**grades, "sig": 11}, weights)
        with self.assertRaises(ValueError):
            grade_form({**grades, "nov": True}, weights)

    def test_event_precision_penalizes_duplicate_cards_and_recall_counts_an_event_once(self):
        cases = [{"url": key, "event": event, "relevant": good, "inputHash": key, "tier": "T1"} for key, event, good in [
            ("a", "fees", True), ("b", "fees", True), ("c", "released", True), ("d", "ad", False)]]
        labels = {"checkedAt": CHECKED, "cases": cases}
        rows = [{"url": key, "materialHash": key, "tier": "T1", "status": "below_threshold" if key == "c" else "selected"} for key in "abcd"]
        report = {"checkedAt": CHECKED, "stage": "complete", "results": rows}
        metrics = evaluate(labels, report)
        self.assertEqual((metrics["precision"], metrics["recall"], metrics["extraCopies"]), (1 / 3, 0.5, 1))
        with self.assertRaises(ValueError):
            evaluate(labels, {**report, "results": rows[:-1]})
        for case in cases:
            case["questions"] = ["费用"] if case["event"] == "fees" else ["经营工具"]
        rows[2].update(status="duplicate", duplicateOf="a")
        grouped = evaluate(labels, report)
        self.assertEqual(grouped["byQuestion"]["费用"]["extraCopies"], 1)
        self.assertEqual(grouped["byQuestion"]["经营工具"]["recall"], 0)
        self.assertEqual(grouped["unrelatedMerges"], [{"url": "c", "duplicateOf": "a"}])

    def test_editorial_hold_blocks_a_previous_selection_even_when_the_source_is_active(self):
        item = article()
        data = snapshot(("Shopify", [item]))
        prior = {"results": [{**item, "status": "selected", "firstScore": 91, "secondScore": 89, "score": 90}]}
        item["editorialHold"] = True
        row = select(data, RULES, model_id="fixture", previous=prior, infer=lambda *args: self.fail("held item reached model"))["results"][0]
        self.assertEqual(row["status"], "needs_review")
        self.assertIsNone(row["score"])
        self.assertFalse(row["evidence"])

    def test_review_note_is_not_quoted_or_scored_as_an_original(self):
        data = snapshot(("京东", [article()]))
        data["channels"][0].update(refreshMode="reviewed", tier="T1")
        row = select(data, RULES, model_id="fixture", infer=lambda *args: self.fail("local note reached model"))["results"][0]
        self.assertEqual(row["status"], "insufficient")
        self.assertIsNone(row["score"])
        self.assertIn("核对简述", row["reason"])

    def test_two_reads_one_event_and_cutoff_by_source(self):
        for source, first, second, expected in [
                ("亿邦动力", 75, 76, "below_threshold"), ("亿邦动力", 75, 77, "selected"),
                ("Shopify", 59, 62, "selected")]:
            with self.subTest(source=source, first=first, second=second):
                material = article()
                values = iter([first, second])
                requests = []

                def infer(system, user):
                    requests.append(system)
                    if system == "pre":
                        return {"label": "PASS", "reason": "履约规则"}
                    if system == "score":
                        return {"attentionScore": next(values)}
                    return {"decision": "select", "occurrence": "confirmed", "quote": material["excerpt"], "reason": "新的正式调整", "match": 0}

                s = snapshot((source, [material]), (source, [material]))
                report = select(s, RULES, model_id="fixture", model_fingerprint="sha1", infer=infer)
                self.assertEqual(len(report["results"]), 1)
                row = report["results"][0]
                self.assertEqual((row["firstScore"], row["secondScore"], row["score"], row["status"]),
                                 (first, second, (first + second) // 2, expected))
                self.assertEqual(requests.count("score"), 2)
                self.assertEqual(requests.count("pre"), 1)
                def unexpected(*args):
                    self.fail("unchanged verified material should be reused")
                reused = select(s, RULES, model_id="fixture", model_fingerprint="sha1", infer=unexpected, previous=report)
                self.assertEqual(reused["results"][0]["status"], expected)

    def test_only_title_and_archive_never_reach_model(self):
        items = [article(excerpt="演练通知"), article(URL + "/old", date="2030-02-28T10:00:00+08:00")]
        def unexpected(*args):
            self.fail("title-only and archive records should stay local without inference")
        report = select(snapshot(("亿邦动力", items)), RULES, model_id="fixture", infer=unexpected)
        rows = {r["url"]: r for r in report["results"]}
        self.assertEqual(rows[URL]["status"], "insufficient")
        self.assertEqual(rows[URL + "/old"]["status"], "historical")
        self.assertTrue(all(r["score"] is None for r in rows.values()))

    def test_high_scores_cannot_publish_a_preview_or_uncertain_claim(self):
        material = article(title="下周活动预告", excerpt="预计下周开始报名。")
        for occurrence, status in [("future_only", "no_new_value"), ("uncertain", "insufficient"), (None, "failed")]:
            with self.subTest(occurrence=occurrence):
                def infer(system, content):
                    if system == "pre":
                        return {"label": "PASS"}
                    if system == "score":
                        return {"attentionScore": 96}
                    return {"decision": "select", "occurrence": occurrence, "quote": material["excerpt"], "reason": "复核", "match": 0}
                row = select(snapshot(("Shopify", [material])), RULES, model_id="fixture", infer=infer)["results"][0]
                self.assertEqual(row["status"], status)
                self.assertIsNot(row.get("confirmedOccurrence"), True)

    def test_official_events_preserve_stage_date_and_verbatim_evidence(self):
        for phase, event_day, effective_day, publication in [
                ("effective", "2030-03-03", "2030-03-03", None),
                ("announced", "2030-03-02", "2030-04-01", "2030-03-02T20:00:00+08:00")]:
            with self.subTest(phase=phase):
                item = article(excerpt="The seller program was formally announced.", date=publication)
                event = {"phase": phase, "eventDay": event_day, "effectiveDay": effective_day, "checkedAt": CHECKED,
                         "summary": "中文核对简述。", "relatedUrls": []}
                item["officialEvent"] = event
                data = snapshot(("官方", [item]))
                data["channels"][0].update(tier="T1", refreshMode="verified")
                called = []

                def infer(system, user):
                    called.append(system)
                    if system == "pre":
                        return {"label": "BLOCK"}
                    if system == "score":
                        self.assertIn(item["excerpt"], user)
                        return {"attentionScore": 60}
                    material = json.loads(user)["material"]
                    self.assertEqual(material["officialEvent"]["phase"], phase)
                    return {"decision": "select", "occurrence": "confirmed", "quote": material["excerpt"],
                            "match": 0, "reason": "已公布/生效。"}

                row = select(data, RULES, model_id="fixture", model_fingerprint="sha", infer=infer)["results"][0]
                self.assertEqual(called.count("score"), 2)
                self.assertEqual((row["prefilter"], row["verifiedRelevance"], row["score"], row["threshold"]),
                                 ("BLOCK", True, 60, 60))
                self.assertEqual(row["status"], "selected")
                self.assertEqual(row["evidence"], item["excerpt"])
                self.assertEqual(row["reviewReason"], "已公布/生效。")
                self.assertEqual(row["officialEvent"], event)
                again = select(data, RULES, model_id="fixture", model_fingerprint="sha", previous={"results": [row]},
                               infer=lambda *_: self.fail("identical verification scored again"))["results"][0]
                self.assertEqual(again["evidence"], item["excerpt"])

    def test_official_checks_cannot_turn_a_future_or_old_event_into_current_news(self):
        def unexpected(*_):
            self.fail("ineligible material reached the model")
        event = {"phase": "effective", "eventDay": "2030-03-03", "effectiveDay": "2030-03-03", "checkedAt": CHECKED,
                 "summary": "生效情况", "relatedUrls": []}
        for change, expected in [
            ({"eventDay": "2030-03-04", "effectiveDay": "2030-03-04"}, "insufficient"),
            ({"checkedAt": "2030-03-02T23:59:59+08:00"}, "insufficient"),
            ({"checkedAt": "2030-03-03T15:00:00+08:00"}, "insufficient"),
            ({"effectiveDay": "2030-03-21"}, "insufficient"),
            ({"effectiveExpected": True}, "insufficient"),
            ({"eventDay": "2030-02-26", "effectiveDay": "2030-02-26"}, "historical")]:
            item = {**article(date=None), "officialEvent": {**event, **change}}
            data = snapshot(("正式原文", [item]))
            data["channels"][0].update(tier="T1", refreshMode="verified")
            self.assertEqual(select(data, RULES, model_id="stub", infer=unexpected)["results"][0]["status"], expected)
        # Raw RSS and private notes cannot supply a privileged reviewed event.
        data["channels"][0].pop("refreshMode")
        row = select(data, RULES, model_id="stub", infer=unexpected)["results"][0]
        self.assertEqual(row["status"], "insufficient")
        self.assertNotIn("officialEvent", row)

    def test_verified_relationships_merge_reports_while_an_ineligible_original_never_displaces_media(self):
        related = article(URL+"/media", title="媒体单篇复核", excerpt="报道引述原文。")
        lower = article(URL+"/second", title="媒体简讯", excerpt="简讯摘录。")
        official = {**article(title="正式原文", excerpt="规则已公布。"), "officialEvent": {
            "phase": "announced", "checkedAt": CHECKED, "eventDay": "2030-03-03", "effectiveDay": "2030-04-01",
            "summary": "规则已公布。", "relatedUrls": [related["url"], lower["url"]]}}
        data = snapshot(("官方", [official]), ("媒体", [related, lower]))
        data["channels"][0].update(tier="T1", refreshMode="verified")
        data["channels"][1].update(tier="T2")

        for score, representative in [(60, URL), (59, related["url"])]:
            with self.subTest(official_score=score):
                def infer(system, content):
                    if system == "pre":
                        return {"label": "PASS"}
                    if system == "score":
                        return {"attentionScore": score if "正式原文" in content else 90 if "媒体单篇复核" in content else 67}
                    item = json.loads(content)["material"]
                    return {"decision": "select", "occurrence": "confirmed", "quote": item["excerpt"],
                            "reason": "有事实", "match": 0}
                report = select(data, RULES, model_id="test", infer=infer)
                rows = {r["url"]: r for r in report["results"]}
                self.assertEqual([r["url"] for r in rows.values() if r["status"] == "selected"], [representative])
                self.assertEqual(rows[lower["url"]]["relatedOfficialUrl"], URL)
                self.assertEqual(rows[lower["url"]]["duplicateOf"], representative)
                self.assertEqual(rows[lower["url"]]["score"], 67)
                if representative == URL:
                    self.assertEqual(rows[related["url"]]["duplicateOf"], URL)
                else:
                    self.assertEqual(rows[URL]["status"], "below_threshold")

    def test_unverifiable_quote_does_not_select(self):
        def infer(system, user):
            if system == "pre":
                return {"label": "UNKNOWN", "reason": "待判断"}
            if system == "score":
                return {"attentionScore": 88}
            return {"decision": "select", "occurrence": "confirmed", "reason": "复核", "quote": "原站没有说这句话", "match": 0}
        row = select(snapshot(("Shopify", [article()])), RULES, model_id="fixture", infer=infer)["results"][0]
        self.assertEqual(row["status"], "failed")
        self.assertFalse(row.get("evidence"))

    def test_official_quote_review_reuses_both_scores_and_publishes_only_the_chosen_source_line(self):
        item = article(date=None, excerpt="生效日期为3月3日。\n\n有效评价满三条才计算该项指标。")
        item["officialEvent"] = {"phase": "effective", "eventDay": "2030-03-03", "effectiveDay": "2030-03-03",
                                 "checkedAt": CHECKED, "summary": "平台更改评价样本要求。", "relatedUrls": []}
        data = snapshot(("官方", [item]))
        data["channels"][0].update(tier="T1", refreshMode="verified")
        scores = iter([45, 85])
        def initial(system, content):
            if system == "pre":
                return {"label": "PASS"}
            if system == "score":
                return {"attentionScore": next(scores)}
            raise RuntimeError("模拟中断，保留两次评分")
        prior = select(data, RULES, model_id="test", model_fingerprint="known", infer=initial)
        calls = []
        def review(system, content):
            material = json.loads(content)["material"]
            verdict = {"decision": "select", "occurrence": "confirmed", "reason": "有明确规则", "match": 0}
            calls.append(material)
            if "evidenceLines" not in material:
                return {**verdict, "quote": "生效日期为3月3日。"}
            self.assertEqual(material["evidenceLines"], [{"id": 1, "text": "有效评价满三条才计算该项指标。"}])
            return {**verdict, "evidenceLine": 1}
        row = select(data, RULES, model_id="test", model_fingerprint="known", infer=review, previous=prior)["results"][0]
        self.assertEqual(len(calls), 2)
        self.assertEqual((row["firstScore"], row["secondScore"], row["status"], row["confirmedOccurrence"], row["evidence"]),
                         (45, 85, "selected", True, "有效评价满三条才计算该项指标。"))

    def test_announced_change_needs_a_substantive_quote_and_can_still_be_declined_or_merged(self):
        table = "类目\t调整后\t调整前\n图书\t3000\t1000"
        date = "现就《服务预算》进行公示，该规则将于2030年3月10日生效，感谢您的关注与支持！"
        scope = "本细则适用于平台内所有商家。"
        item = article(title="平台公布图书类目预算，下周调至3000元", excerpt="\n".join([date, scope, table]))
        item["officialEvent"] = {"phase": "announced", "eventDay": "2030-03-03", "effectiveDay": "2030-03-10",
                                 "checkedAt": CHECKED, "summary": "已经公布，未来执行。"}
        peers = [{**article(URL + "/old"), "evidence": "平台已公布此次预算调整。"}]
        for decision, occurrence, index, expected in [
                ("select", "confirmed", 1, "selected"), ("select", "future_only", 1, "no_new_value"),
                ("no_new_value", "confirmed", 0, "no_new_value"), ("needs_review", "uncertain", 1, "needs_review"),
                ("duplicate", "confirmed", 1, "duplicate")]:
            with self.subTest(expected=expected, occurrence=occurrence):
                def review(system, content):
                    material = json.loads(content)["material"]
                    if "excerpt" in material:
                        return {"decision": "needs_review", "occurrence": "future_only", "quote": date,
                                "reason": "须判断公布的动作", "match": 0}
                    self.assertIn("只用于告知商家何时实施",system)
                    self.assertTrue(system.endswith(INDEXED_EVIDENCE))
                    self.assertEqual(material["evidenceLines"], [{"id": 1, "text": table}])
                    return {"decision": decision, "occurrence": occurrence, "evidenceLine": index,
                            "reason": "对照原文和已有报道", "match": 1 if decision == "duplicate" else 0}
                result = gate(item, peers, RULES, review)
                self.assertEqual(result["status"], expected)
                if expected == "selected":
                    self.assertEqual(result["evidence"], table)
                if expected == "duplicate":
                    self.assertEqual(result["duplicateOf"], peers[0]["url"])
        only_timing = {**item, "excerpt": date}
        always_select = lambda *_: {"decision": "select", "occurrence": "confirmed", "quote": date, "reason": "公告", "match": 0}
        self.assertEqual(gate(only_timing, [], RULES, always_select)["status"], "insufficient")

    def test_an_old_future_enforcement_hold_is_rechecked_without_replacing_the_two_scores(self):
        clause = "销售二手玩具时须如实勾选二手商品属性。"
        item = article(title="平台公示二手商品属性要求", date=None, excerpt=clause)
        item["officialEvent"] = {"phase":"announced", "eventDay":"2030-03-03", "effectiveDay":"2030-03-10",
                                 "checkedAt":CHECKED, "summary":"新规3月10日生效。", "relatedUrls":[]}
        data = snapshot(("官方", [item]))
        data["channels"][0].update(tier="T1", refreshMode="verified")
        hold = {"decision":"needs_review", "occurrence":"future_only", "reason":"还未生效", "match":0}
        def prior_review(system, _):
            if system == "pre": return {"label":"PASS"}
            if system == "score": return {"attentionScore":76}
            return {**hold, "quote":"", "evidenceLine":0}
        with patch("score.OFFICIAL_QUOTE_VERSION", "substantive-official-quote-v4"):
            old = select(data,RULES,model_id="test",model_fingerprint="known",infer=prior_review)
        self.assertEqual(old["results"][0]["status"],"needs_review")
        def recheck(system, content):
            self.assertNotIn(system, {"pre", "score"})
            material = json.loads(content)["material"]
            if "excerpt" in material:
                return {**hold, "quote":""}
            self.assertEqual(material["evidenceLines"], [{"id":1,"text":clause}])
            return {"decision":"select", "occurrence":"confirmed", "reason":"已公示经营要求", "match":0, "evidenceLine":1}
        row = select(data,RULES,model_id="test",model_fingerprint="known",infer=recheck,previous=old)["results"][0]
        self.assertEqual((row["status"],row["evidence"],row["firstScore"],row["secondScore"]),("selected",clause,76,76))

    def test_a_current_product_change_gets_a_source_recheck_without_new_scores(self):
        quote = "Shoppers can now change the quantity of an item in their cart."
        item = article(title="店铺能开放购物车单件修改", excerpt=quote + " Merchants may disable it.")
        data = snapshot(("官方产品更新",[item]))
        data["channels"][0]["tier"] = "T1"
        rejected = {"decision":"no_new_value", "occurrence":"future_only", "reason":"没有另列生效日", "match":0, "quote":""}
        def old_model(system, _):
            if system == "pre": return {"label":"PASS"}
            if system == "score": return {"attentionScore":75}
            return rejected
        previous = select(data,RULES,model_id="test",model_fingerprint="known",infer=old_model)
        self.assertEqual(previous["results"][0]["status"],"no_new_value")
        item["merchantToolQuote"] = quote
        for status in ["select", "needs_review", "no_new_value"]:
            with self.subTest(status=status):
                def retry(system, content):
                    self.assertNotIn(system, {"pre","score"})
                    material = json.loads(content)["material"]
                    if not system.endswith(INDEXED_EVIDENCE):
                        return rejected
                    self.assertEqual(material["merchantToolQuote"],quote)
                    self.assertEqual(material["evidenceLines"][0],{"id":1,"text":quote})
                    return {**rejected, "decision":status, "occurrence":"confirmed", "evidenceLine":1}
                row = select(data,RULES,model_id="test",model_fingerprint="known",infer=retry,previous=previous)["results"][0]
                self.assertEqual((row["firstScore"],row["secondScore"],row["threshold"]),(75,75,60))
                self.assertEqual(row["status"],"selected" if status=="select" else status)
        item["merchantToolQuote"] = "unsupported text"
        row = select(data,RULES,model_id="test",model_fingerprint="known",infer=old_model,previous=previous)["results"][0]
        self.assertEqual(row["status"],"no_new_value")

    def test_numbered_evidence_can_decline_or_merge_and_checks_indices_and_phase(self):
        row = article(excerpt="该规则已实施。")
        row["officialEvent"] = {"phase": "effective", "eventDay": "2030-03-03", "effectiveDay": "2030-03-03",
                                "checkedAt": CHECKED, "summary": "该规则已实施。"}
        peers = [{**article(URL + "/old"), "evidence": "原有报道。"}]
        base = {"decision": "select", "occurrence": "confirmed", "reason": "复核", "match": 0}
        for changed, expected in [
                ({"evidenceLine": 0}, "insufficient"),
                ({"evidenceLine": 1, "decision": "needs_review"}, "needs_review"),
                ({"evidenceLine": 1, "occurrence": "future_only"}, "no_new_value"),
                ({"evidenceLine": 1, "decision": "duplicate", "match": 1}, "duplicate"),
                ({"evidenceLine": 1, "decision": "duplicate", "match": 2}, None),
                ({"evidenceLine": 2}, None), ({"evidenceLine": -1}, None), ({"evidenceLine": True}, None)]:
            with self.subTest(changed=changed):
                verdicts = iter([{**base, "quote": "改写引文。"}, {**base, **changed}])
                if expected is None:
                    with self.assertRaises(ValueError):
                        gate(row, peers, RULES, lambda *_: next(verdicts))
                else:
                    result = gate(row, peers, RULES, lambda *_: next(verdicts))
                    self.assertEqual(result["status"], expected)
                    self.assertIsNot(result.get("confirmedOccurrence"), True)
                    if expected == "duplicate":
                        self.assertEqual(result["duplicateOf"], peers[0]["url"])
