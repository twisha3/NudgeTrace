"""
Nudge Trace - extra detection rules (v1.1, additive).

Loaded by nudge_trace_demo.py just before the regexes are compiled (see the 6-line hook next to RULES).
Same rule format, same fusion and severity maths as the original 13 rules; nothing in the scoring changes.
Delete this file (or the hook) and the engine behaves exactly like v1.0.

All three rules are regex + DOM only (nlp_label = None), so no re-training is needed and the NLP self-test numbers are unaffected.
A regex-only rule is reported only if DOM evidence supports it: confidence = 0.70*rule + 0.30*dom, threshold 0.45.

Wording is deliberately cautious. These flag patterns that LOOK like the named pattern; they are not legal conclusions.
"""

_PRICE = r"(?:\u20b9|rs\.?|inr|\$|usd|\u20ac|\u00a3)"

EXTRA_RULES = {
    "forced_continuity": {
        "name": "Subscription Trap", "weight": 0.90, "nlp_label": None,
        "regex": [
            r"\bfree (trial|for \d+ (days?|weeks?|months?))\b.{0,80}\b(then|after|thereafter)\b.{0,40}" + _PRICE + r"\s?\d[\d,\.]*\s?(/|per |a |each )\s?(mo(nth)?|yr|year|week|day)\b",
            r"\b(card|payment)( details)? (is |are )?(required|needed)\b.{0,30}\btrial\b|\btrial\b.{0,40}\b(card|payment)( details)? (is |are )?(required|needed)\b",
            r"\byou('ll| will) be (charged|billed)\b.{0,50}\b(after|when|once)\b.{0,25}\b(trial|free)\b",
            r"\b(trial|membership|subscription) (will )?(automatically )?(convert|renew|continue)s?\b.{0,40}\b(unless|until) you cancel\b",
        ],
        "dom_requires": [],
        "dom_support": [
            ("camouflaged", "==", True, 0.35, "small / low-contrast text"),
            ("checked", "==", True, 0.30, "already ticked for you"),
            ("has_price", "==", True, 0.20, "mentions a price / cost"),
            ("prominence", "<", 0.35, 0.20, "visually de-emphasised"),
        ],
        "explain": "A free trial or low starting price may quietly turn into a recurring charge unless you cancel in time.",
    },
    "disguised_ad": {
        "name": "Disguised Advertisement", "weight": 0.55, "nlp_label": None,
        "regex": [
            r"^\W*(sponsored|promoted|advertisement|ad|paid partnership|sponsored (by|content).{0,30})\W*$",
        ],
        "dom_requires": [("text_len", "<=", 40)],
        "dom_requires_any": [("camouflaged", "==", True), ("low_contrast", "==", True)],
        "dom_support": [
            ("camouflaged", "==", True, 0.50, "small / low-contrast label"),
            ("tiny_font", "==", True, 0.25, "tiny font"),
            ("low_contrast", "==", True, 0.25, "low colour contrast"),
        ],
        "explain": "A paid placement is labelled in a way that is easy to miss, so it may look like an ordinary result.",
    },
    "misleading_badge": {
        "name": "Unverifiable Popularity Badge", "weight": 0.40, "nlp_label": None,
        "regex": [
            r"^\W*#?\d*\s?(best ?sellers?|top rated|amazon'?s choice|editor'?s (pick|choice)|most popular|fan favou?rite|hot (deal|pick)|trending)\b.{0,40}$",
        ],
        "dom_requires": [("text_len", "<=", 60)],
        "dom_support": [
            ("prominence", ">=", 0.30, 0.30, "visually prominent"),
            ("bold", "==", True, 0.25, "bold text"),
            ("warm_color", "==", True, 0.20, "attention colour"),
        ],
        "explain": "A \u2018best seller\u2019 or \u2018top rated\u2019 badge is shown without saying who awarded it or how it was measured.",
    },

    # ---- v1.5: Hindi / Hinglish (romanised + Devanagari) and Indian fee/GST wording. Regex + DOM only, same fusion as above. ----
    "hi_urgency": {
        "name": "Fake Urgency", "weight": 0.70, "nlp_label": None,
        "regex": [
            r"\b(jaldi|jldi|jaldi se)\s+(karein|kare|karo|kro|order|kharido|kharidein)\b|\b(sirf|kewal|keval)\s+aaj\b|\baaj\s+hi\b",
            r"\b(abhi|turant)\s+(kharidein|kharido|khareeden|order\s+karein|order\s+kare|book\s+karein|book\s+kare)\b",
            r"\b(offer|deal|sale)\s+(khatam|samapt|band)\s+(ho\s+(raha|rahi|jayega|jayegi)|hone\s+wala)\b|\blast\s+(mauka|moka)\b",
            r"जल्दी करें|सिर्फ आज|केवल आज|अभी (खरीदें|ऑर्डर)|ऑफर (खत्म|समाप्त)|आख़?िरी मौका|सीमित समय",
        ],
        "dom_requires": [],
        "dom_support": [("has_timer", "==", True, 0.40, "countdown nearby"), ("warm_color", "==", True, 0.30, "attention colour"),
                        ("prominence", ">=", 0.30, 0.30, "visually prominent")],
        "explain": "Pressure wording (in Hindi/Hinglish) urges you to buy right now; the page cannot show the deadline is real.",
    },
    "hi_scarcity": {
        "name": "Fake Scarcity", "weight": 0.75, "nlp_label": None,
        "regex": [
            r"\b(sirf|kewal|keval)\s+(\d+|kuch)\s+(piece|pieces|pcs|item|items|units?|bache|bachi|bacha|stock)\b|\b\d+\s+(hi\s+)?(bache|bachi|bacha)\s+(hain|hai)\b",
            r"\bstock\s+(khatam|kam|limited)\s+(ho\s+raha|hone\s+wala|hai)\b|\bstock\s+(khatam|kam)\b",
            r"केवल \d+ (बचे|शेष|पीस)|सिर्फ \d+ (पीस|बचे)|स्टॉक (खत्म|कम)",
        ],
        "dom_requires": [],
        "dom_support": [("warm_color", "==", True, 0.40, "attention colour"), ("prominence", ">=", 0.30, 0.30, "visually prominent"),
                        ("bold", "==", True, 0.30, "bold text")],
        "explain": "A low-stock message (in Hindi/Hinglish) may be pressuring you; the page does not show how the number was counted.",
    },
    "hi_social_proof": {
        "name": "Fake Social Proof", "weight": 0.60, "nlp_label": None,
        "regex": [
            r"\b\d[\d,]*\+?\s+(logon|log|customers?|grahak|users?)\s+ne\s+(kharida|khareeda|dekha|order\s+kiya|pasand\s+kiya)\b",
            r"\b\d[\d,]*\s+log\s+(abhi\s+)?(dekh|kharid)\s+rahe\s+(hain|hai)\b",
            r"\d[\d,]*\+? (लोगों|ग्राहकों) ने (खरीदा|देखा)|लोग (देख|खरीद) रहे",
        ],
        "dom_requires": [],
        "dom_support": [("prominence", ">=", 0.30, 0.40, "visually prominent"), ("warm_color", "==", True, 0.30, "attention colour"),
                        ("camouflaged", "==", True, 0.30, "small / low-contrast text")],
        "explain": "A popularity claim (in Hindi/Hinglish) is shown without a source, so it cannot be checked.",
    },
    "hi_confirmshaming": {
        "name": "Confirmshaming", "weight": 0.80, "nlp_label": None,
        "regex": [
            r"\bnah?i?n?,?\s+(mujhe|mujhko|main|mai)\b.{0,30}\b(bachat|discount|offer|paisa|paise|save|chhoot)\b.{0,20}\b(nahi|nahin|nhi|pasand)\b",
            r"\bmujhe\s+(bachat|discount|offer|chhoot)\s+(nahi|nahin|nhi)\s+(chahiye|chahie)\b",
            r"नहीं,? मुझे .{0,30}(बचत|छूट|ऑफर).{0,15}(नहीं|पसंद)",
        ],
        "dom_requires": [("is_interactive", "==", True)],
        "dom_support": [("asym", ">=", 0.25, 0.40, "far less prominent than the accept button"), ("tiny_font", "==", True, 0.30, "tiny font"),
                        ("low_contrast", "==", True, 0.30, "low colour contrast")],
        "explain": "The decline option (in Hindi/Hinglish) is worded to make you feel bad for saying no.",
    },
    "in_fees_gst": {
        "name": "Drip Pricing", "weight": 0.85, "nlp_label": None,
        "regex": [
            r"(?:\+|\bplus\b|\bexcl(?:uding|usive of)?\b|\bextra\b)\s*(?:\d{1,2}(?:\.\d+)?\s*%\s*)?gst\b|\bgst\s+(?:extra|alag\s+se|applicable|will be added|not included)\b|\bprices?\s+(?:are\s+)?(?:exclusive|excluding)\s+of\s+gst\b",
            r"\b(?:convenience|platform|handling|service|booking|packaging|processing)\s+fees?\b.{0,40}\b(?:extra|at\s+(?:checkout|payment)|will\s+be|applicable|added|alag\s+se)\b",
            r"\b(?:convenience|platform|handling|service|booking)\s+fees?\b.{0,12}(?:₹|rs\.?|inr)\s?\d",
            r"\b(?:payment|checkout)\s+(?:par|pe)\s+(?:alag|extra)\s+(?:charge|fee|shulk)\b|\bcharges?\s+(?:alag\s+se|extra)\s+(?:lagenge|lagega|lagte)\b",
        ],
        "dom_requires": [],
        "dom_support": [("camouflaged", "==", True, 0.40, "tiny / low-contrast text"), ("has_price", "==", True, 0.30, "mentions a price / cost"),
                        ("prominence", "<", 0.35, 0.30, "visually de-emphasised")],
        "explain": "GST or a convenience / platform fee is added on top of the displayed price, so the final amount is higher than the headline price.",
    },
    "hi_discount": {
        "name": "Fake Discount", "weight": 0.80, "nlp_label": None,
        "regex": [
            r"\b\d{1,2}\s?%\s*(?:ki\s+)?(?:chhoot|chhut|chhoot)\b|\bflat\s+\d{1,2}\s?%\s*(?:chhoot|chhut)\b|\bmrp\s+se\s+\d{1,2}\s?%\s*kam\b",
            r"\d{1,2}\s?% (की )?छूट|फ्लैट \d{1,2}\s?%",
        ],
        "dom_requires": [],
        "dom_requires_any": [("discount_mismatch", "==", True), ("deep_strike", "==", True)],
        "dom_support": [("discount_mismatch", "==", True, 0.60, "claimed % does not match the prices shown"),
                        ("deep_strike", "==", True, 0.30, "struck-through reference price with a >=70% discount"),
                        ("has_strike", "==", True, 0.15, "struck-through price")],
        "explain": "The advertised discount (in Hindi/Hinglish) does not add up with the prices shown, or relies on a doubtful reference price.",
    },
}
