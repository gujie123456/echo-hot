# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["numpy==2.5.4", "scikit-learn==1.9.1", "scipy==1.18.1", "openpyxl==3.1.5"]
# ///
"""ECHO HOT repeat-purchase ranking trial, no individual customer data in the output.

Download Online Retail II from https://archive.ics.uci.edu/dataset/502/online+retail+ii
uv run repeat-purchase.py 'online+retail+ii.zip'
Data: Daqing Chen, Online Retail II, UCI, DOI 10.24432/C5CG6D (CC BY 4.0).
"""
import argparse
import hashlib
import json
import re
from bisect import bisect_left
from collections import defaultdict
from datetime import date, timedelta
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

import numpy as np
from openpyxl import load_workbook
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from threadpoolctl import threadpool_limits

FIRST_TEST = date(2011, 8, 1).toordinal()
LOOKBACK = 180
HORIZON = 28


def purchase_days(archive):
    with ZipFile(archive) as source:
        content = source.read("online_retail_II.xlsx")
    digest = hashlib.sha256(content).hexdigest()
    if digest != "bcbe73b35f5b7babf197fb0cb983a11f5d9ff929078d4aa53d171b1f2df2e980":
        raise ValueError("Workbook differs from the UCI source used in this experiment")
    book = load_workbook(BytesIO(content), read_only=True, data_only=True)
    buyers = defaultdict(set)
    rows = sales = 0
    try:
        for sheet in book.worksheets:
            lines = sheet.values
            headers = tuple(next(lines))
            if headers != ("Invoice", "StockCode", "Description", "Quantity", "InvoiceDate", "Price", "Customer ID", "Country"):
                raise ValueError(f"Unexpected columns in {sheet.title}")
            for invoice, stock, _, units, when, price, buyer, _ in lines:
                rows += 1
                if (buyer is None or not re.fullmatch(r"\d{6}", str(invoice))
                        or not re.fullmatch(r"\d{5}[A-Za-z]*", str(stock))
                        or units is None or units <= 0 or price is None or price <= 0):
                    continue
                sales += 1
                buyers[int(buyer)].add(when.date().toordinal())
    finally:
        book.close()
    return {buyer: sorted(days) for buyer, days in buyers.items()}, {
        "workbookSha256": digest, "rows": rows, "qualifyingLines": sales, "uniqueCustomers": len(buyers),
        "customerPurchaseDays": sum(map(len, buyers.values())),
    }


def population(buyers, cutoff):
    features, labels, ids = [], [], []
    for buyer, days in buyers.items():
        start = bisect_left(days, cutoff - LOOKBACK)
        end = bisect_left(days, cutoff)
        if start == end:
            continue
        features.append([cutoff - days[end - 1], end - bisect_left(days, cutoff - 28),
                         end - bisect_left(days, cutoff - 90), end - start, cutoff - days[start]])
        labels.append(end < len(days) and days[end] < cutoff + HORIZON)
        ids.append(buyer)
    return np.array(features), np.array(labels), ids


def run(buyers, metadata):
    earliest = min(days[0] for days in buyers.values())
    first = FIRST_TEST
    while first - HORIZON >= earliest + LOOKBACK:
        first -= HORIZON
    training = [population(buyers, cutoff) for cutoff in range(first, FIRST_TEST, HORIZON)]
    model = make_pipeline(StandardScaler(), LogisticRegression(C=1, max_iter=1000))
    model.fit(np.log1p(np.concatenate([x for x, _, _ in training])), np.concatenate([y for _, y, _ in training]))
    periods = []
    unique = set()
    for cutoff in range(FIRST_TEST, FIRST_TEST + 4 * HORIZON, HORIZON):
        features, label, ids = population(buyers, cutoff)
        unique.update(ids)
        probability = model.predict_proba(np.log1p(features))[:, 1]
        tie = [hashlib.sha256(str(b).encode()).digest() for b in ids]
        keys = {"recency": lambda i: (features[i, 0], tie[i]),
                "frequencyRecency": lambda i: (-features[i, 2], features[i, 0], tie[i]),
                "model": lambda i: (-probability[i], tie[i])}
        capacity = len(ids) // 5
        hits = {method: int(label[sorted(range(len(ids)), key=key)[:capacity]].sum()) for method, key in keys.items()}
        periods.append({"start": date.fromordinal(cutoff).isoformat(), "eligible": len(ids),
                        "returners": int(label.sum()), "capacity": capacity, **hits})
    return {**metadata, "trainingCutoffs": len(training), "trainingFrom": date.fromordinal(first).isoformat(),
            "trainingLabelEndExclusive": date.fromordinal(FIRST_TEST).isoformat(), "testDistinctCustomers": len(unique),
            "periods": periods, "sum": {k: sum(p[k] for p in periods) for k in periods[0] if k != "start"}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    with threadpool_limits(limits=1):
        print(json.dumps(run(*purchase_days(parser.parse_args().archive)), indent=2))
