"""Regression + behaviour test for the v1.1 extra rules.  Run: python tests/test_extra_rules.py"""
import os, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import nudge_trace_demo as d
import nudge_trace_rules_extra as x

def run(html):
    src = d.StaticPage(html)
    return d.analyze_records(d.extract_dom_features(src), d.train_model("lr"), src)

def sig(f):
    return (f["key"], f["text"], f["score"], f["severity"], f["confidence"])

# 1) REGRESSION: with extras loaded, every original finding on the built-in sample page is unchanged
with_extras = run(d.SAMPLE_HTML)
saved = {k: d.RULES.pop(k) for k in x.EXTRA_RULES}
rx, rxe = {k: d._RX.pop(k) for k in x.EXTRA_RULES}, {k: d._RX_EXCLUDE.pop(k) for k in x.EXTRA_RULES}
without = run(d.SAMPLE_HTML)
d.RULES.update(saved); d._RX.update(rx); d._RX_EXCLUDE.update(rxe)
a, b = {sig(f) for f in with_extras}, {sig(f) for f in without}
assert b <= a, "original findings changed: %s" % (b - a)
extra_only = {s for s in a - b}
assert all(s[0] in x.EXTRA_RULES for s in extra_only), "extras altered non-extra findings: %s" % extra_only
print("regression OK: %d original findings identical; extras added on sample page: %d" % (len(b), len(extra_only)))

# 2) BEHAVIOUR on the fixture: flagged items flagged, honest items not
html = open(os.path.join(ROOT, "fixtures", "extra_rules.html"), encoding="utf-8").read()
fs = run(html)
by = {(f["key"]): f for f in fs if f["key"] in x.EXTRA_RULES}
for k in ("forced_continuity", "disguised_ad", "misleading_badge"):
    assert k in by, "expected %s to be flagged; got %s" % (k, [(f["key"], f["text"]) for f in fs])
    print("flagged  %-18s %-6s %3d%%  %r" % (k, by[k]["severity"], by[k]["confidence"], by[k]["text"][:60]))
bad = [(f["key"], f["text"]) for f in fs if f["key"] in x.EXTRA_RULES and (
        "Pay as you go" in f["text"] or f["text"].strip() == "Sponsored" and False or "well-reviewed" in f["text"])]
assert not bad, "false positive on honest copy: %s" % bad
sponsored = [f for f in fs if f["key"] == "disguised_ad"]
assert len(sponsored) == 1, "legible 'Sponsored' label must not be flagged (got %d)" % len(sponsored)
print("behaviour OK (honest copy not flagged)")
