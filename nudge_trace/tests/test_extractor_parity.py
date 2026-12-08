"""Chromium test: the shared extractor (nt_extract.js) feeds the SAME Python engine and must surface Fake Discount, Nagging,
Preselection and Visual Interference (+ nested shadow DOM and same-origin iframe content). Run: python tests/test_extractor_parity.py"""
import os, sys, json
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import nudge_trace_demo as d
from playwright.sync_api import sync_playwright
JS = open(os.path.join(ROOT, "nudge_trace_extension", "nt_extract.js"), encoding="utf-8").read()
html = open(os.path.join(ROOT, "fixtures", "parity_shop.html"), encoding="utf-8").read()
model = d.train_model("lr")

def analyse(records):
    recs = [d.enrich_dom(r) for r in records]
    d._INDIA.apply_variant_context(recs); d.compute_asymmetry(recs)
    return d.analyze_records(recs, model, None)

with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={"width": 1000, "height": 700})
    pg.set_content(html); pg.wait_for_timeout(300); pg.add_script_tag(content=JS)
    shared = pg.evaluate("() => { const r = NTExtract.extract({max:2500}); return r.records; }")
    legacy = pg.evaluate(d.EXTRACT_JS)["records"]
    grouped = pg.evaluate("() => NTExtract.groupFindings([{pattern:'A',text:'Only 3 left',score:50,idx:1,selector:'a'},{pattern:'A',text:'Only 5 left',score:60,idx:2,selector:'b'},{pattern:'B',text:'x',score:1,idx:3}])")
    b.close()

got = {f["pattern"] for f in analyse(shared)}
print("patterns from shared extractor:", sorted(got))
for need in ("Fake Discount", "Nagging", "Preselection", "Visual Interference", "Fake Scarcity"):
    assert need in got, "missing %s; got %s" % (need, sorted(got))
assert any(r["frame"] == 1 and r["checked"] for r in shared), "same-origin iframe checkbox not extracted"
assert any(r["shadow"] == 2 and "Only 2 left" in r["text"] for r in shared), "nested shadow DOM not extracted"
assert any(r["in_overlay"] for r in shared) and any(r["checked"] and r["input_type"] == "checkbox" for r in shared)
assert len({r["pid"] for r in shared}) > 3, "parent container ids missing"
assert not [f for f in analyse(shared) if f["pattern"] == "Fake Discount" and "50%" in f["text"] and "128GB" in f["text"]], "variant list must not be a false fake discount"
# the in-engine Playwright extractor (legacy path) must agree on the four target patterns for the non-iframe/shadow content
leg = {f["pattern"] for f in analyse(legacy)}
for need in ("Fake Discount", "Nagging", "Preselection", "Visual Interference"):
    assert need in leg, "legacy extractor lost %s" % need
assert len(grouped) == 2 and grouped[0]["count"] == 2 and grouped[0]["badge"] == "×2" and grouped[0]["score"] == 60
print("extractor parity OK (shared=%d records, legacy=%d); grouping OK" % (len(shared), len(legacy)))
