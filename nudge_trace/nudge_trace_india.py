"""Nudge Trace - Indian price/discount parsing (v1.5, additive).

* Parses Indian grouping (1,23,456), lakh/crore words (1.5 lakh, 2 Cr, 5L), Devanagari digits, Rs/INR/rupees/₹ forms.
* Role-aware discount arithmetic: reference (MRP/was) vs current vs "you save"/EMI amounts are separated, and every
  percentage claim is checked against every plausible (reference, current) pair, so a text that lists several variants
  is only flagged when a claim matches NO pair (previously max-min over all prices produced false mismatches).
* GST percentages are never read as discounts.
Pure functions, no dependencies. Used by nudge_trace_demo.enrich_dom; if this file is missing the engine falls back to v1.4 behaviour.
"""
import re

_DEV = str.maketrans("०१२३४५६७८९", "0123456789")
_CUR = r"(?:₹|rs\.?|inr|rupees?|\$|usd|€|£)"
_NUM = r"\d[\d,]*(?:\.\d+)?"
_MULT = r"(?:\s?(lakhs?|lacs?|crores?|cr|l|k|thousand|hazaar|hazar))?\b"
RX_AMT = re.compile(r"(?<![\w])" + _CUR + r"\s?(" + _NUM + r")" + _MULT, re.I)
RX_AMT_SUFFIX = re.compile(r"(?<![\w.,])(" + _NUM + r")" + r"\s?(?:/-|rs\.?|rupees)(?![\w])", re.I)
_MUL = {"lakh": 1e5, "lakhs": 1e5, "lac": 1e5, "lacs": 1e5, "l": 1e5, "crore": 1e7, "crores": 1e7, "cr": 1e7,
        "k": 1e3, "thousand": 1e3, "hazaar": 1e3, "hazar": 1e3}

RX_PCT = re.compile(
    r"(\d{1,2}(?:\.\d+)?)\s*(?:%|per ?cent)\s*(?:off|discount|savings?|chhoot|chhut|chhoot|ki chhoot|छूट|की छूट|ऑफ)(?![a-z])"
    r"|(?:save|flat|extra|upto|up to)\s*(\d{1,2}(?:\.\d+)?)\s*(?:%|per ?cent)(?!\s*gst)", re.I)
_REF = re.compile(r"(mrp|m\.r\.p|list price|original price|was|regular price|market price|pehle|पहले|retail price|strike)\W{0,12}$", re.I)
_SAVE = re.compile(r"(you save|save|saving|saved|off by|cashback|emi|per month|/month|/mo|gst|tax|fee|charge|delivery|shipping|extra)\W{0,12}$", re.I)


def norm(text):
    return str(text or "").translate(_DEV)


def parse_amounts(text):
    """-> list of dicts {v, start, end, role} in text order. role: ref | cur | other (savings, EMI, fees)."""
    t = norm(text)
    found = []
    for m in RX_AMT.finditer(t):
        found.append((m.start(), m.end(), m.group(1), m.group(2)))
    for m in RX_AMT_SUFFIX.finditer(t):
        if not any(s <= m.start() < e for s, e, _, _ in found):
            found.append((m.start(), m.end(), m.group(1), None))
    out = []
    for s, e, num, mult in sorted(found):
        try:
            v = float(num.replace(",", ""))
        except ValueError:
            continue
        if mult:
            v *= _MUL.get(mult.lower(), 1)
        ctx = t[max(0, s - 22):s]
        role = "other" if _SAVE.search(ctx) else ("ref" if _REF.search(ctx) else "cur")
        out.append({"v": v, "start": s, "end": e, "role": role})
    return out


def parse_claims(text):
    t = norm(text)
    out = []
    for m in RX_PCT.finditer(t):
        if re.match(r"\s*gst", t[m.end():m.end() + 6], re.I):
            continue
        out.append(float(m.group(1) or m.group(2)))
    return out


def discount_check(text, tol=5.0):
    """-> dict(prices, claimed, actual, mismatch). Mirrors v1.4 for the 2-price case (hi vs lo)."""
    t = norm(text)
    amts = parse_amounts(t)
    claims = parse_claims(t)
    res = {"has_price": bool(amts), "claimed": claims[0] if claims else None, "actual": None, "mismatch": False}
    if not claims or re.search(r"\bup ?to\b", t, re.I):
        return res
    price = [a for a in amts if a["role"] != "other"]
    pairs = []
    refs = [a for a in price if a["role"] == "ref"]
    if refs:                                           # explicit MRP/was: pair each reference with the nearest current price after it
        for r in refs:
            cur = [a for a in price if a["role"] == "cur" and a["v"] < r["v"]]
            if cur:
                nearest = min(cur, key=lambda a: abs(a["start"] - r["start"]))
                pairs.append((r["v"], nearest["v"]))
    if not pairs:                                      # unlabelled: adjacent prices (a variant list is a sequence of ref/cur pairs)
        vals = [a["v"] for a in price]
        if len(vals) == 2 and vals[0] != vals[1]:
            pairs.append((max(vals), min(vals)))       # identical to v1.4 for exactly two prices
        else:
            for a, b in zip(vals, vals[1:]):
                if a != b:
                    pairs.append((max(a, b), min(a, b)))
    pairs = [(hi, lo) for hi, lo in pairs if hi > 0]
    if not pairs:
        return res
    pcts = [(hi - lo) / hi * 100 for hi, lo in pairs]
    worst = None
    for c in claims:
        best = min(pcts, key=lambda p: abs(p - c))
        if abs(best - c) > tol and (worst is None or abs(best - c) > abs(worst[1] - worst[0])):
            worst = (c, best)
    if worst:
        res.update(claimed=worst[0], actual=worst[1], mismatch=True)
    else:
        c = claims[0]
        res.update(claimed=c, actual=min(pcts, key=lambda p: abs(p - c)))
    return res


def format_inr(v):
    """Indian digit grouping for evidence strings: 1234567 -> 12,34,567."""
    s = str(int(round(v)))
    if len(s) <= 3:
        return "₹" + s
    head, tail = s[:-3], s[-3:]
    head = re.sub(r"(\d)(?=(\d\d)+$)", r"\1,", head)
    return "₹" + head + "," + tail


def apply_variant_context(records):
    """If a record states a % claim but shows <2 prices, borrow the prices of the SELECTED variant sibling (same parent id)."""
    by_pid = {}
    for r in records:
        by_pid.setdefault(r.get("pid"), []).append(r)
    for r in records:
        if r.get("claimed_pct") is None or r.get("actual_pct") is not None or r.get("discount_mismatch"):
            continue
        if len([a for a in parse_amounts(r["text"]) if a["role"] != "other"]) >= 2:
            continue
        sibs = [s for s in by_pid.get(r.get("pid"), []) if s is not r and len(parse_amounts(s["text"])) >= 1]
        sel = [s for s in sibs if s.get("selected")] or []
        if not sel:
            continue
        joined = r["text"] + " " + " ".join(s["text"] for s in sel)
        d = discount_check(joined)
        if d["actual"] is not None:
            r["claimed_pct"], r["actual_pct"] = d["claimed"], d["actual"]
            r["discount_mismatch"] = bool(d["mismatch"])
            r["has_price"] = True
    return records
