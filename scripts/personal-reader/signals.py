"""Find specific merchant changes quoted by the local subscriptions."""
from datetime import timedelta, timezone
from hashlib import sha256
import re

from score import article_rows, parsed_date


# Use a named domestic platform and a concrete change in the same excerpt fragment.
PLATFORM = re.compile(r"京东|淘宝|天猫|拼多多|抖音|巨量引擎|快手|小红书|美团|微信小店|视频号小店|唯品会|得物|1688")
FEE = r"(?:服务费率?|技术服务费|手续费|费率|佣金|抽佣|返点|保证金|返佣)"
FEE_CHANGE = r"(?:上调|下调|调高|调低|调整|降低|减免|免收|取消|恢复收取|开始收取|退还)"
FEE_EVENT = re.compile(rf"(?:{FEE_CHANGE}[^，,]{{0,12}}{FEE}(?!率?收入)|{FEE}(?:标准)?(?:上调|下调|调整为|降至|提高至)|免佣)")
FEE_SUBJECT = re.compile(rf"{FEE}|免佣")
RULE = r"(?:新规|管理规则|交易规则|平台规则|管理规范|准入标准|发货规则|售后规则|退货规则|处罚标准|考核标准|入驻条件)"
RULE_EVENT = re.compile(rf"(?:(?:发布|公布|调整|新增|实施|修订|更新|生效)[^，,]{{0,14}}{RULE}|{RULE}[^，,]{{0,8}}(?:生效|施行|实施|增设|设立|设置|设|要求|调整|修订))")
ACTIVITY_EVENT = re.compile(r"(?:开放|启动|开启|开通|暂停|重启|延长|提前结束|开始)[^，,]{0,20}(?:报名|招商|商家招募)|(?:报名|招商)(?:通道|时间|窗口)?(?:开启|开放|将?截止|延长|调整|延期|启动|开始)")
CONTEXT_WARNING = re.compile(r"辟谣|否认|传言|网传|未经证实|不实消息|更正|撤回")
AUDIENCE = re.compile(r"(?:中小|部分|指定|符合条件的|自营|第三方|跨境|品牌|新入驻)?(?:代理商|广告主|卖家|商家)|新商")
DATE = r"(?:\d{4}年)?\d{1,2}月\d{1,2}日|\d{4}-\d{2}-\d{2}"
EFFECTIVE = re.compile(rf"(?P<date>{DATE})(?:起)?(?:正式)?(?:生效|施行|执行|实施)")
DEADLINE = re.compile(rf"(?:报名截止(?:日|日期|时间)?(?:为|至|到|是|[：:])?\s*(?P<after>{DATE})|(?P<before>{DATE})(?:报名截止|截止报名))")
BEIJING = timezone(timedelta(hours=8))


def add_fee_comparisons(cards):
    # Preserve each report's words. A shared fee and audience identify comparison material only.
    by_topic = {}
    for card in cards:
        if card["category"] != "费用变化":
            continue
        for fee in set(FEE_SUBJECT.findall(card["evidence"])):
            for audience in set(AUDIENCE.findall(card["evidence"])):
                by_topic.setdefault((card["platform"], fee, audience), []).append(card)
    for group in by_topic.values():
        for card in group:
            if not card["recent"]:
                continue
            own_urls = {source["url"] for source in card["sources"]}
            date = parsed_date(card["sources"][0]["publishedAt"])
            comparisons = card.setdefault("relatedSources", [])
            known = {(s["url"], s["evidence"]) for s in comparisons}
            for other in group:
                if other["evidence"] == card["evidence"]:
                    continue
                for source in other["sources"]:
                    pair = (source["url"], other["evidence"])
                    if (source["url"] in own_urls or pair in known
                            or abs(date - parsed_date(source["publishedAt"])) > timedelta(days=7)):
                        continue
                    comparisons.append({**source, "evidence": other["evidence"]})
                    known.add(pair)


def fragments(excerpt):
    # Split at editorial boundaries while keeping commas, conditions, units and quoted numbers.
    # A correction in a later sentence could invalidate an earlier one.
    if CONTEXT_WARNING.search(excerpt):
        return
    for part in re.split(r"[；;。\n]", excerpt):
        part = part.strip()
        if not part or re.search(r"[？?]|是否|会不会|(?:未|并不|暂不|不会)(?:取消|调整|下调|上涨|开放|实施|报名)|保持不变", part):
            continue
        platforms = list(dict.fromkeys(PLATFORM.findall(part)))
        if len(platforms) == 1:
            platform = platforms[0]
        elif set(platforms) == {"淘宝", "天猫"} and re.search(r"淘宝[、和与及／/ ]?天猫|天猫[、和与及／/ ]?淘宝", part):
            platform = "淘宝、天猫"
        else:
            continue
        if FEE_EVENT.search(part):
            category = "费用变化"
        elif RULE_EVENT.search(part):
            category = "平台规则"
        elif ACTIVITY_EVENT.search(part):
            category = "活动变化"
        else:
            continue
        yield platform, category, part


def evidence_fragments(row):
    excerpts = list(fragments(row["excerpt"]))
    for platform, category, text in excerpts:
        yield platform, category, text, "摘要"
    if excerpts or CONTEXT_WARNING.search(row["excerpt"]):
        return
    # A merchant recruitment headline is a lead when the subscription also supplies
    # context about the named platform. Consumer prices in that context are not merchant fees.
    if re.search(r"取消|辟谣|暂停招商|停止招商|暂未|尚未|未开启", row["excerpt"]):
        return
    for platform, category, text in fragments(row["title"]):
        if category == "活动变化" and platform in row["excerpt"] and text == row["title"]:
            yield platform, category, text, "报道标题"


def business_signals(snapshot, selection):
    """Quote matches by source date, newest first. Scores describe the containing article only."""
    checked = parsed_date(snapshot.get("checkedAt"))
    if not checked:
        return []
    selection = selection or {}
    scored = {r["url"]: r for r in selection.get("results", [])} if selection.get("checkedAt") == snapshot["checkedAt"] else {}
    articles = []
    domestic_channels = [c for c in snapshot["channels"] if c.get("market") != "cross_border"]
    for row in article_rows({"channels": domestic_channels}):
        date = parsed_date(row["publishedAt"])
        if row["feedActive"] and date and date <= checked and row["excerpt"]:
            articles.append((date, row))
    articles.sort(key=lambda entry: (entry[0], entry[1]["url"]), reverse=True)

    cards = {}
    for date, row in articles:
        record = scored.get(row["url"], {})
        article_score = None
        if (record.get("title") == row["title"] and record.get("excerpt") == row["excerpt"]
                and type(record.get("score")) is int):
            article_score = record["score"]
        source = {key: row[key] for key in ("url", "title", "source", "publishedAt")}
        if row.get("publicationDay"):
            source["publicationDay"] = row["publicationDay"]
        source["articleScore"] = article_score
        for platform, category, quote, origin in evidence_fragments(row):
            # Same-day, same wording only: a similar fee rule in another period may be a new change.
            same_day = date.astimezone(BEIJING).date().isoformat()
            identity = same_day + "\n" + " ".join(quote.split())
            key = sha256(identity.encode()).hexdigest()[:32]
            if key not in cards:
                effective = EFFECTIVE.search(quote)
                deadline = DEADLINE.search(quote)
                people = list(dict.fromkeys(AUDIENCE.findall(quote)))
                cards[key] = dict(id=key, platform=platform, category=category, evidence=quote, evidenceOrigin=origin,
                                  audience="、".join(people) or None,
                                  effectiveDate=effective["date"] if effective else None,
                                  deadline=(deadline["after"] or deadline["before"]) if deadline else None,
                                  recent=checked - date <= timedelta(hours=48), sources=[])
            if not any(s["url"] == row["url"] for s in cards[key]["sources"]):
                cards[key]["sources"].append(source)
    result = list(cards.values())
    add_fee_comparisons(result)
    return result
