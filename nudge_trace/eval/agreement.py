"""Inter-annotator agreement (v1.5). Cohen's kappa for 2 raters, Fleiss' kappa for >=3. Pure python, no dependencies.
Input CSV columns: item_id,annotator,label   (one row per annotator per item; every item should be rated by every annotator)
Usage: python eval/agreement.py annotations.csv
"""
import csv, sys
from collections import Counter, defaultdict


def cohen_kappa(a, b):
    assert len(a) == len(b) and a, "need two equal-length, non-empty label lists"
    n = len(a); po = sum(x == y for x, y in zip(a, b)) / n
    ca, cb = Counter(a), Counter(b)
    pe = sum(ca[k] * cb.get(k, 0) for k in ca) / (n * n)
    return 1.0 if pe == 1 else (po - pe) / (1 - pe)


def fleiss_kappa(ratings):
    """ratings: list of per-item label lists (same number of raters per item, >=2)."""
    n_items = len(ratings); m = len(ratings[0])
    assert m >= 2 and all(len(r) == m for r in ratings), "every item needs the same number (>=2) of ratings"
    cats = sorted({x for r in ratings for x in r})
    tot = Counter(); p_i = []
    for r in ratings:
        c = Counter(r); tot.update(c)
        p_i.append((sum(v * v for v in c.values()) - m) / (m * (m - 1)))
    pbar = sum(p_i) / n_items
    pe = sum((tot[k] / (n_items * m)) ** 2 for k in cats)
    return 1.0 if pe == 1 else (pbar - pe) / (1 - pe)


def load(path):
    by = defaultdict(dict)
    for r in csv.DictReader(open(path, encoding="utf-8")):
        by[r["item_id"]][r["annotator"]] = r["label"]
    annotators = sorted({a for v in by.values() for a in v})
    items = [i for i, v in by.items() if len(v) == len(annotators)]
    return annotators, items, by


def main(path):
    annotators, items, by = load(path)
    print("annotators: %s   fully-rated items: %d" % (annotators, len(items)))
    if len(annotators) == 2:
        k = cohen_kappa([by[i][annotators[0]] for i in items], [by[i][annotators[1]] for i in items]); print("Cohen's kappa = %.3f" % k)
    elif len(annotators) >= 3:
        print("Fleiss' kappa = %.3f" % fleiss_kappa([[by[i][a] for a in annotators] for i in items]))
        for x in range(len(annotators)):
            for y in range(x + 1, len(annotators)):
                print("  Cohen %s vs %s = %.3f" % (annotators[x], annotators[y], cohen_kappa([by[i][annotators[x]] for i in items], [by[i][annotators[y]] for i in items])))
    else:
        print("need at least 2 annotators")


if __name__ == "__main__":
    main(sys.argv[1])
