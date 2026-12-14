import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock

from render import link, signal_card
from topics import read_topics, update_history, topic_section


def note(n, fields, basis="媒体报道"):
    domain = "rules.tmall.com" if basis == "正式规则" else "example.com"
    return {"topic": "tmall-fees", "checkedOn": f"2030-01-{n:02}", "basis": basis, "fields": fields,
            "sources": [{"name": "来源", "publishedOn": f"2030-01-{n:02}", "url": f"https://{domain}/news-{n}"}]}


class Topics(unittest.TestCase):
    def test_repost_provenance_recheck_and_stale_inputs_cannot_create_a_change(self):
        first = note(1, {"期限": "90天"})
        current = update_history({}, [first], "2030-01-01")
        repost = note(2, first["fields"])
        current = update_history(current, [first, repost], "2030-01-02")
        self.assertEqual(len(current["tmall-fees"]), 1)
        self.assertEqual(current["tmall-fees"][0]["observedOn"], "2030-01-01")
        official = note(3, {"期限": "60天"}, "正式规则")
        current = update_history(current, [repost, official], "2030-01-03")
        self.assertEqual(len(current["tmall-fees"]), 2)
        html = topic_section({"checkedAt": "2030-01-03T15:10:00+08:00", "topics": {"history": current, "date": "2030-01-03"}}, link)
        self.assertIn("90天 → 60天", html)
        self.assertIn("媒体报道 → 正式规则", html)
        for new_notes in ([], [first], [note(4, {"期限": "传闻延期"})], [official], [note(5, {"期限": "又变了"}, "正式规则")]):
            self.assertEqual(update_history(current, new_notes, "2030-01-04"), current)

    def test_follow_links_reference_the_signal_fact_rather_than_an_unrelated_roundup_headline(self):
        item = {"id": "0" * 32, "category": "费用变化", "platform": "天猫",
                "evidence": "天猫推90天免佣两年扶持新商", "sources": []}
        self.assertIn('href="#question-tmall-fees"', signal_card(item, True))
        self.assertNotIn('data-question=', signal_card(item))
        notice = {**item, "platform": "京东", "evidence": "京东专卖店升级旗舰店的条件已调整"}
        self.assertIn('href="#question-jd-upgrade"', signal_card(notice, True))
        unrelated = {**notice, "evidence": "京东开放家电招商",
                     "sources": [{"source": "媒体", "title": item["evidence"], "url": "https://example.test"}]}
        self.assertNotIn('data-question=', signal_card(unrelated, True))

    def test_corrupt_persisted_journal_is_preserved(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            path = state / "topic-history.json"
            path.write_text("broken")
            write = Mock()
            self.assertIn("error", read_topics(state, [], write))
            write.assert_not_called()
            self.assertEqual(path.read_text(), "broken")

    def test_new_feed_mention_is_a_linked_lead_not_a_verified_answer(self):
        fields = {"期限": "90天"}
        rows = update_history({}, [note(1, fields)], "2030-01-02")
        article = {"title": "天猫新商免佣报道", "publishedAt": "2030-01-02T06:00:00+08:00",
                   "url": "https://other.example/news", "excerpt": "另一媒体称免佣延长"}
        snapshot = {"checkedAt": "2030-01-02T11:00:00+08:00", "channels": [{"name":"新媒体", "items":[article], "status":"ok"}],
                    "topics": {"history": rows, "date":"2030-01-02"}}
        html = topic_section(snapshot, link)
        self.assertIn("待核对的相关报道 · 1", html)
        self.assertIn(article["url"], html)
        self.assertEqual(rows["tmall-fees"][0]["fields"], fields)
        self.assertIn('data-count="0"', html)
        self.assertIn("建立首次核对记录", html)
        self.assertNotIn("→", html)
