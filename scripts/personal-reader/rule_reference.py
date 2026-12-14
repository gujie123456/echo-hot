"""Display dated notes checked against official rules in the private reader."""
from datetime import date
from html import escape


def render_verified_rules(records, link):
    cards = []
    for record in records:
        fields = ("title", "summary", "scope", "source", "ruleUrl", "noticeUrl",
                  "revisedOn", "effectiveOn", "checkedOn")
        if not isinstance(record, dict) or not all(isinstance(record.get(k), str) and record[k] for k in fields):
            continue
        try:
            for field in ("revisedOn", "effectiveOn", "checkedOn"):
                date.fromisoformat(record[field])
        except ValueError:
            continue
        title = link(record["title"], record["ruleUrl"])
        sources = " · ".join((link("正式规则", record["ruleUrl"]), link("修订公示", record["noticeUrl"])))
        cards.append(
            f'<article class="decision"><h3>{title}</h3>'
            f'<small>{escape(record["source"])} · {escape(record["scope"])}</small>'
            f'<p class="excerpt">{escape(record["summary"])}</p>'
            f'<p class="stats">修订 {escape(record["revisedOn"])} · 生效 {escape(record["effectiveOn"])}'
            f' · 核对 {escape(record["checkedOn"])}</p><p>{sources}</p></article>'
        )
    if not cards:
        return ""
    return ('<section id="verified-rules"><div class="section-heading"><h2>官方规则核对记录</h2></div>'
            + "".join(cards) + "</section>")
