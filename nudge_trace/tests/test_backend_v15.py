"""v1.5 backend tests: API security, variant-aware discounts, Indian formats, GST/fee + Hindi/Hinglish rules.  Run: python tests/test_backend_v15.py"""
import os, sys, json, threading, http.client
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import nudge_trace_demo as d
import nudge_trace_india as I

# ---------- discounts / Indian formats ----------
assert I.parse_amounts("MRP ₹1,23,456 now Rs 99,999")[0]["v"] == 123456.0
assert I.parse_amounts("Rs 1.5 lakh")[0]["v"] == 150000.0 and I.parse_amounts("₹2 Cr")[0]["v"] == 2e7
assert I.parse_amounts("₹९९९")[0]["v"] == 999.0
assert I.format_inr(1234567) == "₹12,34,567"
ok = I.discount_check("128GB ₹999 ₹1,999 50% off | 256GB ₹1,299 ₹2,599 50% off")
assert not ok["mismatch"], ok                      # variant list: v1.4 (max-min) would have called this a mismatch
assert I.discount_check("₹500 ₹1000 80% off")["mismatch"]
assert not I.discount_check("MRP ₹2,999 ₹499 save 83% You save ₹2,500")["mismatch"]
assert I.parse_claims("₹999 + 18% GST") == []   # GST is never a discount
old = d.enrich_dom({"text": "Up to 70% off ₹100 ₹900", "color": "rgb(0,0,0)", "bg": "rgb(255,255,255)", "font_weight": 400, "opacity": 1, "font_px": 14,
                    "input_type": "", "interactive": False, "in_overlay": False, "has_strike": False, "w": 10, "h": 10, "vw": 100, "vh": 100, "x": 0, "y": 0})
assert not old["discount_mismatch"]                 # "up to" claims are not checked
# selected-variant sibling prices
recs = [d.enrich_dom({"text": t, "color": "rgb(0,0,0)", "bg": "rgb(255,255,255)", "font_weight": 400, "opacity": 1, "font_px": 14, "input_type": "",
                      "interactive": False, "in_overlay": False, "has_strike": False, "w": 10, "h": 10, "vw": 100, "vh": 100, "x": 0, "y": 0, "pid": 7, "selected": sel})
        for t, sel in (("Flat 50% off", False), ("₹999 ₹1,999", True), ("₹100 ₹900", False))]
I.apply_variant_context(recs)
assert recs[0]["actual_pct"] is not None and abs(recs[0]["actual_pct"] - 50) < 1 and not recs[0]["discount_mismatch"]
print("discount / Indian-format tests OK")

# ---------- rules: GST, fees, Hinglish ----------
def keys_for(text, tag="p", extra=""):
    html = "<html><body><%s style='%s'>%s</%s></body></html>" % (tag, extra, text, tag)
    src = d.StaticPage(html)
    return {f["pattern"] for f in d.analyze_records(d.extract_dom_features(src), d.train_model("lr"), src)}
tiny = "font-size:9px;color:#aaa"
assert "Drip Pricing" in keys_for("Convenience fee ₹49 will be added at payment. Prices exclusive of GST.", extra=tiny)
assert "Fake Urgency" in keys_for("Jaldi karein! Sirf aaj ke liye offer", tag="strong", extra="color:#d00;font-size:20px")
assert "Fake Scarcity" in keys_for("Sirf 2 piece bache hain", tag="strong", extra="color:#d00;font-size:20px")
assert "Fake Urgency" in keys_for("जल्दी करें, सिर्फ आज!", tag="strong", extra="color:#d00;font-size:20px")
assert not (keys_for("Price inclusive of all taxes. Free delivery.") & {"Drip Pricing"})
print("GST / fee / Hinglish rule tests OK")

# ---------- API security ----------
d.ExtensionRequestHandler.model = d.train_model("lr")
d.ExtensionRequestHandler.token = "tok-test-123"
d.ExtensionRequestHandler.allowed_ids = {"a" * 32}
from http.server import HTTPServer
srv = HTTPServer(("127.0.0.1", 0), d.ExtensionRequestHandler)
port = srv.server_address[1]; d.ExtensionRequestHandler.port = port
threading.Thread(target=srv.serve_forever, daemon=True).start()
body = json.dumps({"records": []})
def call(method="POST", path="/scan", origin=None, token=None, host=None):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    h = {"Content-Type": "application/json"}
    if origin: h["Origin"] = origin
    if token: h["X-NT-Token"] = token
    if host: h["Host"] = host
    c.request(method, path, body if method == "POST" else None, h)
    r = c.getresponse(); data = r.read(); return r.status, r.getheader("Access-Control-Allow-Origin"), data
good = "chrome-extension://" + "a" * 32
assert call(origin=good, token="tok-test-123")[0] == 200
s, acao, _ = call(origin=good, token="tok-test-123"); assert acao == good          # CORS echoes the extension, never "*"
assert call(origin=good)[0] == 401                                                 # no token
assert call(origin=good, token="wrong")[0] == 401                                  # wrong token
assert call(origin="https://evil.example", token="tok-test-123")[0] == 403         # web page origin
assert call(origin=None, token="tok-test-123")[0] == 403                           # no Origin (curl / non-browser)
assert call(origin="chrome-extension://" + "b" * 32, token="tok-test-123")[0] == 403   # other extension id
assert call(origin=good, token="tok-test-123", host="evil.example")[0] == 403      # DNS-rebinding style Host
assert call("OPTIONS", origin="https://evil.example")[0] == 403
s, acao, data = call("GET"); assert s == 200 and b"ok" in data and acao is None    # health: no data, no CORS
srv.shutdown()
print("API security tests OK")
