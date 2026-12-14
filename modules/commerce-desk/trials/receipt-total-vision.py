# /// script
# requires-python = ">=3.9,<3.14"
# dependencies = ["pyarrow==19.0.1"]
# ///
"""ECHO HOT receipt total trial. Run on macOS with Apple command line tools.

Download a Parquet shard from the publisher's pinned CORD v2 revision:
https://huggingface.co/datasets/naver-clova-ix/cord-v2/tree/43ce0e7bdac8fcd040b5b2f308eab41095ddbc77/data
uv run receipt-total-vision.py test-00000-of-00001-9c204eb3f4e11791.parquet

CORD v2 by NAVER CLOVA, CC BY 4.0. Images, transcriptions and per-receipt values
stay in a temporary local directory. Only aggregate metrics print.
"""
import argparse
from collections import Counter
from decimal import Decimal
import hashlib
import json
from math import ceil
from pathlib import Path
import re
from statistics import median
import subprocess
import sys
import tempfile
import unicodedata

import pyarrow.parquet as pq

FILES = {
    "validation": ("validation-00000-of-00001-cc3c5779fe22e8ca.parquet",
                   "0d0f6dac11fdcc549de2746aa9f53136a3bc22a2a1aff2b0b847f7622ad60c15"),
    "test": ("test-00000-of-00001-9c204eb3f4e11791.parquet",
             "51c65f1788faff392abe2a0b55b023eb23e9be551c509138eaa3a832514224e7"),
}

VISION_SOURCE = r"""
import CoreGraphics
import Foundation
import ImageIO
import Vision

struct Line: Encodable {
    let text: String
    let x: Double
    let y: Double
    let w: Double
    let h: Double
}

struct Reading: Encodable {
    let id: String
    let mode: String
    let seconds: Double
    let lines: [Line]
    let revision: Int
    let error: String?
}

func recognize(_ file: URL, level: VNRequestTextRecognitionLevel) -> Reading {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = level
    request.recognitionLanguages = ["en-US"]
    request.usesLanguageCorrection = false
    let start = ProcessInfo.processInfo.systemUptime
    var lines: [Line] = []
    var failure: String?
    do {
        let handler = VNImageRequestHandler(url: file)
        try handler.perform([request])
        lines = (request.results ?? []).compactMap { observation in
            guard let first = observation.topCandidates(1).first else { return nil }
            let box = observation.boundingBox
            return Line(text: first.string, x: Double(box.minX), y: Double(box.midY),
                        w: Double(box.width), h: Double(box.height))
        }
    } catch {
        failure = String(describing: error)
    }
    return Reading(id: file.deletingPathExtension().lastPathComponent,
                   mode: level == .fast ? "fast" : "accurate",
                   seconds: ProcessInfo.processInfo.systemUptime - start, lines: lines,
                   revision: request.revision, error: failure)
}

let directory = URL(fileURLWithPath: CommandLine.arguments[1])
let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
    .filter { $0.pathExtension == "img" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
if let warmup = files.first {
    _ = recognize(warmup, level: .fast)
    _ = recognize(warmup, level: .accurate)
}
let encoder = JSONEncoder()
encoder.outputFormatting = [.sortedKeys]
for (index, file) in files.enumerated() {
    let levels: [VNRequestTextRecognitionLevel] = index.isMultiple(of: 2) ? [.fast, .accurate] : [.accurate, .fast]
    for level in levels {
        let reading = recognize(file, level: level)
        print(String(decoding: try encoder.encode(reading), as: UTF8.self))
        fflush(stdout)
    }
}
"""

OFFLINE = """(version 1)
(allow default)
(deny network*)
(allow network* (local unix-socket) (remote unix-socket))
"""


def prepare(shard, expected_hash, directory):
    sha = hashlib.sha256()
    with shard.open("rb") as data:
        for chunk in iter(lambda: data.read(1 << 20), b""):
            sha.update(chunk)
    if sha.hexdigest() != expected_hash:
        raise ValueError("Shard differs from the publisher's SHA-256 for the selected split")

    images = directory / "images"
    images.mkdir()
    truth = directory / "labels.jsonl"
    source = pq.ParquetFile(shard)
    if source.metadata.num_rows != 100:
        raise ValueError("Official validation/test shard should contain 100 receipts")
    with truth.open("w") as labels:
        index = 0
        for batch in source.iter_batches(batch_size=4, columns=["image", "ground_truth"]):
            for row in batch.to_pylist():
                receipt = f"{index:03}"
                (images / f"{receipt}.img").write_bytes(row["image"]["bytes"])
                label = json.loads(row["ground_truth"])["gt_parse"].get("total", {})
                labels.write(json.dumps({"id": receipt, "total": label.get("total_price")}) + "\n")
                index += 1
    return images, truth


NUMBER = re.compile(r"\d+(?:[.,]\d+)*", re.ASCII)
EXACT_LABELS = {
    "TOTAL", "GRAND TOTAL", "NET TOTAL", "TOTAL BAYAR", "TOTAL PEMBAYARAN",
    "TOTAL AMOUNT", "AMOUNT DUE", "TOTAL DUE", "FOR HERE TOTAL",
}

def clean(s):
    return unicodedata.normalize("NFKC", s).upper().strip()

def money(s):
    if not isinstance(s, str):
        return None
    s = re.sub(r"\b(?:IDR|RP)\.?\s*", "", clean(s)).strip()
    s = re.sub(r"[,.]-$", "", s)
    if not NUMBER.fullmatch(s):
        return None
    groups = re.split(r"[.,]", s)
    if len(groups) == 1:
        return Decimal(s)
    if all(len(g) == 3 for g in groups[1:]):
        return Decimal("".join(groups))
    if len(groups[-1]) == 2 and all(len(g) == 3 for g in groups[1:-1]):
        return Decimal("".join(groups[:-1]) + "." + groups[-1])
    return None

def label_of(text):
    match = NUMBER.search(text)
    label = text[:match.start()] if match else text
    label = re.sub(r"\b(?:IDR|RP)\.?\s*$", "", label.rstrip(" :.=\t"))
    return " ".join(label.strip(" :.=\t").split())

def amount_at(anchor, lines):
    text = clean(anchor["text"])
    trailing = NUMBER.search(text)
    if trailing:
        # The whole remainder is the amount, so a count or percent next to it is ambiguous.
        return money(text[trailing.start():])
    options = set()
    for other in lines:
        if other["x"] < anchor["x"] + anchor["w"] - 0.02:
            continue
        if abs(other["y"] - anchor["y"]) > 0.55 * max(other["h"], anchor["h"]):
            continue
        value = money(other["text"])
        if value is not None:
            options.add(value)
    return next(iter(options)) if len(options) == 1 else None

def last_total(lines):
    for anchor in sorted(lines, key=lambda line: (line["y"], line["x"])):
        if "TOTAL" in label_of(clean(anchor["text"])):
            amount = amount_at(anchor, lines)
            if amount is not None:
                return amount
    return None

def exact_total(lines):
    amounts = set()
    for anchor in lines:
        label = label_of(clean(anchor["text"]))
        if label in EXACT_LABELS:
            amount = amount_at(anchor, lines)
            if amount is None or amount <= 0:
                return None
            amounts.add(amount)
    return next(iter(amounts)) if len(amounts) == 1 else None

def nearest_rank(samples, fraction):
    ordered = sorted(samples)
    return ordered[ceil(fraction * len(ordered)) - 1]

def evaluate(truth_path, readings_path):
    truth = {}
    for line in truth_path.open():
        record = json.loads(line)
        assert record["id"] not in truth
        truth[record["id"]] = money(record["total"])
    readings = [json.loads(line) for line in readings_path.open()]
    assert len(truth) == 100
    metrics = {}
    for mode in ("fast", "accurate"):
        docs = [row for row in readings if row["mode"] == mode]
        assert sorted(doc["id"] for doc in docs) == list(truth)
        elapsed = [doc["seconds"] for doc in docs]
        report = {"ocr_errors": sum(bool(doc.get("error")) for doc in docs),
                  "ocr_revision": sorted({doc["revision"] for doc in docs}),
                  "ocr_ms_median": round(1_000 * median(elapsed), 1),
                  "ocr_ms_p95": round(1_000 * nearest_rank(elapsed, .95), 1)}
        for apply in (last_total, exact_total):
            count = Counter()
            for doc in docs:
                expected = truth[doc["id"]]
                found = apply(doc["lines"]) if not doc.get("error") else None
                if found is not None:
                    count["offered"] += 1
                disposition = ("missing_reference" if expected is None else
                               "refer" if found is None else "correct" if found == expected else "wrong")
                count[disposition] += 1
            report[apply.__name__] = {key: count[key] for key in ("offered", "correct", "wrong", "refer", "missing_reference")}
        metrics[mode] = report
    return metrics

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("shard", type=Path, help="official CORD v2 Parquet file")
    parser.add_argument("--split", choices=FILES, default="test")
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("Apple Vision requires macOS and the Apple command line tools")

    with tempfile.TemporaryDirectory(prefix="echo-receipt-vision-") as session:
        local = Path(session)
        images, truth = prepare(args.shard, FILES[args.split][1], local)
        swift = local / "vision.swift"
        reader = local / "read-vision"
        swift.write_text(VISION_SOURCE)
        subprocess.run(["swiftc", "-O", swift, "-o", reader], check=True)
        output = local / "ocr.jsonl"
        with output.open("w") as readings:
            subprocess.run(["/usr/bin/sandbox-exec", "-p", OFFLINE, reader, images],
                           stdout=readings, check=True, timeout=600)
        metrics = evaluate(truth, output)
        print(json.dumps({"split": args.split, "receipts": 100, "results": metrics}, indent=2))


if __name__ == "__main__":
    main()
