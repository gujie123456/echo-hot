# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["scikit-learn==1.9.1", "numpy==2.5.4", "pandas==2.3.3", "scipy==1.18.1"]
# ///
"""Reproduce the ECHO HOT merchant search trial with the original Wayfair WANDS files.

git clone https://github.com/wayfair/WANDS.git && git -C WANDS checkout 3b74dcf4ba29ab8ff3e6a50b5b09fc627cb882b5
uv run product-search.py WANDS/dataset
Source: Chen et al., WANDS: Dataset for Product Search Relevance Assessment, ECIR 2022.
"""
import argparse
import hashlib
import json
import re
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.feature_extraction.text import TfidfVectorizer
from threadpoolctl import threadpool_limits

REVISION = "3b74dcf4ba29ab8ff3e6a50b5b09fc627cb882b5"
# `git ls-tree -r REVISION -- dataset`: a Git blob includes the size header.
INPUT_BLOBS = {
    "product": "a415f7295dc0d90b3163ef606da611a4e9ddeca8",
    "query": "acb3c1f4cf1b775f494225afec79ec2163fc3e03",
    "label": "2c09a0d7b1f77f6040deb5873b5a90b8ef1e3ae9",
}
GRADES = {"Exact": 2, "Partial": 1, "Irrelevant": 0}
WORDS = re.compile(r"\b\w+\b")


def normalized(query):
    return " ".join(query.casefold().split())


def held_out(query):
    return int.from_bytes(hashlib.sha256(normalized(query).encode()).digest(), "big") % 5 == 0


def read_inputs(directory):
    tables, fingerprints = {}, {}
    for name in ("product", "query", "label"):
        path = directory / (name + ".csv")
        blob = hashlib.sha1(f"blob {path.stat().st_size}\0".encode())
        digest = hashlib.sha256()
        with path.open("rb") as file:
            for block in iter(lambda: file.read(1024 * 1024), b""):
                blob.update(block)
                digest.update(block)
        if blob.hexdigest() != INPUT_BLOBS[name]:
            raise ValueError(f"{path.name} does not match Wayfair WANDS revision {REVISION}")
        fingerprints[name] = digest.hexdigest()
        tables[name] = pd.read_csv(path, sep="\t", keep_default_na=False)
    products = tables["product"].set_index("product_id", verify_integrity=True)
    queries = tables["query"].set_index("query_id", verify_integrity=True)
    judgments = tables["label"]
    if not set(judgments.query_id).issubset(queries.index) or not set(judgments.product_id).issubset(products.index):
        raise ValueError("A human judgment refers to an unknown query or product")
    if judgments.id.duplicated().any() or not set(judgments.label).issubset(GRADES):
        raise ValueError("Invalid human judgment ID or relevance label")
    # Multiple annotators sometimes judge the same product for the same query.
    # Use all observed judgments but let each product occupy one rank. Averaging the
    # linear grades gives disagreements partial credit; Exact@1 requires unanimity.
    pairs = judgments.assign(grade=judgments.label.map(GRADES)).groupby(["query_id", "product_id"], sort=True)
    labels = pairs.agg(grade=("grade", "mean"), votes=("grade", "size"), agreement=("grade", "nunique")).reset_index()
    return products, queries, labels, fingerprints


def make_features(products, queries, labels, pools):
    product_index = products.index.get_indexer(labels.product_id)
    if np.any(product_index < 0):
        raise ValueError("Unknown judged product")
    features = np.zeros((len(labels), 7), dtype=np.float32)
    for col, field in enumerate(["product_name", "product_class", "product_description"]):
        docs = products[field].tolist()
        vectorizer = TfidfVectorizer(token_pattern=WORDS.pattern, dtype=np.float32)
        vectors = vectorizer.fit_transform(docs)
        query_vectors = vectorizer.transform(queries["query"])
        if col < 2:
            phrases = [" " + " ".join(WORDS.findall(doc.casefold())) + " " for doc in docs]
            token_sets = [set(phrase.split()) for phrase in phrases]
        for query_id, rows in pools.items():
            docs_at = product_index[rows]
            location = queries.index.get_loc(query_id)
            features[rows, col] = (vectors[docs_at] @ query_vectors[location].T).toarray().ravel()
            if col < 2:
                words = WORDS.findall(queries.at[query_id, "query"].casefold())
                unique = set(words)
                full_phrase = " " + " ".join(words) + " "
                features[rows, 3 + col] = [len(unique & token_sets[i]) / max(1, len(unique)) for i in docs_at]
                features[rows, 5 + col] = [bool(words) and full_phrase in phrases[i] for i in docs_at]
    return features


def grade_order(predictions, ids, grades):
    k = min(len(ids), 10)
    discount = 1 / np.log2(np.arange(2, k + 2))
    rank = np.lexsort((ids, -predictions))[:k]
    ideal = grades[np.argsort(-grades)[:k]] @ discount
    return np.array([(grades[rank] @ discount) / ideal, float(grades[rank[0]] == 2)])


def compare(directory):
    products, queries, labels, fingerprints = read_inputs(directory)
    pools = labels.groupby("query_id", sort=True).indices
    features = make_features(products, queries, labels, pools)
    grades = labels.grade.to_numpy()
    holdout = labels.query_id.map(queries["query"].map(held_out)).to_numpy(dtype=bool)
    model = HistGradientBoostingRegressor(loss="squared_error", max_iter=100, max_leaf_nodes=15,
                                          learning_rate=0.08, early_stopping=False, random_state=23)
    model.fit(features[~holdout], grades[~holdout])
    predictions = np.zeros(len(labels))
    predictions[holdout] = model.predict(features[holdout])
    methods = {"title": features[:, 0], "multiField": features[:, :3].mean(axis=1), "trained": predictions}
    metrics = {key: [] for key in methods}
    scores, skipped = [], 0
    for query_id, rows in pools.items():
        if not holdout[rows[0]]:
            continue
        if not grades[rows].any():
            skipped += 1
            continue
        ids = labels.product_id.to_numpy()[rows]
        for name, scores_for_method in methods.items():
            metrics[name].append(grade_order(scores_for_method[rows], ids, grades[rows]))
        scores.append({"queryId": int(query_id), "query": queries.at[query_id, "query"],
                       "candidates": len(rows), **{name: round(metric[-1][0], 6) for name, metric in metrics.items()}})
    if not scores:
        raise ValueError("The query holdout has no positive human judgments to evaluate")
    means = {name: dict(zip(["ndcgAt10", "exactAt1"], np.mean(values, axis=0))) for name, values in metrics.items()}
    difference = np.asarray(metrics["trained"])[:, 0] - np.asarray(metrics["multiField"])[:, 0]
    bootstrap = np.random.default_rng(23).choice(difference, size=(5000, len(difference)), replace=True).mean(axis=1)
    return {"revision": REVISION, "inputSha256": fingerprints, "products": len(products), "queries": len(queries),
            "judgments": int(labels.votes.sum()), "distinctPairs": len(labels),
            "repeatedPairs": int((labels.votes > 1).sum()), "disagreeingPairs": int((labels.agreement > 1).sum()),
            "trainQueries": int(labels.query_id[~holdout].nunique()),
            "testQueries": len(scores), "testJudgments": int(labels.votes[holdout].sum()),
            "testPairs": int(holdout.sum()), "noPositiveQueries": skipped, "metrics": means,
            "ndcgDifference": float(difference.mean()), "paired95Interval": np.quantile(bootstrap, [0.025, 0.975]).tolist(),
            "improved": int((difference > 1e-12).sum()), "tied": int((np.abs(difference) <= 1e-12).sum()),
            "worse": int((difference < -1e-12).sum()), "perQuery": scores}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("--details", type=Path, help="Write complete per-query results as JSON")
    args = parser.parse_args()
    with threadpool_limits(limits=2):
        result = compare(args.dataset)
    if args.details:
        args.details.write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps({key: value for key, value in result.items() if key != "perQuery"}, indent=2))
