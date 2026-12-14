"""Keep reviewed answers to two merchant questions in the local reader."""
from datetime import date, datetime, timedelta, timezone
from html import escape
import json
from urllib.parse import urlsplit

from score import parsed_date

BEIJING = timezone(timedelta(hours=8))
JD_RULE = "https://learn-jdm.jd.com/knowledge/rule/detail?ruleId=1377227267986407424"
QUESTIONS = {
    "tmall-fees": ("天猫新商费用优惠", "优惠期限、返还形式和申请条件是什么？",
                   "对照当期活动条款，核实店铺资格、任务要求及返还的使用条件。"),
    "jd-upgrade": ("京东专卖店升级资格", "专卖店满足什么条件可以申请升级？",
                   "打开店铺的「旗舰店管理」，核对本店成交额目标和上月考核结果。"),
}


def day(value):
    try:
        return date.fromisoformat(value).isoformat()
    except (TypeError, ValueError):
        return None


def source_url(value):
    if not isinstance(value, str) or any(c.isspace() or ord(c) < 32 for c in value) or "\\" in value:
        return False
    try:
        url = urlsplit(value)
        return url.scheme in ("http", "https") and bool(url.hostname) and not url.username and not url.password
    except ValueError:
        return False


def jd_notes(records):
    for r in records:
        if not isinstance(r, dict) or r.get("ruleUrl") != JD_RULE:
            continue
        if not all(day(r.get(k)) for k in ("checkedOn", "effectiveOn", "revisedOn")):
            continue
        fields = r.get("fields") or {"申请条件": r.get("summary")}
        if not isinstance(fields, dict):
            continue
        yield {"topic": "jd-upgrade", "checkedOn": r["checkedOn"], "basis": "正式规则",
               "fields": {**fields, "生效日": r["effectiveOn"]},
               "sources": [{"name": "京东正式规则（修订日）", "publishedOn": r["revisedOn"], "url": r["ruleUrl"]}]}


def checked_note(note):
    if not isinstance(note, dict) or note.get("topic") not in QUESTIONS:
        return False
    fields, sources = note.get("fields"), note.get("sources")
    if not (day(note.get("checkedOn")) and note.get("basis") in ("正式规则", "媒体报道")
            and isinstance(fields, dict) and fields and all(isinstance(k, str) and k.strip()
            and isinstance(v, str) and v.strip() for k, v in fields.items())
            and isinstance(sources, list) and sources):
        return False
    for source in sources:
        if not (isinstance(source, dict) and isinstance(source.get("name"), str) and source["name"].strip()
                and day(source.get("publishedOn")) and source["publishedOn"] <= note["checkedOn"]
                and source_url(source.get("url"))):
            return False
        if note["basis"] == "正式规则":
            domain = urlsplit(source["url"]).hostname
            hosts = ("jd.com",) if note["topic"] == "jd-upgrade" else ("tmall.com", "taobao.com")
            if not any(domain == host or domain.endswith("." + host) for host in hosts):
                return False
    return True


def update_history(previous, notes, observed_on):
    """Only explicitly reviewed fields enter the journal. Repeated reports are provenance changes."""
    history = {key: list(previous.get(key, [])) for key in QUESTIONS}
    for topic in QUESTIONS:
        candidates = [n for n in notes if checked_note(n) and n["topic"] == topic and n["checkedOn"] <= observed_on]
        if not candidates:
            continue
        # The newest reviewed answer is a complete edition. Prefer a primary text once available.
        n = max(enumerate(candidates), key=lambda p: (p[1]["basis"] == "正式规则", p[1]["checkedOn"], p[0]))[1]
        versions = history[topic]
        old = versions[-1] if versions else None
        if old and (n["checkedOn"] < old["checkedOn"] or old["basis"] == "正式规则" and n["basis"] != "正式规则"):
            continue
        entry = {k: n[k] for k in ("checkedOn", "fields", "basis", "sources")}
        if old and (old["fields"], old["basis"]) == (entry["fields"], entry["basis"]):
            versions[-1] = {**old, "checkedOn": entry["checkedOn"], "sources": entry["sources"]}
            if entry["sources"] != old["sources"]:
                versions[-1]["observedSources"] = old.get("observedSources", old["sources"])
        else:
            versions.append({**entry, "observedOn": observed_on})
    return history


def read_topics(state, rules, atomic_write):
    """Caller holds the refresh lock; keep the existing journal if either file is unreadable."""
    path = state / "topic-history.json"
    notes_file = state / "topic-notes.json"
    today = datetime.now(BEIJING).date().isoformat()
    try:
        previous = json.loads(path.read_text()) if path.exists() else {}
        if not isinstance(previous, dict) or any(
                not isinstance(versions, list) or any(not isinstance(v, dict) or not day(v.get("observedOn"))
                or not checked_note({**v, "topic": topic})
                or ("observedSources" in v and not checked_note({**v, "topic": topic, "sources": v["observedSources"]}))
                for v in versions)
                for topic, versions in previous.items()):
            raise ValueError("invalid local history")
    except (OSError, ValueError):
        return {"date": today, "history": {}, "error": "已有跟踪记录读取失败。"}
    try:
        notes = json.loads(notes_file.read_text()) if notes_file.exists() else []
        if not isinstance(notes, list) or any(not checked_note(n) for n in notes):
            raise ValueError("invalid notes")
        history = update_history(previous, [*notes, *jd_notes(rules)], today)
        if history != previous:
            atomic_write(path, lambda out: json.dump(history, out, ensure_ascii=False, indent=2))
    except (ValueError, OSError):
        return {"date": today, "history": previous, "error": "本次核对记录未能更新，显示上次保存的记录。"}
    return {"date": today, "history": history}


def matches_question(text, topic):
    terms = ("天猫", "新商", "免佣") if topic == "tmall-fees" else ("京东", "专卖店", "旗舰店", "升级")
    return all(term in text for term in terms)


def mentions(data, topic, cited):
    end = parsed_date(data["checkedAt"])
    if not end:
        return []
    results = {}
    for channel in data.get("channels", []):
        if channel.get("status") != "ok":
            continue
        for item in channel.get("items", []):
            pub = parsed_date(item.get("publishedAt"))
            url = item["url"]
            text = item["title"] + " " + (item.get("excerpt") or "")
            if (url not in cited and source_url(url) and pub and end - timedelta(days=7) <= pub <= end
                    and matches_question(text, topic)):
                results[url] = (pub, item["title"], url, channel.get("source") or channel["name"])
    return sorted(results.values(), reverse=True)[:5]


def diff_rows(old, current):
    a, b = old["fields"], current["fields"]
    for field in dict.fromkeys([*b, *a]):
        if a.get(field) != b.get(field):
            yield f'{field}：{a.get(field, "上期未记录")} → {b.get(field, "本期核对记录未列")}'
    if old["basis"] != current["basis"]:
        yield f'依据：{old["basis"]} → {current["basis"]}'


def source_links(version, link, observed=False):
    sources = version.get("observedSources", version["sources"]) if observed else version["sources"]
    return " · ".join(link(f'{s["name"]} {s["publishedOn"]}', s["url"]) for s in sources)


def topic_section(data, link):
    report = data.get("topics")
    if not report:
        return ""
    today = report["date"]
    cards = []
    daily = []
    for topic, (name, question, next_step) in QUESTIONS.items():
        versions = report["history"].get(topic, [])
        latest = versions[-1] if versions else None
        review = "<p>尚待建立可查证的首次记录。</p>"
        if latest:
            fields = "".join(f'<li><b>{escape(k)}</b>　{escape(v)}</li>' for k, v in latest["fields"].items())
            review = (f'<p class="note">{escape(latest["basis"])} · 核对 {escape(latest["checkedOn"])}</p>'
                      f'<ul>{fields}</ul><p class="note">{source_links(latest, link)}</p>')
        changes = []
        for idx, version in enumerate(versions):
            if idx:
                details = list(diff_rows(versions[idx - 1], version))
                change = "；".join(details)
                changes.append(f'<li data-revision="{idx}"><b data-unread hidden>未读 · </b>{escape(version["observedOn"])} · {escape(change)}'
                               f'<small>{source_links(version, link, observed=True)}</small></li>')
                if version["observedOn"] == today:
                    daily.append(f'{name} · {change}')
            elif version["observedOn"] == today:
                daily.append(f'{name} · 建立首次核对记录')
        trail = ""
        if latest:
            trail = (f'<details data-topic-history><summary>核对历史 · {len(versions)} 次记录</summary><ul>'
                     + "".join(reversed(changes)) + f'<li>{escape(versions[0]["observedOn"])} · 首次记录'
                     + f'<small>{source_links(versions[0], link, observed=True)}</small></li></ul></details>')
        cited = {s["url"] for v in versions for s in v["sources"]}
        articles = mentions(data, topic, cited)
        more = ""
        if articles:
            links = "".join(f'<li>{link(title, url)}<small>{escape(source)} · {pub.astimezone(BEIJING):%Y-%m-%d}</small></li>'
                            for pub, title, url, source in articles)
            more = f'<details><summary>待核对的相关报道 · {len(articles)}</summary><ul>{links}</ul></details>'
        calculator = ""
        if topic == "tmall-fees":
            calculator = ('<details data-calc hidden><summary>返券情境试算</summary>'
                          '<p class="note">假设全额支付佣金，之后取得等面额流量券。</p>'
                          '<label>可计佣成交额（元） <input data-sales type="number" min="0" step="0.01"></label> '
                          '<label>假设佣金率（%） <input data-rate type="number" min="0" max="100" step="0.01"></label>'
                          '<p role="status" data-estimate></p></details>')
        cards.append(f'<details class="topic" id="question-{topic}" data-topic="{topic}" data-count="{len(changes)}">'
                     f'<summary><b>{escape(name)}</b> <small data-follow-label></small></summary>'
                     f'<p>{escape(question)}</p>{review}<p><b>下一步核对</b>　{escape(next_step)}</p>{calculator}{more}{trail}'
                     '<p data-topic-actions hidden><button type="button" data-follow>关注这个问题</button> '
                     '<button type="button" data-seen hidden>将更新标为已读</button> <small role="status"></small></p></details>')
    daily_text = ("<ul>" + "".join(f'<li>{escape(item)}</li>' for item in daily) + "</ul>" if daily
                  else "<p class=\"note\">本日尚未登记条款变化。</p>")
    problem = f'<p class="failure">{escape(report["error"])}</p>' if report.get("error") else ""
    return (f'<section id="tracked-questions"><div class="section-heading"><h2>经营问题跟踪</h2>'
            f'<small>{escape(today)} · 本机核对简报</small></div>{problem}{daily_text}' + "".join(cards) + "</section>")
