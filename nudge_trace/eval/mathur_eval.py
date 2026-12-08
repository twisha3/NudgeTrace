"""Evaluation on the public Mathur et al. (2019) 'Dark Patterns at Scale' text dataset + author-written benign examples (v1.5).
Fetch:  curl -L -o eval/mathur_dark_patterns.csv https://raw.githubusercontent.com/aruneshmathur/dark-patterns/master/data/final-dark-patterns/dark-patterns.csv
Run:    python eval/mathur_eval.py eval/mathur_dark_patterns.csv
Protocol
  * Mapping (Mathur type -> Nudge Trace NLP class) is explicit below; types with no counterpart are not used.
  * Only classes with >= MIN_PER_CLASS examples are scored; at most MAX_PER_CLASS are sampled (seeded) so every scored class has 20-30 test items.
  * [A] zero-shot: the shipped model (trained only on the built-in TRAIN_DATA) is scored on the sample. No Mathur text is used for training.
  * [B] site-separated 5-fold: GroupKFold on the web-site domain; the model is retrained on built-in train data + Mathur rows from OTHER sites only.
  * Benign: eval/benign_examples.csv (author-written) is scored as class 'none' in both.
Text-only evaluation: it measures the NLP component, not DOM evidence or the fused engine.
"""
import csv, json, os, random, sys
from collections import Counter, defaultdict
from urllib.parse import urlparse
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import numpy as np
import nudge_trace_demo as d
from sklearn.model_selection import GroupKFold

MAP = {"Countdown Timer": "urgency", "Limited-time Message": "urgency", "Low-stock Message": "scarcity", "High-demand Message": "scarcity",
       "Activity Notification": "social_proof", "Testimonials of Uncertain Origin": "social_proof", "Confirmshaming": "confirmshaming",
       "Hard to Cancel": "obstruction", "Hidden Subscription": "sneaking", "Sneak into Basket": "sneaking",
       "Hidden Costs": "drip_pricing", "Forced Enrollment": "forced_action"}
MIN_PER_CLASS, MAX_PER_CLASS, SEED = 20, 30, 7


def prf(y, p, labels):
    out = {}
    for c in labels:
        tp = sum(a == c and b == c for a, b in zip(y, p)); fp = sum(a != c and b == c for a, b in zip(y, p)); fn = sum(a == c and b != c for a, b in zip(y, p))
        pr = tp / (tp + fp) if tp + fp else 0.0; rc = tp / (tp + fn) if tp + fn else 0.0
        out[c] = {"precision": round(pr, 3), "recall": round(rc, 3), "f1": round(2 * pr * rc / (pr + rc), 3) if pr + rc else 0.0, "support": sum(a == c for a in y)}
    return out


def macro(m): return round(float(np.mean([v["f1"] for v in m.values()])), 3)


def main(path):
    rows = list(csv.DictReader(open(path, encoding="utf-8", errors="replace")))
    all_items = [(r["Pattern String"].strip(), MAP[r["Pattern Type"]], urlparse(r["Website Page"]).netloc.lower().replace("www.", "")) for r in rows if r["Pattern Type"] in MAP and r["Pattern String"].strip()]
    seen, items = set(), []
    for t, l, s in all_items:                      # exact-duplicate strings are removed (e.g. repeated timers)
        if (t.lower(), l) not in seen: seen.add((t.lower(), l)); items.append((t, l, s))
    cnt = Counter(l for _, l, _ in items)
    scored = sorted(c for c, n in cnt.items() if n >= MIN_PER_CLASS)
    skipped = {c: n for c, n in cnt.items() if n < MIN_PER_CLASS}
    rnd = random.Random(SEED); sample = []
    for c in scored:
        pool = [x for x in items if x[1] == c]; rnd.shuffle(pool)
        # prefer site diversity: one item per site first, then fill
        by_site = defaultdict(list)
        for x in pool: by_site[x[2]].append(x)
        pick = [v[0] for v in by_site.values()][:MAX_PER_CLASS]
        if len(pick) < MAX_PER_CLASS: pick += [x for x in pool if x not in pick][:MAX_PER_CLASS - len(pick)]
        sample += pick[:MAX_PER_CLASS]
    benign = [r["text"] for r in csv.DictReader(open(os.path.join(ROOT, "eval", "benign_examples.csv"), encoding="utf-8"))]
    texts = [t for t, _, _ in sample] + benign; y = [l for _, l, _ in sample] + ["none"] * len(benign)
    labels = scored + ["none"]; res = {"dataset": "Mathur et al. 2019 (dark-patterns.csv)", "rows_total": len(rows), "rows_mapped_unique": len(items),
                                      "scored_classes": scored, "classes_below_minimum_not_scored": skipped, "sample_per_class": dict(Counter(l for _, l, _ in sample)),
                                      "benign_examples": len(benign), "seed": SEED}
    # [A] zero-shot
    model = d.train_model("lr"); pa = model.predict(texts)
    ma = prf(y, [p if p in labels else "other" for p in pa], labels); res["A_zero_shot_builtin_model"] = {"per_class": ma, "macro_f1": macro(ma), "accuracy": round(float(np.mean([a == b for a, b in zip(y, pa)])), 3)}
    # [B] site-separated GroupKFold
    groups = [s for _, _, s in sample] + ["benign_%d" % i for i in range(len(benign))]
    tr_t = [t for l, v in d.TRAIN_DATA.items() for t in v]; tr_l = [l for l, v in d.TRAIN_DATA.items() for _ in v]
    pb = [None] * len(texts)
    n_groups = len(set(groups)); k = min(5, n_groups)
    for tr, te in GroupKFold(n_splits=k).split(texts, y, groups):
        m = d.DarkTextModel("lr").fit(tr_t + [texts[i] for i in tr], tr_l + [y[i] for i in tr])
        for i, p in zip(te, m.predict([texts[i] for i in te])): pb[i] = p
    mb = prf(y, pb, labels); res["B_site_separated_groupkfold"] = {"folds": k, "sites": n_groups, "per_class": mb, "macro_f1": macro(mb), "accuracy": round(float(np.mean([a == b for a, b in zip(y, pb)])), 3)}
    out = os.path.join(ROOT, "eval", "results_mathur.json"); json.dump(res, open(out, "w"), indent=2); print(json.dumps(res, indent=2)); print("wrote", out)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "eval", "mathur_dark_patterns.csv"))
