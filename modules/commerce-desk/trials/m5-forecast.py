# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["mlforecast==1.1.0", "scikit-learn==1.9.1", "pandas==2.3.3", "numpy==2.5.4"]
# ///
"""Reproduce the published stock-forecast trial: uv run modules/commerce-desk/trials/m5-forecast.py

Optionally supply a downloaded sales_train_validation.csv from the same M5 archive.
Only the first 20 complete product rows are used. The first 64 KiB of the ZIP is
sufficient for these rows; no retailer data or trained model is shipped with the site.
"""
import hashlib
import io
import json
import struct
import sys
import zlib
from pathlib import Path
from urllib.request import Request, urlopen

import pandas as pd
from mlforecast import MLForecast
from sklearn.linear_model import Ridge

ARCHIVE = "https://raw.githubusercontent.com/Nixtla/m5-forecasts/72b8e7fd3b565b3c538adcb1d1a05117d8562d7e/datasets/m5.zip"
SAMPLE_SHA256 = "644085b6a3d3cc84eb9d710e0a19a427498ec46bccaf905df4edf6a2a990bcdf"


def first_csv_rows():
    if len(sys.argv) == 2:
        with Path(sys.argv[1]).open("rb") as file:
            lines = [file.readline() for _ in range(21)]
    else:
        req = Request(ARCHIVE, headers={"Range": "bytes=0-65535"})
        with urlopen(req, timeout=40) as response:
            prefix = response.read(65536)
        signature, _, _, method, _, _, _, _, _, name_size, extra_size = struct.unpack("<4s5H3I2H", prefix[:30])
        name = prefix[30:30 + name_size]
        if signature != b"PK\x03\x04" or name != b"sales_train_validation.csv" or method != 8:
            raise ValueError("Unexpected M5 archive member or compression format")
        lines = zlib.decompressobj(-15).decompress(prefix[30 + name_size + extra_size:]).splitlines()[:21]
    sample = b"\n".join(line.rstrip(b"\r\n") for line in lines) + b"\n"
    if hashlib.sha256(sample).hexdigest() != SAMPLE_SHA256:
        raise ValueError("The input does not match the published 20-SKU sample")
    return pd.read_csv(io.BytesIO(sample))


def compare():
    raw = first_csv_rows()
    daily = raw.melt(id_vars="item_id", value_vars=[c for c in raw if c.startswith("d_")],
                     var_name="ds", value_name="y").rename(columns={"item_id": "unique_id"})
    daily["ds"] = daily["ds"].str[2:].astype(int)
    results = []
    for cutoff in [1885, 1892, 1899, 1906]:
        past = daily[daily.ds <= cutoff]
        future = daily[(daily.ds > cutoff) & (daily.ds <= cutoff + 7)]
        forecaster = MLForecast(models={"model": Ridge(alpha=1)}, freq=1, lags=[1, 7, 14, 21, 28], num_threads=1)
        predictions = forecaster.fit(past).predict(7)
        baseline = past.assign(ds=past.ds + 7).rename(columns={"y": "lastWeek"})
        week = future.merge(predictions, on=["unique_id", "ds"], validate="1:1").merge(
            baseline, on=["unique_id", "ds"], validate="1:1")
        if len(week) != 140:
            raise ValueError("Incomplete holdout week")
        week["model"] = week.model.clip(lower=0)
        results.append(week)
    test = pd.concat(results)
    actual_units = int(test.y.sum())
    metrics = {}
    for method in ["model", "lastWeek"]:
        error = test[method] - test.y
        metrics[method] = {"wapePercent": round(100 * error.abs().sum() / actual_units, 1),
                           "netUnits": round(float(error.sum()), 1)}
    return {"productDays": len(test), "actualUnits": actual_units, "metrics": metrics}


if __name__ == "__main__":
    print(json.dumps(compare(), ensure_ascii=False, indent=2))
