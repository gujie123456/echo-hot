"""Build a standalone personal RSS comparison page from one local snapshot."""

from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from html import escape
from urllib.parse import urlsplit
import re

from reader_feedback import SCRIPT, SCRIPT_HASH
from reader_server import READER_ORIGIN
from rule_reference import render_verified_rules
from topics import QUESTIONS, matches_question, topic_section
from signals import business_signals

BEIJING = timezone(timedelta(hours=8))
PREVIEW_SIZE = 3
SAMPLE_SIZE = 50


def moment(value):
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(BEIJING)


def web_url(value):
    if not value or any(char.isspace() or ord(char) < 32 for char in value) or "\\" in value:
        return None
    try:
        url = urlsplit(value)
        if url.scheme in ("http", "https") and url.hostname and not url.username and not url.password:
            return value
    except ValueError:
        pass
    return None


def link(label, url):
    href = web_url(url)
    if not href:
        return escape(label)
    return f'<a href="{escape(href, quote=True)}" rel="noreferrer">{escape(label)}</a>'


def timestamp(value):
    return value.strftime("%Y-%m-%d %H:%M") if value else "日期未注明"


def item_stamp(item, date):
    if not date and moment(item.get("updatedAt")):
        return "更新于 " + timestamp(moment(item["updatedAt"]))
    if item.get("publicationMonth") and re.fullmatch(r"\d{4}-\d{2}", item["publicationMonth"]):
        return item["publicationMonth"] + "（来源仅列月份）"
    if item.get("publicationDay") and date:
        return date.strftime("%Y-%m-%d")
    return timestamp(date)


def article_row(item, published, memberships, name, checked):
    peers = [peer for peer in memberships.get(item["url"], ()) if peer != name]
    note = f' · 也见于{escape("、".join(peers))}' if peers else ""
    if published and published > checked:
        note += " · 日期晚于本次检查"
    excerpt = item.get("excerpt")
    more = (f'<details class="article-summary"><summary>读摘要</summary><p>{escape(excerpt)}</p></details>'
            if excerpt and excerpt != item["title"] else "")
    return (f'<li><span class="headline">{link(item["title"], item["url"])}</span>'
            f'<small>{item_stamp(item, published)}{note}</small>{more}</li>')


STYLES = """
:root{color-scheme:light;--ink:#21302b;--muted:#52645b;--green:#075d45;--line:#cbd4ca;--paper:#faf9f4}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.55 "PingFang SC","Microsoft YaHei",system-ui,sans-serif}
main{max-width:1080px;margin:auto;padding:22px clamp(16px,4vw,46px) 70px}
header{display:flex;align-items:baseline;justify-content:space-between;gap:8px 20px;flex-wrap:wrap;border-bottom:2px solid var(--ink);padding:0 0 12px}
header strong{font-family:"Songti SC","STSong",Georgia,serif;font-size:1.15rem}
header time,small,.note,.feed,.stats{color:var(--muted);font-size:.86rem}
h1,h2{font-family:"Songti SC","STSong","Noto Serif CJK SC",Georgia,serif;line-height:1.22}
h1{margin:26px 0 8px;font-size:clamp(2.1rem,5vw,3.35rem)}
h2{font-size:1.45rem;margin:0}
p{margin:8px 0}a{color:var(--green);text-decoration-thickness:1px;text-underline-offset:.18em;overflow-wrap:anywhere}
a:hover{color:#192d25}button:focus-visible,a:focus-visible,summary:focus-visible{outline:2px solid var(--green);outline-offset:3px}
table{margin:18px 0 8px;width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{text-align:left;border-bottom:1px solid var(--line);padding:9px 10px;vertical-align:top}
thead th{font-size:.82rem;font-weight:500;color:var(--muted);background:#eaf0e8;border-top:1px solid var(--line)}
td.numeric,th.numeric{text-align:right;white-space:nowrap}
td small,li small{display:block;line-height:1.5}tbody th{width:20%}.mobile-label{display:none}
.failure{color:#8e3f21}.intro,.note{overflow-wrap:anywhere}.intro{color:var(--muted)}
section{margin-top:28px;border-top:2px solid var(--ink);scroll-margin-top:12px}
.section-heading{display:flex;justify-content:space-between;align-items:baseline;gap:8px 14px;flex-wrap:wrap;margin:12px 0 6px}
ul{list-style:none;padding:0;margin:9px 0 0}li{border-bottom:1px solid var(--line);padding:9px 0;overflow-wrap:anywhere}
.platform-index>details{border-bottom:1px solid var(--line)}
.decision{padding:18px 0 16px;border-bottom:1px solid var(--line);overflow-wrap:anywhere}
.decision-heading{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
.decision h3{margin:0;font-size:1.18rem;line-height:1.45}.decision h3 a{text-decoration:none}.decision h3 a:hover{text-decoration:underline}
.decision-score{white-space:nowrap;color:var(--green);font-size:1.35rem;font-weight:700;font-variant-numeric:tabular-nums}
.excerpt{max-width:74ch;margin:8px 0}.empty-picks{padding:10px 0;font-weight:600}
summary{cursor:pointer;width:fit-content;color:var(--green);padding:12px 0}
.article-summary summary{padding:4px 0;font-size:.88rem}.article-summary p{max-width:74ch;margin:0 0 4px}
[hidden]{display:none!important}
.jump{display:flex;gap:8px 22px;flex-wrap:wrap;margin:12px 0 2px;font-size:.9rem}
.signal{padding:17px 0 20px;border-bottom:1px solid var(--line);overflow-wrap:anywhere}
.signal h3{font-size:clamp(1.1rem,2.4vw,1.4rem);line-height:1.5;margin:5px 0 8px;max-width:54em}
.signal-label{font-size:.82rem;color:var(--green);font-weight:600}
.compare-reports summary{padding:6px 0;font-size:.88rem}
.compare-reports ul{padding-left:14px;border-left:2px solid var(--line)}
.signal-fields,.citation{margin:4px 0;font-size:.88rem}
.signal-feedback{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;margin-top:10px}
button{font:inherit;font-size:.86rem;line-height:1.35;cursor:pointer;border:1px solid var(--line);border-radius:4px;background:transparent;color:var(--ink);padding:6px 12px}
button[aria-pressed=true]{background:var(--green);border-color:var(--green);color:white}
button[data-clear]{border:0;text-decoration:underline;color:var(--muted);padding-inline:4px}
#saved-feedback ul{margin-bottom:8px}#saved-feedback li small{margin:3px 0}
#feedback-status:empty{display:none}
@media(max-width:640px){
 main{padding-top:15px}header time{font-size:.8rem}h1{margin-top:20px}
 table,tbody{display:block}thead{position:absolute;height:1px;width:1px;overflow:hidden;clip-path:inset(50%)}
 tbody tr{display:flex;flex-wrap:wrap;align-items:baseline;padding:9px 0;border-top:1px solid var(--line);gap:4px 14px}
 th,td{padding:0;border:0}tbody th{width:auto;flex:1;order:0}td.numeric{order:1;font-size:.82rem;color:var(--muted)}
 td.summary-title{order:2;width:100%} .mobile-label{display:inline}tbody tr:last-child{border-bottom:1px solid var(--line)}
}
"""


def legacy_platform_index(channels):
    groups = (("京东",), ("淘宝", "天猫"), ("抖音",), ("拼多多",), ("小红书",))
    rows = []
    for words in groups:
        matches = {}
        for channel, sample in channels:
            if (channel.get("source") or channel["name"].split(" · ", 1)[0]) != "亿邦动力":
                continue
            for item, published in sample:
                url = web_url(item["url"])
                if not url or not any(word in item["title"] for word in words):
                    continue
                previous = matches.get(url)
                if previous is None or (published and (previous[1] is None or published > previous[1])):
                    matches[url] = (item, published)
        entries = sorted(matches.values(), key=lambda pair: pair[1] or datetime.min.replace(tzinfo=BEIJING), reverse=True)
        articles = "".join(f'<li>{link(item["title"], item["url"])}<small>{timestamp(date)}</small></li>'
                           for item, date in entries)
        content = f"<ul>{articles}</ul>" if entries else '<p class="note">本次样本中没有标题包含这些字样。</p>'
        rows.append(f'<details><summary>{" / ".join(words)} · {len(entries)} 条</summary>{content}</details>')
    return ('<section class="platform-index"><div class="section-heading"><h2>亿邦标题里的平台</h2></div>'
            '<p class="note">仅在本次亿邦订阅的标题中查找以下平台名，和官网标签口径不同。每组按原文链接合并，'
            '并按发布日期排列。这些条目已经计入上表，同一篇也可能出现在多个平台组。</p>'
            + "".join(rows) + "</section>")


def economic_reference():
    dataset = link("官方数据表 620-67031", "https://data.gov.hk/sc-data/dataset/hk-censtatd-tablechart-620-67031")
    release = link("香港政府统计处新闻公报", "https://www.info.gov.hk/gia/general/202611/03/P2026110300403.htm")
    return f"""<section><div class="section-heading"><h2>经营数据对照</h2></div>
<h3>香港零售业网上销货额 · 2026 年 9 月</h3>
<p>临时估计为 <strong>43.70 亿港元</strong>，占当地整体零售销货额的 <strong>13.1%</strong>，较去年同期增长 <strong>12.0%</strong>。</p>
<p class="note">资料来源：香港政府统计处，2026-11-03 发布。本条为该日发布的历史快照，单列于订阅样本之外。{dataset} · {release}</p></section>"""


def plain(value):
    return escape(str(value if value is not None else ""))


STATUS_TEXT = {
    "below_threshold": "低于门槛", "irrelevant": "主题关联较弱", "insufficient": "材料不足",
    "historical": "历史资料", "duplicate": "重复事件", "no_new_value": "缺少新增事实",
    "failed": "评分未完成", "unscored": "未评分", "needs_review": "待人工核对",
}


def signal_card(signal, has_topics=False):
    citations = []
    for item in signal["sources"]:
        date = moment(item.get("publishedAt"))
        score = item.get("articleScore")
        score_note = f' · 整篇评分 {plain(score)} 分' if isinstance(score, (int, float)) else ""
        citations.append(f'<p class="note citation" data-citation><span data-source>{plain(item["source"])}</span>'
                         f' · <time>{item_stamp(item, date)}</time> 发布{score_note} · {link(item["title"], item["url"])}</p>')
    fields = (("audience", "摘录提及对象"), ("effectiveDate", "生效时间"), ("deadline", "截止时间"))
    known = [f'{label} {plain(signal[key])}' for key, label in fields if signal.get(key)]
    unknown = ["适用对象" if key == "audience" else label for key, label in fields if not signal.get(key)]
    details = (f'<p class="signal-fields">{" · ".join(known)}</p>' if known else "")
    if unknown:
        details += f'<p class="note">待核对的事项包括{"、".join(unknown)}。</p>'
    if signal.get("evidenceOrigin") == "报道标题":
        details = '<p class="note">依据来自报道标题，招商细则待核对。</p>' + details
    related = signal.get("relatedSources") or []
    comparison = ""
    if related:
        reports = "".join(
            f'<li>{plain(row["evidence"])}<small>{plain(row["source"])} · {item_stamp(row, moment(row.get("publishedAt")))}'
            f' 发布 · {link(row["title"], row["url"])}</small></li>' for row in related
        )
        comparison = (f'<details class="compare-reports"><summary>对照同主题报道 · {len(related)} 条</summary>'
                      f'<p class="note">可对照各篇报道的时间、适用对象和措辞。</p><ul>{reports}</ul></details>')
    buttons = "".join(f'<button type="button" data-choice="{choice}" aria-pressed="false">{choice}</button>'
                      for choice in ("有用", "无关", "继续关注"))
    topic = next((key for key in QUESTIONS if has_topics and matches_question(signal["evidence"], key)), None)
    topic_attr = f' data-question="{topic}"' if topic else ""
    topic_link = (f' <a data-question-link href="#question-{topic}">查看{QUESTIONS[topic][0]}</a>' if topic else "")
    return (f'<article class="signal" data-signal-id="{plain(signal["id"])}"{topic_attr}>'
            f'<div class="signal-label">{plain(signal["category"])} · <span data-platform>{plain(signal["platform"])}</span></div>'
            f'<h3>{plain(signal["evidence"])}</h3>{details}{"".join(citations)}{comparison}'
            f'<div class="signal-feedback" data-feedback hidden role="group" aria-label="我的标记">{buttons}'
            f'<button type="button" data-clear hidden>撤销标记</button><small role="status"></small>{topic_link}</div></article>')


def business_section(data):
    signals = business_signals(data, data.get("selection") or {})
    recent = [signal_card(item, bool(data.get("topics"))) for item in signals if item["recent"]]
    history = [signal_card(item, bool(data.get("topics"))) for item in signals if not item["recent"]]
    cards = "".join(recent[:PREVIEW_SIZE]) or '<p>本次订阅中，近 48 小时没有提取到相关线索。</p>'
    if len(recent) > PREVIEW_SIZE:
        cards += (f'<details><summary>展开其余 {len(recent)-PREVIEW_SIZE} 条近期线索</summary>'
                  + "".join(recent[PREVIEW_SIZE:]) + '</details>')
    if history:
        cards += (f'<details><summary>历史线索 · {len(history)} 条</summary>'
                  + "".join(history) + '</details>')
    url = data.get("readerUrl") or ""
    fixed_link = ""
    if re.fullmatch(re.escape(READER_ORIGIN) + r"/private/[0-9a-f]{32}/personal-reader/index\.html", url):
        fixed_link = " " + link("前往本机固定入口", url)
    return (f'<section id="business-signals" data-reader-origin="{plain(READER_ORIGIN)}">'
            f'<div class="section-heading"><h2>近期经营线索</h2><span class="stats">快照前 48 小时 · {len(recent)} 条</span></div>'
            '<p class="note">线索来自来源摘要或注明的报道标题，具体条件可打开原文核对。</p>'
            f'<p class="note" id="feedback-entry" hidden>要保存个人标记，可双击「打开个人订阅.command」。{fixed_link}</p>'
            '<noscript><p class="note">开启浏览器脚本后可在固定入口保存标记。</p></noscript>'
            f'{cards}</section><p class="note" id="feedback-status" role="status"></p>'
            '<section id="saved-feedback" hidden><details><summary>我的标记 · <span data-count>0</span> 条</summary>'
            '<p class="note" data-empty>点击线索下方的标记按钮，稍后可在此回看。</p>'
            '<p class="note">标记保存在本机当前浏览器，清理该站点数据会同时删除标记。</p><ul></ul></details></section>')


def ranked_section(data, channels):
    selection = data.get("selection") or {}
    results = selection.get("results") or []
    by_url = {}
    for channel, entries in channels:
        for article, _ in entries:
            by_url.setdefault(article["url"], {**article, "source": channel.get("source") or channel["name"],
                                                "market": channel.get("market")})
    picked = [r for r in results if r.get("status") == "selected"]
    candidates = [r for r in results if r.get("status") != "selected" and isinstance(r.get("score"), (int, float))]
    for group in (picked, candidates):
        group.sort(key=lambda r: (r["score"] if isinstance(r.get("score"), (int, float)) else -1,
                                  r.get("publishedAt") or ""), reverse=True)

    def card(r):
        original = by_url.get(r["url"], {})
        title = r.get("title") or original.get("title") or "原文"
        source = r.get("source") or original.get("source") or ""
        if original.get("market") == "cross_border":
            source += " · 跨境"
        published = moment(r.get("publishedAt") or original.get("publishedAt"))
        text = r.get("excerpt") or original.get("excerpt")
        status = STATUS_TEXT.get(r.get("status"), "")
        score = r.get("score")
        s = f'<span class="decision-score">{plain(score)} <small>分</small></span>' if isinstance(score, (int, float)) else ""
        header = f'<div class="decision-heading"><h3>{link(title, r["url"])}</h3>{s}</div>'
        meta = f'<small>{plain(source)} · {item_stamp(original, published)}' + (f' · {plain(status)}' if status else '') + '</small>'
        body = f'<p class="excerpt">{plain(text)}</p>' if text else '<p class="note">订阅仅提供标题，可打开原文核对。</p>'
        metrics = []
        for key, label in (("firstScore", "第一轮"), ("secondScore", "第二轮"), ("threshold", "门槛")):
            if r.get(key) is not None:
                metrics.append(f'{label} {plain(r[key])}')
        if r.get("tier"):
            metrics.append(plain(r["tier"]))
        detail = '<p class="stats">' + " · ".join(metrics) + '</p>' if metrics else ""
        if r.get("reason"):
            detail += f'<p class="note"><b>判断依据</b> {plain(r["reason"])}</p>'
        if r.get("evidence") and r["evidence"] != text:
            detail += f'<p class="note"><b>依据摘录</b> {plain(r["evidence"])}</p>'
        return f'<article class="decision">{header}{meta}{body}{detail}</article>'

    count = sum(isinstance(r.get("firstScore"), (int, float)) and isinstance(r.get("secondScore"), (int, float)) for r in results)
    model = plain(selection.get("modelId"))
    version = str(selection.get("ruleVersion") or "")
    if len(version) == 64 and all(c in "0123456789abcdef" for c in version):
        version = version[:12]
    version = plain(version)
    when = moment(selection.get("scoredAt"))
    summary = ("<p class='intro'>本批 " + str(len(by_url)) + " 个原文链接，两轮评分完成 " + str(count) + " 条，入选 " + str(len(picked)) + " 条。"
               + ("模型 " + model + "。" if model else "") + ("评分于 " + timestamp(when) + "。" if when else "")
               + "</p>") if results else ""
    policy = ('<p class="note">按订阅提供的材料评分。两轮平均分达到来源门槛后，还要核对时效、事件重复和新增事实。'
              + ("评分规则版本 " + version + "。" if version else "") + "</p>")
    totals = Counter(row.get("status") for row in results)
    breakdown = " · ".join(f"{label} {totals[key]}" for key, label in STATUS_TEXT.items() if totals[key])
    if breakdown:
        policy += f'<details><summary>查看筛选分布</summary><p class="note">{breakdown}</p></details>'
    if picked:
        featured = "".join(card(r) for r in picked)
    elif results:
        pending = totals["failed"] + totals["unscored"]
        note = f"另有 {pending} 条尚未完成评分。" if pending else ""
        featured = f'<p class="empty-picks">本轮暂无入选内容。{note}</p>'
    else:
        messages = {"pending": "正在本机评分，完成后刷新可查看结果。",
                    "failed": "本轮本机评分未完成。", "unavailable": "本机模型暂不可用。"}
        status = selection.get("status")
        message = selection.get("reason") or messages.get(status, "这批订阅尚无评分结果。")
        featured = f'<p class="empty-picks">{plain(message)}</p>'
    html = summary + featured + policy
    if candidates:
        html += ('<section><div class="section-heading"><h2>已评分候选</h2></div>'
                 '<p class="note">以下条目按分数排序，保留未入选的原因，供你对照判断。</p>'
                 + "".join(card(r) for r in candidates[:3]))
        if len(candidates) > 3:
            html += f'<details><summary>展开其余 {len(candidates)-3} 条候选</summary>' + "".join(card(r) for r in candidates[3:]) + '</details>'
        html += '</section>'
    elif not picked:
        available = [a for a in by_url.values() if a.get("excerpt")]
        if not available:
            available = list(by_url.values())
        available.sort(key=lambda a: a.get("publishedAt") or "", reverse=True)
        if available:
            html += ('<section><div class="section-heading"><h2>近期订阅内容</h2></div>'
                     '<p class="note">供直接阅读，以下条目没有入选标记。</p>'
                     + "".join(card(a) for a in available[:3]) + '</section>')
    return html


def render(data):
    """Return a self-contained HTML document. No reads, writes or network requests."""
    checked = moment(data["checkedAt"])
    if checked is None:
        raise ValueError("检查时间必须包含时区")
    first_day = (checked - timedelta(days=6)).date()
    channels = []
    memberships = defaultdict(list)
    for channel in data["channels"]:
        dated = [(item, moment(item.get("publishedAt"))) for item in channel["items"]]
        dated.sort(key=lambda pair: pair[1] or moment(pair[0].get("updatedAt")) or datetime.min.replace(tzinfo=BEIJING), reverse=True)
        sample = dated[:SAMPLE_SIZE]
        channels.append((channel, sample))
        for url in {item["url"] for item, _ in sample if web_url(item["url"])}:
            if channel["name"] not in memberships[url]:
                memberships[url].append(channel["name"])

    rows, sections, retail_links = [], [], []
    for index, (channel, dated) in enumerate(channels):
        name = channel["name"]
        recent = sum(1 for _, date in dated if date and first_day <= date.date() and date <= checked)
        dates_known = any(date for _, date in dated)
        updates = [at for item, _ in dated if (at := moment(item.get("updatedAt")))]
        recent_label = str(recent) if dates_known or not dated else "—"
        if updates:
            recent_updates = sum(first_day <= at.date() and at <= checked for at in updates)
            recent_label = (f"发布 {recent} / " if dates_known else "") + f"更新 {recent_updates}"
        failed = channel["status"] != "ok"
        cached = moment(channel.get("lastSuccessAt"))
        count = len(dated)
        if failed:
            status = (f"本次读取失败，显示 {timestamp(cached)} 的快照。" if cached
                      else "本次读取失败，暂无成功快照。")
            if channel.get("error"):
                status += " " + str(channel["error"])
        elif channel.get("browserObservedAt"):
            status = f"自动读取失败，采用 {timestamp(moment(channel['browserObservedAt']))} 在浏览器核对的栏目列表。"
        elif channel.get("refreshMode") in ("reviewed", "verified"):
            status = f"本机核对于 {timestamp(cached)}，后续变化请查看官方原文。"
        elif not count:
            status = "本次订阅未返回条目。"
        else:
            status = ""
        anchor = f"channel-{index + 1}"
        channel_label = f'<a href="#{anchor}">{escape(name)}</a>'
        if channel.get("source") == "亿邦动力" and name.startswith("亿邦动力 · 未来零售 · "):
            platform = escape(name.removeprefix("亿邦动力 · 未来零售 · "))
            count_text = "暂无快照" if failed and not cached else f"{count} 条"
            retail_links.append(f'<a href="#{anchor}">{platform} · {count_text}</a>')
        latest = "暂无条目"
        if dated:
            item, date = dated[0]
            latest = link(item["title"], item["url"]) + f'<small>{item_stamp(item, date)}{" · 日期晚于本次检查" if date and date > checked else ""}</small>'
        if status:
            latest += f'<small>{escape(status)}</small>'
        available = not failed or cached is not None
        rows.append(f'<tr><th scope="row">{channel_label}</th><td class="summary-title">{latest}</td>'
                    f'<td class="numeric"><span class="mobile-label">近7日 </span>{recent_label if available else "—"}</td>'
                    f'<td class="numeric"><span class="mobile-label">条目 </span>{count if available else "—"}</td></tr>')

        entries = [article_row(item, date, memberships, name, checked) for item, date in dated]
        initial = "<ul>" + "".join(entries[:PREVIEW_SIZE]) + "</ul>" if entries else ""
        rest = (f'<details><summary>展开其余 {count - PREVIEW_SIZE} 条</summary><ul>'
                + "".join(entries[PREVIEW_SIZE:]) + "</ul></details>") if count > PREVIEW_SIZE else ""
        feed_links = [link("公开目录" if channel.get("kind") == "html" else "来源订阅", channel["feedUrl"])]
        if channel.get("sourcePage") and channel["sourcePage"] != channel["feedUrl"]:
            feed_links.append(link("来源说明", channel["sourcePage"]))
        sections.append(f'<section id="{anchor}"><div class="section-heading"><h2>{escape(name)}</h2>'
                        f'<span class="feed">{" · ".join(feed_links)}</span></div>'
                        + (f'<p class="{"failure" if failed else "note"}">{escape(status)}</p>' if status else "")
                        + initial + rest + "</section>")

    sources = {channel.get("source") or channel["name"].split(" · ", 1)[0] for channel, _ in channels}
    records = sum(len(sample) for _, sample in channels)
    cached = any(channel["status"] != "ok" and channel.get("lastSuccessAt") for channel, _ in channels)
    reviewed = sum(channel.get("refreshMode") in ("reviewed", "verified") for channel, _ in channels)
    channel_count = f"{len(channels) - reviewed} 个订阅栏目" + (f"、{reviewed} 个本机核对栏目" if reviewed else "")
    overview = (f"{len(sources)} 家来源 · {channel_count} · {records} 条栏目记录，"
                f"按原文链接合并后 {len(memberships)} 条" + ("（含上次快照）。" if cached else "。"))
    shared = sum(len(names) > 1 for names in memberships.values())
    table = ('<table aria-label="订阅板块对照"><thead><tr><th scope="col">板块</th>'
             '<th scope="col">最新订阅条目 · 原文</th><th scope="col" class="numeric">近7日</th>'
             '<th scope="col" class="numeric">订阅条数</th></tr></thead><tbody>' + "".join(rows) +
             "</tbody></table>") if channels else "<p>本次没有可展示的订阅板块。</p>"
    actions = []
    if data.get("csvAvailable"):
        actions.append('<a href="条目.csv" download>下载本次条目 CSV</a>')
    if data.get("otherCatalog"):
        actions.append('<a href="../real-sources/index.html">查看其他已收录来源</a>')
    navigation = '<nav aria-label="本机文件">' + " · ".join(actions) + '</nav>' if actions else ""
    retail_nav = ('<h3 id="retail-platforms">亿邦未来零售</h3><nav class="jump" aria-labelledby="retail-platforms">'
                  + "".join(retail_links) + "</nav>"
                  if retail_links else "")
    legacy_index = legacy_platform_index(channels) if "亿邦动力" in sources and not retail_links else ""
    verified = render_verified_rules(data.get("verifiedRules") or [], link)
    verified_nav = '<a href="#verified-rules">官方规则</a>' if verified else ""
    return f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-{SCRIPT_HASH}'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>平台经营变化 · ECHO HOT</title><style>{STYLES}</style></head>
<body><main><header><strong>ECHO HOT · 个人本机订阅阅读</strong><time datetime="{checked.isoformat()}">订阅截至 {timestamp(checked)}（北京时间）</time></header>
<h1>平台经营变化</h1><nav class="jump" aria-label="页内导航">{'<a href="#tracked-questions">经营问题</a>' if data.get('topics') else ''}<a href="#business-signals">经营线索</a>{verified_nav}<a href="#article-scores">文章精选与评分</a><a href="#channels">全部订阅</a><a id="saved-nav" href="#saved-feedback" hidden>我的标记</a></nav>
{topic_section(data, link)}{business_section(data)}{verified}
<section id="article-scores"><div class="section-heading"><h2>个人订阅精选</h2></div>{ranked_section(data, channels)}</section>
<section id="channels"><div class="section-heading"><h2>订阅板块对照</h2></div><p class="intro">{overview}</p>{retail_nav}{table}
<p class="note">近7日统计 {first_day:%Y-%m-%d} 至本次检查之间的发布条数；只给修改时间的目录标为“更新”，仅列月份时显示“—”。订阅可能只列出部分报道，旧条目或读取失败时，官网仍可能有更新。</p>
<p class="note">每个板块最多展示 {SAMPLE_SIZE} 条。当前样本有 {shared} 个原文链接同时出现在多个板块，各板块分别计数。</p>{navigation}</section>
{legacy_index}{"".join(sections)}{economic_reference()}</main><script>{SCRIPT}</script></body></html>"""
