# Evaluation toolkit (v1.5)

| File | Purpose | Status |
|---|---|---|
| `mathur_eval.py` + `results_mathur.json` | Text-level evaluation on the public Mathur et al. (2019) dataset: zero-shot and site-separated 5-fold, 20-30 items/class, plus benign examples | **Run** (results in JSON) |
| `calibration_eval.py` + `results_calibration.json` | ECE of the NLP branch: raw 0.147, isotonic 0.107, Platt 0.210 (site-separated, n=186) | **Run** (NLP branch only) |
| `benign_examples.csv` | 39 author-written benign UI strings (not from any public dataset) | Used |
| `agreement.py` | Cohen's / Fleiss' kappa from `item_id,annotator,label` CSV (unit-tested) | Tool ready; **no independent annotations collected yet** |
| `audit_template.csv` | Column layout for the 100-200 real shopping-page audits | **Not collected** |

Not done (future work): Yada et al. dataset, DistilBERT/MiniLM comparison, learned scoring weights, confidence calibration,
DOM-feature ablation, 15-25 participant user study, Chrome performance profiling, classes with <20 unique Mathur examples
(drip pricing, forced action, sneaking, fake discount, nagging, misdirection).
Caveat: the evaluation is text-only; it does not measure DOM evidence, the fused engine, or real-page precision.
