# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["numpy==2.5.4", "scikit-learn==1.9.1", "scipy==1.18.1"]
# ///
"""Compare title-only category suggestions on a fixed, real Wayfair catalogue.

git clone https://github.com/wayfair/WANDS.git
git -C WANDS checkout 3b74dcf4ba29ab8ff3e6a50b5b09fc627cb882b5
uv run product-category.py WANDS/dataset/product.csv > category-results.json

Source: Chen et al., WANDS, ECIR 2022. Repository distributed under MIT.
No account, network, GPU or model service is used. Categories are this catalogue's
labels, not a marketplace's required listing categories. Read the limitations.
"""
import argparse
import csv
import hashlib
import json
import re
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.svm import LinearSVC
from threadpoolctl import threadpool_limits

REVISION = "3b74dcf4ba29ab8ff3e6a50b5b09fc627cb882b5"
PRODUCT_BLOB = "a415f7295dc0d90b3163ef606da611a4e9ddeca8"
OUTSIDE = "[outside scope]"
MARGINS = [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3]
# A blocking key, not a claim that the first word is a brand or collection.
VARIANTS = set("black white blue red green gray grey brown beige ivory cream gold golden silver pink purple orange yellow walnut oak espresso natural bronze clear small medium large twin full queen king california inch inches foot feet ft cm mm qt set of pack piece pieces x by the a an".split())


def words(value):
    return re.findall(r"[a-z]+", value.casefold())


def title_key(value):
    return " ".join(value.casefold().split())


def blocking_tokens(title):
    return [word for word in words(title) if word not in VARIANTS]


def groups_for(titles):
    """Keep observed size/colour variants and shared leading-name blocks together."""
    parents = list(range(len(titles)))

    def root(index):
        while parents[index] != index:
            parents[index] = parents[parents[index]]
            index = parents[index]
        return index

    seen = {}
    for index, title in enumerate(titles):
        tokens = blocking_tokens(title)
        for key in (["first:" + tokens[0], "title:" + " ".join(tokens)] if tokens else ["empty"]):
            if key in seen:
                parents[root(index)] = root(seen[key])
            else:
                seen[key] = index
    keys = defaultdict(list)
    for index, title in enumerate(titles):
        keys[root(index)].append(title_key(title))
    names = {group: min(values) for group, values in keys.items()}
    return [names[root(index)] for index in range(len(titles))]


def split_for(group):
    bucket = int.from_bytes(hashlib.sha256(group.encode()).digest()[:8], "big") % 5
    return "test" if bucket == 0 else "validation" if bucket == 1 else "train"


def read_products(path):
    raw = path.read_bytes()
    blob = hashlib.sha1(f"blob {len(raw)}\0".encode() + raw).hexdigest()
    if blob != PRODUCT_BLOB:
        raise ValueError(f"product.csv does not match WANDS revision {REVISION}")
    with path.open(encoding="utf-8", newline="") as stream:
        source = list(csv.DictReader(stream, delimiter="\t"))
    titles = defaultdict(list)
    counts = Counter(original=len(source))
    for row in source:
        if not row["product_name"].strip() or not row["product_class"].strip():
            counts["missing_title_or_category"] += 1
            continue
        titles[title_key(row["product_name"])].append(row)
    rows = []
    for key in sorted(titles):
        values = titles[key]
        if len({row["product_class"] for row in values}) > 1:
            counts["conflicting_title_rows"] += len(values)
            continue
        counts["duplicate_title_rows"] += len(values) - 1
        rows.append(min(values, key=lambda row: int(row["product_id"])))
    category_counts = Counter(row["product_class"] for row in rows)
    categories = sorted(category_counts, key=lambda label: (-category_counts[label], label))[:20]
    groups = groups_for([row["product_name"] for row in rows])
    for row, group in zip(rows, groups):
        row["group"] = group
        row["split"] = split_for(group)
        row["target"] = row["product_class"] if row["product_class"] in categories else OUTSIDE
    counts.update(retained=len(rows), groups=len(set(groups)))
    return rows, categories, dict(counts), hashlib.sha256(raw).hexdigest()


def literal_suggestion(title, categories):
    def singular(value):
        return value[:-1] if len(value) > 3 and value.endswith("s") else value
    tokens = {singular(word) for word in words(title)}
    matched = [label for label in categories if {singular(word) for word in words(label)} <= tokens]
    return matched[0] if len(matched) == 1 else None


def choose_margin(truth, guesses, margins, groups):
    candidates = []
    for threshold in MARGINS:
        accepted = (guesses != OUTSIDE) & (margins >= threshold)
        count = int(accepted.sum())
        correct = int((accepted & (guesses == truth)).sum())
        group_count = len(set(groups[accepted]))
        eligible = count >= 100 and group_count >= 30 and correct / count >= 0.95
        candidates.append({"margin": threshold, "suggested": count, "correct": correct,
                           "groups": group_count, "eligible": eligible})
    eligible = [row for row in candidates if row["eligible"]]
    chosen = min(eligible, key=lambda row: (-row["suggested"], row["margin"]))["margin"] if eligible else None
    return chosen, candidates


def totals(truth, suggestions):
    accepted = np.array([value is not None for value in suggestions])
    correct = accepted & (suggestions == truth)
    count = int(accepted.sum())
    return {"products": len(truth), "suggested": count, "correct": int(correct.sum()),
            "wrong": int(count - correct.sum()), "manual": int(len(truth) - count),
            "coverage": round(count / len(truth), 6),
            "complete_match_failure_rate": round((count - int(correct.sum())) / count, 6) if count else None,
            "outside_single_category_scope_suggested": int((accepted & (truth == OUTSIDE)).sum())}


def category_errors(categories, suggestions):
    # Product_class also contains pipe-separated memberships. This post-hoc audit
    # distinguishes missing a parallel category from suggesting an unrelated one;
    # neither the fitted model nor its frozen complete-match target changes.
    partial, wrong, suggested = 0, 0, 0
    for category, guess in zip(categories, suggestions):
        if guess is None:
            continue
        suggested += 1
        labels = {label.strip() for label in category.split("|")}
        if guess not in labels:
            wrong += 1
        elif len(labels) > 1:
            partial += 1
    return {"wrong_category": wrong, "missing_parallel_category": partial,
            "wrong_category_rate": round(wrong / suggested, 6) if suggested else None,
            "missing_parallel_category_rate": round(partial / suggested, 6) if suggested else None}


def grouped_intervals(truth, suggestions, groups):
    blocks = defaultdict(list)
    for index, group in enumerate(groups):
        blocks[group].append(index)
    values = np.array([[len(indices), sum(suggestions[i] is not None for i in indices),
                        sum(suggestions[i] is not None and suggestions[i] != truth[i] for i in indices)]
                       for _, indices in sorted(blocks.items())])
    rng = np.random.default_rng(23)
    samples = []
    for _ in range(400):
        total, assigned, wrong = values[rng.integers(0, len(values), len(values))].sum(axis=0)
        if assigned:
            samples.append((assigned / total, wrong / assigned))
    if not samples:
        return None
    low, high = np.quantile(samples, [0.025, 0.975], axis=0)
    return {"coverage": np.round([low[0], high[0]], 6).tolist(),
            "complete_match_failure_rate": np.round([low[1], high[1]], 6).tolist(), "group_resamples": 400}


def compare(path):
    rows, categories, counts, fingerprint = read_products(path)
    parts = {name: [row for row in rows if row["split"] == name] for name in ("train", "validation", "test")}
    group_sets = {key: {row["group"] for row in values} for key, values in parts.items()}
    assert not (group_sets["train"] & group_sets["validation"] or group_sets["train"] & group_sets["test"] or group_sets["validation"] & group_sets["test"])
    vectorizer = TfidfVectorizer(analyzer="char", ngram_range=(2, 5), min_df=2, max_features=60_000, dtype=np.float32)
    train = parts["train"]
    features = vectorizer.fit_transform([row["product_name"] for row in train])
    model = LinearSVC(C=1, class_weight="balanced", dual="auto", random_state=23, max_iter=10_000)
    model.fit(features, [row["target"] for row in train])

    def predict(part):
        scores = model.decision_function(vectorizer.transform([row["product_name"] for row in part]))
        rank = np.argsort(scores, axis=1)
        best = rank[:, -1]
        margin = scores[np.arange(len(part)), best] - scores[np.arange(len(part)), rank[:, -2]]
        return model.classes_[best], margin

    validation = parts["validation"]
    guesses, margins = predict(validation)
    chosen, candidates = choose_margin(np.array([r["target"] for r in validation]), guesses, margins,
                                       np.array([r["group"] for r in validation]))
    # Do not inspect the final holdout until the validation-only decision is fixed.
    test = parts["test"]
    guesses, margins = predict(test)
    truth = np.array([row["target"] for row in test])
    groups = [row["group"] for row in test]
    methods = {
        "literal_category_words": np.array([literal_suggestion(row["product_name"], categories) for row in test], dtype=object),
        "model_without_margin": np.array([guess if guess != OUTSIDE else None for guess in guesses], dtype=object),
        "model_validated_margin": np.array([guess if chosen is not None and guess != OUTSIDE and margin >= chosen else None
                                            for guess, margin in zip(guesses, margins)], dtype=object),
    }
    originals = [row["product_class"] for row in test]
    results = {name: {**totals(truth, suggestions), **category_errors(originals, suggestions),
                      "group_bootstrap_95": grouped_intervals(truth, suggestions, groups)}
               for name, suggestions in methods.items()}
    predictions = [{"product_id": row["product_id"], "title": row["product_name"], "category": row["product_class"],
                    "target": row["target"], "group": row["group"],
                    "literal": methods["literal_category_words"][index],
                    "model": methods["model_validated_margin"][index]}
                   for index, row in enumerate(test)]
    accepted = methods["model_validated_margin"]
    confusions = Counter((row["product_class"], guess) for row, guess in zip(test, accepted)
                         if guess is not None and guess != row["product_class"])
    wrong_categories = Counter((row["product_class"], guess) for row, guess in zip(test, accepted)
                               if guess is not None and guess not in row["product_class"].split("|"))
    return {"revision": REVISION, "product_sha256": fingerprint, "counts": counts, "categories": categories,
            "splits": {name: {"products": len(part), "groups": len(group_sets[name]),
                              "category_counts": dict(sorted(Counter(row["target"] for row in part).items()))}
                       for name, part in parts.items()},
            "validation": {"chosen_margin": chosen, "candidates": candidates}, "test": results,
            "test_by_category": {label: totals(truth[truth == label], accepted[truth == label]) for label in sorted(set(truth))},
            "confusions": [{"actual": actual, "suggested": guess, "count": count}
                           for (actual, guess), count in confusions.most_common(10)],
            "wrong_category_directions": [{"actual": actual, "suggested": guess, "count": count}
                                          for (actual, guess), count in wrong_categories.most_common(10)],
            "predictions": predictions,
            "limitations": ["English home catalogue, not Chinese or mandatory marketplace categories.",
                            "Catalogue labels are not independently adjudicated ground truth.",
                            "No reliable brand/family IDs; conservative title blocks may miss unrecognised variants.",
                            "No shop edits, labour-time, conversion, profit or policy-compliance test."]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("product_csv", type=Path)
    args = parser.parse_args()
    with threadpool_limits(limits=1):
        print(json.dumps(compare(args.product_csv), ensure_ascii=False, indent=2))
