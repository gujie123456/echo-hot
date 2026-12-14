"""Write a private, offline-readable catalogue from the collector's snapshot."""
import argparse
from datetime import datetime, timedelta, timezone
from html import escape
import json
import re
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit

BEIJING = timezone(timedelta(hours=8))


def beijing(value):
    if not value:
        return "未提供"
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(BEIJING).strftime("%Y-%m-%d %H:%M")


def link(label, url):
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.password:
        return escape(label)
    return f'<a href="{escape(url, quote=True)}" rel="noreferrer">{escape(label)}</a>'


GUIDE_TITLES = {
    "Charging VAT on goods sold direct to customers in the UK": "直接向英国顾客销售商品时的增值税",
    "VAT and overseas goods sent to the UK and returned to the seller": "境外商品寄往英国后退货的增值税处理",
    "Charging VAT when using an online marketplace to sell goods to customers in the UK": "通过平台向英国顾客销售商品时的增值税",
    "Charging VAT when goods are sold if you're an online marketplace operator": "平台运营方在商品售出时如何处理增值税",
    "Check where an online marketplace seller is established": "核对平台卖家的设立地",
    "Check when online marketplaces must carry out VAT checks on overseas sellers": "平台何时须核查境外卖家的增值税情况",
}


def reader_title(item):
    title = item["title"]
    if item["sourceId"] == "uk-hmrc-marketplace":
        return GUIDE_TITLES.get(title, title)
    version = re.fullmatch(r"Version ([0-9]+(?:\.[0-9]+)+)", title)
    if item["sourceId"] == "woopayments-releases" and version:
        return "WooPayments " + version[1] + " 版"
    return title


def render_source(source, articles):
    name = escape(source["name"])
    state = source["permissionState"]
    allowed = state == "approved" and "collect" in source["capabilities"]
    if not allowed:
        return f"<section><h2>{name}</h2><p>当前已暂停收录。</p></section>"
    status = "最近一次检查成功" if source["lastSuccessAt"] else "等待首次成功检查"
    if source["lastError"]:
        status = "最近一次检查失败。下表为上次保存的资料。"
    checks = f'{status} · 上次成功 {beijing(source["lastSuccessAt"])} · 下次可检查 {beijing(source["nextFetchAt"])}'
    evidence = " · ".join(link(f"依据 {i}", url) for i, url in enumerate(source["evidenceUrls"], 1))
    rows = []
    for item in articles:
        dates = []
        for label, key in (("来源发布", "publishedAt"), ("来源修订", "sourceUpdatedAt")):
            if item[key]:
                dates.append(f"{label} {beijing(item[key])}")
        dates = dates or ["来源未注明日期"]
        title = reader_title(item)
        original = f'<small lang="en">{escape(item["title"])}</small>' if title != item["title"] else ""
        rows.append(f'<li>{link(title, item["url"])}{original}<small>{" · ".join(dates)}</small></li>')
    return f"""<section><h2>{name}</h2>
<p class="meta">{escape(checks)}</p><ul>{"".join(rows)}</ul>
<p class="detail">{escape(source["evidenceNote"])}<br>{escape(source["attribution"])}<br>{evidence}</p></section>"""


def daily_brief(data):
    day = beijing(data["generatedAt"])[:10]
    lines = []
    for source in data["sources"]:
        if source["permissionState"] != "approved" or "collect" not in source["capabilities"]:
            continue
        entries = [a for a in data["articles"] if a["sourceId"] == source["id"]]
        dated = [(max(a["publishedAt"] or "", a["sourceUpdatedAt"] or ""), a) for a in entries]
        dated = sorted((value for value in dated if value[0]), key=lambda value: value[0], reverse=True)
        if not dated:
            continue
        today = sum(beijing(stamp)[:10] == day for stamp, _ in dated)
        current_check = beijing(source["lastSuccessAt"])[:10] == day and not source["lastError"]
        coverage = f"当天发布或修订 {today} 条" if current_check else "当天数据待更新"
        stamp, latest = dated[0]
        verb = "修订" if latest["sourceUpdatedAt"] == stamp else "发布"
        example = link(reader_title(latest), latest["url"])
        lines.append(f'<li><strong>{escape(source["name"])}</strong> · {coverage}（按已收录范围统计）。'
                     f'最近一次{verb}记录为 {beijing(stamp)[:10]}，可查看 {example}。</li>')
    return (f'<section><h2>{day} 信源简报</h2><p>仅统计已收录且原站注明日期的记录；'
            f'初次导入历史资料不会算作当天新闻。</p><ul>{"".join(lines)}</ul></section>')


def render(data):
    if data["schemaVersion"] != 1:
        raise ValueError("无法读取这个版本的信源清单")
    groups = []
    for source in data["sources"]:
        entries = [item for item in data["articles"] if item["sourceId"] == source["id"]]
        groups.append(render_source(source, entries))
    return f"""<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><title>ECHO HOT · 运营信源试读台</title>
<style>
*{{box-sizing:border-box}}body{{max-width:880px;margin:auto;padding:36px 24px 80px;background:#f8f7f2;color:#202e2a;font:16px/1.7 system-ui,sans-serif}}
header{{display:flex;justify-content:space-between;align-items:baseline;border-bottom:2px solid #183d37;padding-bottom:14px}}
b{{letter-spacing:.08em}}.meta,small,.detail{{font-size:.88rem;color:#4a5955}}h1{{font-size:clamp(2rem,6vw,3.5rem);line-height:1.12;margin:36px 0 12px}}
h2{{margin:0 0 8px;font-size:1.35rem}}h3{{font-size:1.03rem;margin:18px 0 2px}}section{{padding:22px 0;border-top:1px solid #bfcbc4}}
p{{margin:7px 0 14px}}a{{color:#075f50;text-decoration-thickness:1px;text-underline-offset:3px;overflow-wrap:anywhere}}a:focus-visible{{outline:2px solid #075f50}}
ul{{list-style:none;padding:0}}li{{padding:8px 0;border-bottom:1px solid #dfe4dd}}small{{display:block}}.intro{{max-width:680px}}.detail{{margin-bottom:0}}
</style>
<header><b>ECHO HOT</b><span>运营内测 · 本机资料</span></header>
<main><h1>运营信源试读台</h1><p class="intro">供平台商家运营负责人查找原文。下方收录真实来源的标题、链接和日期。收录时间与规则生效时间分别判断。</p>
<p class="meta">清单生成于 {beijing(data["generatedAt"])}，所有时间均为北京时间。</p>
{daily_brief(data)}
<section><h2>编辑试读 · 2026 年 11 月 6 日</h2>
<p>两条独立核对的国内资料，展示如何从原文判断店铺是否要采取行动。</p>
<h3>用微信支付做免确认商家转账的店铺，检查通知能否完整保存</h3>
<p>微信支付 11 月更新记录将授权结果通知的类型字段从 32 个字符扩至 128 个。接了这项功能的团队，可以让支付同事检查接收和保存通知时有无长度限制。11 月 5 日是文档更新日，具体切换日期未列明。{link("微信支付更新记录", "https://pay.wechatpay.cn/doc/v3/merchant/4012078749")}</p>
<h3>遇到“平台要调佣”的截图，先找正式规则和适用类目</h3>
<p>2025 年发布的平台收费指南写明，拟修改收费规则等事项要公开征求意见，公示期至少 7 日。可用它核对平台公告处于哪一步，再用正式版本检查适用店铺和生效日。这是一条背景资料。{link("市场监管总局《网络交易平台收费行为合规指南》第十四至十六条", "https://www.samr.gov.cn/zw/zfxxgk/fdzdgknr/jjjzs/art/2025/art_e4eca064b20843c6a97ead0c94fda00e.html")}</p></section>
<section><h2>国内原站查阅</h2><p>以下是查阅入口，暂未加入本站自动同步。</p>
<h3>京东规则</h3><p>日常看规则中心的“规则更新公示”，再用周报补漏。核对生效日期时打开每项修订对应的正式规则。
{link("京东规则中心", "https://learn-jdm.jd.com/knowledge/rule")} · {link("10 月 26 日至 11 月 1 日周报", "https://learn-jdm.jd.com/knowledge/rule/detail?ruleId=1305430827262558208")} · {link("示例：旗舰店商家考核正式规范", "https://learn-jdm.jd.com/knowledge/rule/detail?ruleId=1377227267986407424")}</p>
<h3>亿邦动力</h3><p>用阅读器订阅“每日精选”，发现有关商家的消息后再查平台原文。
{link("亿邦官方订阅目录", "https://www.ebrun.com/rss/")} · {link("每日精选订阅地址", "https://www.ebrun.com/rss/column_calendar.xml")}</p></section>
<h2>自动收录的官方资料</h2><p>共 {len(data["sources"])} 个来源。中文标题供阅读，原题列在下方。英国指南按来源修订时间标注。支付插件按版本发布时间标注，仅适用于使用该产品的商家。</p>
{"".join(groups)}</main></html>"""


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("catalog", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    html = render(json.loads(args.catalog.read_text(encoding="utf-8")))
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=args.output.parent, delete=False) as tmp:
        tmp.write(html)
    Path(tmp.name).replace(args.output)
