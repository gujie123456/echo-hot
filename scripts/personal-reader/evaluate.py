"""Compare offline model runs against a separately frozen, URL-keyed event judgment set."""
import argparse
import json
from collections import Counter
from pathlib import Path


def evaluate_prefilter(judgments, report):
    """Measure industry recall separately from whether an event deserves selection."""
    labels = {case["url"]: case for case in judgments["cases"]}
    if not labels or len(labels) != len(judgments["cases"]) or not report.get("runs"):
        raise ValueError("预筛评测需要不重复的冻结材料和完整轮次")
    decisions = {url: set() for url in labels}
    metrics = []
    for run in report["runs"]:
        rows = {row["url"]: row for row in run}
        if rows.keys() != labels.keys() or len(rows) != len(run):
            raise ValueError("预筛结果没有完整覆盖冻结材料")
        if any(row.get("inputHash") != labels[url]["inputHash"] or row.get("label") not in {"PASS", "BLOCK", "UNKNOWN"}
               for url, row in rows.items()):
            raise ValueError("预筛结果的材料指纹或标签无效")
        relevant = [url for url, case in labels.items() if case["expected"] == "PASS"]
        unrelated = [url for url, case in labels.items() if case["expected"] == "BLOCK"]
        missed = [url for url in relevant if rows[url]["label"] == "BLOCK"]
        retained = [url for url in unrelated if rows[url]["label"] != "BLOCK"]
        metrics.append({"cases": len(rows), "relevant": len(relevant), "relevantRetained": len(relevant) - len(missed),
                        "unrelated": len(unrelated), "unrelatedBlocked": len(unrelated) - len(retained),
                        "exactLabels": sum(row["label"] == labels[url]["expected"] for url, row in rows.items()),
                        "missedRelevant": missed, "unrelatedRetained": retained})
        for url, row in rows.items():
            decisions[url].add(row["label"])
    return {"runs": metrics, "unstableLabels": [url for url, values in decisions.items() if len(values) > 1]}


def evaluate(judgments, report):
    if report["checkedAt"] != judgments["checkedAt"] or report["stage"] != "complete":
        raise ValueError("请使用相同检查时刻且已完成的评分记录")
    labels = {case["url"]: case for case in judgments["cases"]}
    if len(labels) != len(judgments["cases"]):
        raise ValueError("标注网址重复")
    rows = {row["url"]: row for row in report["results"]}
    if labels.keys() - rows.keys():
        raise ValueError("评分材料缺少已标注的网址")
    if any(rows[url].get("materialHash") != case["inputHash"] or rows[url].get("tier") != case["tier"] for url, case in labels.items()):
        raise ValueError("评分报告的材料指纹或来源分级与冻结样本不一致")
    result = event_metrics(labels, rows)
    result["checkedAt"] = report["checkedAt"]
    questions = sorted({name for c in labels.values() for name in c.get("questions", [])})
    if questions:
        result["byQuestion"] = {
            name: event_metrics({u: c for u, c in labels.items() if name in c.get("questions", [])}, rows)
            for name in questions
        }
    # A duplicate link is verifiable only if both ends have frozen event identities.
    result["unrelatedMerges"] = [
        {"url": url, "duplicateOf": row["duplicateOf"]}
        for url, row in rows.items()
        if url in labels and row.get("status") == "duplicate" and row.get("duplicateOf") in labels
        and labels[url]["event"] != labels[row["duplicateOf"]]["event"]
    ]
    return result


def event_metrics(labels, rows):
    useful = {case["event"] for case in labels.values() if case["relevant"]}
    selected = [case for url, case in labels.items() if rows[url]["status"] == "selected"]
    returned = Counter(case["event"] for case in selected)
    captured = {case["event"] for case in selected if case["relevant"]}
    return {
        "articles": len(labels), "usefulEvents": len(useful), "returnedCards": len(selected),
        "usefulDistinctEventsReturned": len(captured),
        "precision": len(captured) / len(selected) if selected else None, "recall": len(captured) / len(useful) if useful else None,
        "extraCopies": sum(count - 1 for count in returned.values()),
        "missedEvents": sorted(useful - captured), "irrelevantReturned": sorted({case["event"] for case in selected if not case["relevant"]}),
        "failedArticles": [url for url in labels if rows[url]["status"] == "failed"],
    }


def extract(judgments, snapshot):
    from score import article_rows, material_hash, parsed_date
    if parsed_date(snapshot["checkedAt"]) < parsed_date(judgments["checkedAt"]):
        raise ValueError("给定订阅早于评测时刻")
    labels = {case["url"]: case for case in judgments["cases"]}
    channels = []
    for channel in snapshot["channels"]:
        items = [item for item in channel["items"] if item["url"] in labels]
        if items:
            channels.append({**channel, "items": items})
    result = {"checkedAt": judgments["checkedAt"], "channels": channels}
    rows = {r["url"]: r for r in article_rows(result)}
    if labels.keys() != rows.keys():
        raise ValueError("快照未包含全部评测材料")
    for url, row in rows.items():
        tier = row.pop("sourceTier")
        model_input = row.pop("modelInput")
        row.pop("merchantToolQuote", None)
        if tier != labels[url]["tier"] or labels[url]["inputHash"] != material_hash(row, model_input):
            raise ValueError("文章内容或当时的采集信息已改变：" + url)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reports", type=Path, nargs="*")
    parser.add_argument("--labels", type=Path, default=Path(__file__).with_name("selection-eval.json"))
    parser.add_argument("--snapshot", type=Path, help="从本地冻结的订阅提取盲评输入，仅在 stdout 输出")
    parser.add_argument("--prefilter", action="store_true", help="核对相关性预筛轮次，不将相关标签视为精选标签")
    args = parser.parse_args()
    judgments = json.loads(args.labels.read_text())
    if bool(args.reports) == bool(args.snapshot):
        parser.error("指定评分报告，或指定一份订阅快照用于提取输入")
    if args.prefilter and args.snapshot:
        parser.error("预筛评测需提供已经完成的轮次报告")
    if args.snapshot:
        print(json.dumps(extract(judgments, json.loads(args.snapshot.read_text())), ensure_ascii=False))
    for report in args.reports:
        assess = evaluate_prefilter if args.prefilter else evaluate
        print(report.name, json.dumps(assess(judgments, json.loads(report.read_text())), ensure_ascii=False))
