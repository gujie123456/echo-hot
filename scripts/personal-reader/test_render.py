"""Regression for untrusted feed excerpts rendered beside local feedback controls."""
from base64 import b64encode
from hashlib import sha256
from html.parser import HTMLParser
import unittest

from render import render


class Inspection(HTMLParser):
    def __init__(self):
        super().__init__()
        self.scripts = []
        self.in_script = False
        self.urls = []
        self.policy = ""

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "script":
            self.scripts.append("")
            self.in_script = True
        if tag == "a":
            self.urls.append(attrs["href"])
        if tag == "meta" and attrs.get("http-equiv") == "Content-Security-Policy":
            self.policy = attrs["content"]

    def handle_endtag(self, tag):
        if tag == "script":
            self.in_script = False

    def handle_data(self, data):
        if self.in_script:
            self.scripts[-1] += data


class PrivateReaderRendering(unittest.TestCase):
    def test_future_retail_uses_source_membership_even_without_a_platform_in_the_title(self):
        checked = "2026-11-07T15:00:00+08:00"
        url = "https://example.test/report"
        row = {"title": "广告业务规则调整", "publishedAt": checked, "url": url}
        def channel(name, items):
            return {"name": "亿邦动力 · " + name, "source": "亿邦动力", "status": "ok",
                    "feedUrl": "https://example.test/list", "items": items}

        legacy = channel("每日精选", [row])
        snapshot = {"checkedAt": checked, "channels": [legacy]}
        self.assertIn("亿邦标题里的平台", render(snapshot))
        snapshot["channels"] += [channel("未来零售 · 抖音", [row]), channel("未来零售 · 京东", [])]
        result = render(snapshot)
        self.assertNotIn("亿邦标题里的平台", result)
        self.assertIn('>抖音 · 1 条</a>', result)
        self.assertIn('>京东 · 0 条</a>', result)
        self.assertIn('也见于亿邦动力 · 每日精选', result)
        self.assertIn('2026-11-07 15:00', result.split('>亿邦动力 · 未来零售 · 抖音</h2>')[1])
        page = Inspection()
        page.feed(result)
        self.assertIn(url, page.urls)

    def test_feed_text_cannot_add_scripts_or_replace_the_local_reader_link(self):
        checked = "2026-11-06T11:00:00+08:00"
        code = "</h3><script>globalThis.untrusted=1</script>"
        result = render({"checkedAt": checked, "readerUrl": "https://invalid.example/private/" + "a" * 32 + "/personal-reader/index.html",
                         "channels": [{"name": "订阅", "source": "来源", "status": "ok", "feedUrl": "javascript:bad()",
                                       "items": [{"title": code, "excerpt": "巨量引擎取消代理商返点" + code,
                                                  "url": "https://example.test/notice", "publishedAt": checked}]}]})
        page = Inspection()
        page.feed(result)
        self.assertIn("&lt;/h3&gt;&lt;script&gt;", result)
        self.assertEqual(len(page.scripts), 1)
        digest = b64encode(sha256(page.scripts[0].encode()).digest()).decode()
        self.assertIn("script-src 'sha256-" + digest + "'", page.policy)
        self.assertIn("default-src 'none'", page.policy)
        self.assertFalse(any(url.startswith(("javascript:", "https://invalid.example")) for url in page.urls))
