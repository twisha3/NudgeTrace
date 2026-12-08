"""Confidence calibration check (v1.5): Expected Calibration Error of the NLP branch on the Mathur sample, site-separated folds.
Compares raw logistic-regression probabilities with Platt (sigmoid) and isotonic calibration fitted ONLY on training-fold sites.
Run: python eval/calibration_eval.py   (needs eval/mathur_dark_patterns.csv)."""
import csv, json, os, sys, random
from collections import Counter, defaultdict
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); sys.path.insert(0, ROOT)
import numpy as np
import nudge_trace_demo as d
from mathur_eval import MAP, MIN_PER_CLASS, MAX_PER_CLASS, SEED
from urllib.parse import urlparse
from sklearn.calibration import CalibratedClassifierCV
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupKFold


def ece(conf, correct, bins=10):
    conf, correct = np.array(conf), np.array(correct, float); e = 0.0
    for lo in np.linspace(0, 1, bins, endpoint=False):
        m = (conf > lo) & (conf <= lo + 1.0 / bins)
        if m.any(): e += m.mean() * abs(correct[m].mean() - conf[m].mean())
    return float(e)


rows = list(csv.DictReader(open(os.path.join(ROOT, "eval", "mathur_dark_patterns.csv"), encoding="utf-8", errors="replace")))
seen, items = set(), []
for r in rows:
    t, ty = r["Pattern String"].strip(), r["Pattern Type"]
    if ty in MAP and t and (t.lower(), MAP[ty]) not in seen:
        seen.add((t.lower(), MAP[ty])); items.append((t, MAP[ty], urlparse(r["Website Page"]).netloc.lower().replace("www.", "")))
cnt = Counter(l for _, l, _ in items); scored = sorted(c for c, n in cnt.items() if n >= MIN_PER_CLASS)
rnd = random.Random(SEED); sample = []
for c in scored:
    pool = [x for x in items if x[1] == c]; rnd.shuffle(pool); by = defaultdict(list)
    for x in pool: by[x[2]].append(x)
    pick = [v[0] for v in by.values()][:MAX_PER_CLASS]
    if len(pick) < MAX_PER_CLASS: pick += [x for x in pool if x not in pick][:MAX_PER_CLASS - len(pick)]
    sample += pick[:MAX_PER_CLASS]
import csv as _c
benign = [r["text"] for r in _c.DictReader(open(os.path.join(ROOT, "eval", "benign_examples.csv"), encoding="utf-8"))]
texts = [t for t, _, _ in sample] + benign; y = np.array([l for _, l, _ in sample] + ["none"] * len(benign))
groups = [s for _, _, s in sample] + ["b%d" % i for i in range(len(benign))]
tr_t = [t for l, v in d.TRAIN_DATA.items() for t in v]; tr_l = [l for l, v in d.TRAIN_DATA.items() for _ in v]
out = {"raw": ([], []), "sigmoid": ([], []), "isotonic": ([], [])}
for tr, te in GroupKFold(n_splits=5).split(texts, y, groups):
    m = d.DarkTextModel("lr").fit(tr_t + [texts[i] for i in tr], tr_l + [y[i] for i in tr])
    Xtr = m.vec.transform(tr_t + [texts[i] for i in tr]); ytr = tr_l + [y[i] for i in tr]; Xte = m.vec.transform([texts[i] for i in te])
    P = m.clf.predict_proba(Xte); cls = m.clf.classes_
    out["raw"][0].extend(P.max(1)); out["raw"][1].extend(cls[P.argmax(1)] == y[te])
    for meth in ("sigmoid", "isotonic"):
        cal = CalibratedClassifierCV(LogisticRegression(C=20.0, max_iter=2000, class_weight="balanced"), method=meth, cv=3).fit(Xtr, ytr)
        Pc = cal.predict_proba(Xte); out[meth][0].extend(Pc.max(1)); out[meth][1].extend(cal.classes_[Pc.argmax(1)] == y[te])
res = {k: {"ece": round(ece(*v), 3), "mean_confidence": round(float(np.mean(v[0])), 3), "accuracy": round(float(np.mean(v[1])), 3)} for k, v in out.items()}
res["n"] = len(texts); res["note"] = "text-only NLP branch, site-separated folds; the fused engine confidence (Eq. 1) was not calibrated"
json.dump(res, open(os.path.join(ROOT, "eval", "results_calibration.json"), "w"), indent=2); print(json.dumps(res, indent=2))
