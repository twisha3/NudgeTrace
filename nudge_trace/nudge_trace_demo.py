"""
==============================================================================
NUDGE TRACE  -  Real-Time Interpretable Dark Pattern Detection (Hybrid DOM+NLP)
Demo script + Extension Backend  (nudge_trace_demo.py)
==============================================================================

INSTALL
    pip install playwright beautifulsoup4 lxml scikit-learn
    playwright install chromium

RUN
    python nudge_trace_demo.py                          # offline "ShopEase" sample page
    python nudge_trace_demo.py --url "https://..."      # live page (Playwright / Chromium)
    python nudge_trace_demo.py --file saved_page.html   # locally saved page
    python nudge_trace_demo.py --selftest               # real precision / recall / F1
    python nudge_trace_demo.py --serve                  # starts backend for Chrome Extension
    python nudge_trace_demo.py --export-extension       # generates the Chrome Extension files

OTHER FLAGS
    --headless      run Chromium without a window (default for --url is a visible window)
    --shield-left   put the small re-open shield button bottom-left instead of bottom-right
    --render        for --file: render the saved page in headless Chromium
    --no-open       do not auto-open nudge_trace_report.html
    --port          port for --serve (default: 8765)
==============================================================================
"""

import argparse
import hmac
import html as htmllib
from http.server import HTTPServer, BaseHTTPRequestHandler
import json
import os
import re
import secrets
import sys
import textwrap
import time
import webbrowser
from collections import defaultdict
from urllib.parse import urlparse

# --------------------------------------------------------------------------
# Optional / heavy imports are done lazily so --help always works.
# --------------------------------------------------------------------------
try:  # scikit-learn + numpy are required for the NLP model
    import numpy as np
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.linear_model import LogisticRegression
    from sklearn.naive_bayes import MultinomialNB
    from sklearn.metrics import precision_recall_fscore_support, accuracy_score
    from sklearn.model_selection import StratifiedKFold
    HAVE_SKLEARN = True
except Exception:  # pragma: no cover
    HAVE_SKLEARN = False

try:
    from bs4 import BeautifulSoup
    HAVE_BS4 = True
except Exception:  # pragma: no cover
    HAVE_BS4 = False

try:
    import nudge_trace_india as _INDIA
except ImportError:
    _INDIA = None

# ==========================================================================
# 0.  GLOBAL SETTINGS
# ==========================================================================
APP_NAME = "Nudge Trace"
REPORT_FILE = "nudge_trace_report.html"
SCREENSHOT_FILE = "nudge_trace_screenshot.png"
SAMPLE_FILE = "nudge_trace_sample_page.html"
DEFAULT_PORT = 8765
USER_AGENT = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 NudgeTraceDemo/1.0 (academic demo)")
POLITE_DELAY_SEC = 1.5          # pause before touching a live site
CONF_THRESHOLD = 0.45           # minimum fused confidence to report a finding
MAX_CANDIDATES = 2500           # cap so huge pages are still analysed in seconds
MAX_FINDINGS = 60               # cap on findings kept
MAX_PATTERNS_PER_ELEMENT = 2    # an element can show at most 2 patterns

# One colour definition used EVERYWHERE (popup, banner, chips, console, report)
SEVERITY_COLORS = {
    "HIGH":   {"fg": "#d93025", "bg": "#fef3f2", "border": "#fda29b", "solid": "#d93025", "ansi": "38;2;217;48;37"},
    "MEDIUM": {"fg": "#e09b00", "bg": "#fffaeb", "border": "#fedf89", "solid": "#e09b00", "ansi": "38;2;224;155;0"},
    "LOW":    {"fg": "#1e8e3e", "bg": "#ecfdf3", "border": "#a6f4c5", "solid": "#1e8e3e", "ansi": "38;2;30;142;62"},
}
SEVERITY_ORDER = {"HIGH": 3, "MEDIUM": 2, "LOW": 1}
HIGH_CUTOFF, MEDIUM_CUTOFF = 75, 60      # severity score thresholds (0-100) - tune freely


# ==========================================================================
# 1.  RULES DICTIONARY  (the single place to add / edit detection rules)
# ==========================================================================
RULES = {
    "fake_urgency": {
        "name": "Fake Urgency", "weight": 0.70, "nlp_label": "urgency",
        "regex": [
            r"\b(hurry|act (now|fast|quickly)|don'?t (wait|miss out)|last chance|today only|final (hours?|call)|limited[- ]time|time is running out|running out of time|before it'?s too late|won'?t last)\b",
            r"\b(sale|deal|offer|price|discount)s? (ends?|expires?|closes?|ending|expiring)\b",
            r"\b(ends?|expires?) (soon|tonight|today|at midnight|in \d+)\b",
            r"\bflash sale\b|\bprice (will )?(go(es)? up|increase)\b|\b(reserved|held) for \d+",
            r"\b\d{1,2}:\d{2}:\d{2}\b|\b\d{1,2}:\d{2}\s*(min(utes?)?|left|remaining)\b",
        ],
        "dom_requires": [],
        "dom_support": [
            ("prominence", ">=", 0.45, 0.30, "visually prominent"),
            ("has_timer", "==", True, 0.35, "contains a countdown-style timer"),
            ("warm_color", "==", True, 0.20, "red/orange attention colour"),
            ("overlay_like", "==", True, 0.15, "shown as a banner/overlay"),
            ("bold", "==", True, 0.10, "bold text"),
        ],
        "explain": "Deadline wording pushes you to decide quickly; the page cannot prove the deadline is real.",
    },
    "fake_scarcity": {
        "name": "Fake Scarcity", "weight": 0.70, "nlp_label": "scarcity",
        "regex": [
            r"\bonly (a )?(\d+|few|one|two|three|four|five) (items?|units?|pieces?|pcs|rooms?|seats?|tickets?|left|more|remaining|in stock|available)\b",
            r"\b(just|only|last) \d+ (left|remaining|available|in stock)\b",
            r"\b\d+ (items?|units?|pieces?|rooms?|seats?) (left|remaining)\b",
            r"\b(few|limited) (left|stock|quantity|units|availability)\b|\blow (in )?stock\b",
            r"\bselling (out )?fast\b|\balmost (gone|sold out)\b|\brunning out\b|\bhigh demand\b|\blast (one|piece|unit|room|seat)\b",
        ],
        "dom_requires": [],
        "dom_support": [
            ("prominence", ">=", 0.40, 0.30, "visually prominent"),
            ("warm_color", "==", True, 0.30, "red/orange attention colour"),
            ("bold", "==", True, 0.20, "bold text"),
            ("overlay_like", "==", True, 0.10, "shown as a badge/banner"),
        ],
        "explain": "Claims stock is almost gone to rush you; the page cannot prove the number is real.",
    },
    "fake_social_proof": {
        "name": "Fake Social Proof", "weight": 0.65, "nlp_label": "social_proof",
        "regex": [
            r"\b\d[\d,]*\+? (people|persons|users|customers|shoppers|buyers|others|guests|travell?ers|visitors) (are |is |have |has )?(currently |also )?(viewing|watching|looking|browsing|bought|purchased|booked|ordered|added|viewed)\b",
            r"\b(bought|sold|purchased|booked|ordered|viewed) (by )?\d[\d,]*\+? (people|times|customers)\b",
            r"\b(in|within|over) the (last|past) \d+ ?(hours?|minutes?|mins?|days?)\b",
            r"\b\d[\d,]*\+? (sold|bought|purchased|booked|orders?) (in|today|this week|recently)\b",
            r"\bjust (bought|purchased|booked|ordered)\b|\btrending (now|today)\b|\b\d+ (people )?(are )?(viewing|watching) (this|it)\b",
        ],
        "dom_requires": [],
        "dom_support": [
            ("overlay_like", "==", True, 0.30, "shown as a pop-up/toast"),
            ("prominence", ">=", 0.35, 0.25, "visually prominent"),
            ("warm_color", "==", True, 0.15, "attention colour"),
        ],
        "explain": "Shows what other shoppers are doing to nudge you; such live counts are often unverifiable.",
    },
    "confirmshaming": {
        "name": "Confirmshaming", "weight": 0.75, "nlp_label": "confirmshaming",
        "regex": [
            r"\bno,? thanks?,? i\b|\bno,? i (don'?t|do not|prefer|hate|like|would rather|'?d rather|enjoy)\b",
            r"\bi (don'?t|do not) (want|like|need|care) (to |about )?(save|saving|discount|deal|offer|benefit|reward|protect|free|health|miss|look|be )",
            r"\bi'?d rather (pay|not|miss|stay|lose)\b|\bi (prefer|like|enjoy) (paying|to pay|missing|full price|more)\b",
            r"\bi'?ll (pay (full|more)|miss out|stay (unprotected|uninformed))\b|\bi'?m (fine|ok|okay) (with )?(paying|missing|losing)\b",
            r"\b(nope|nah),? i\b",
        ],
        "dom_requires": [],
        "dom_support": [
            ("is_interactive", "==", True, 0.30, "is a clickable decline option"),
            ("asym", ">=", 0.25, 0.35, "much less prominent than the accept option next to it"),
            ("camouflaged", "==", True, 0.25, "small / low-contrast text"),
        ],
        "explain": "The 'decline' option is worded to make you feel bad or foolish for choosing it.",
    },
    "misdirection": {
        "name": "Misdirection", "weight": 0.75, "nlp_label": "misdirection",
        "regex": [
            r"\b(un-?check|un-?tick|deselect) (this|the) (box|option|checkbox)? ?(if|to).{0,40}\b(not|n'?t|no)\b",
            r"\b(do not|don'?t|never) (un-?check|un-?tick)\b",
            r"\b(don'?t|do not|would not|wouldn'?t).{0,25}\b(not|no longer)\b.{0,20}\b(receive|get|want|contact|opt)",
            r"\b(by )?(continuing|proceeding|placing (this|your) order|clicking (continue|next|submit)),? you (also )?(agree|consent|accept|authori[sz]e)",
            r"\bleave (this )?(un)?checked to\b|\bopt(ing)? ?out of not\b|\bnot receiving (our|any|the)\b",
            r"\bi (do not|don'?t) (wish|want) to (unsubscribe|opt out|decline|cancel)\b",
        ],
        "dom_requires": [],
        "dom_support": [
            ("camouflaged", "==", True, 0.30, "small / low-contrast text"),
            ("checked", "==", True, 0.25, "pre-ticked box"),
            ("is_interactive", "==", True, 0.15, "interactive element"),
        ],
        "explain": "Confusing or double-negative wording can steer you into a choice you did not intend.",
    },
    "sneaking": {
        "name": "Sneaking", "weight": 0.95, "nlp_label": "sneaking",
        "regex": [
            r"\b(add|include|join|get|enrol+|subscribe( to)?|upgrade( to)?)\b.{0,50}\b(member(ship)?|subscription|premium|prime|plus|insurance|warranty|protection( plan)?|extended|care plan|donation|gift ?wrap(ping)?|priority (handling|delivery))\b",
            r"\bauto[- ]?renew(s|al|ing)?\b|\bautomatically (renews?|charged|billed|converts?)\b|\brenews? (every|each|automatically)\b|\btrial (converts|turns|becomes)\b",
            r"\b(convenience|handling|processing|service|platform|packaging|booking|admin|surge) (fees?|charges?)\b",
            r"\b(additional|extra|other) (fees?|charges?) (may )?(apply|applicable|will apply)\b|\bplus (applicable )?(taxes|fees|charges)\b",
        ],
        "dom_requires": [],
        "dom_support": [
            ("checked", "==", True, 0.45, "already ticked for you"),
            ("camouflaged", "==", True, 0.35, "small / low-contrast text"),
            ("has_price", "==", True, 0.20, "mentions a price / cost"),
        ],
        "explain": "An extra cost, membership or add-on is slipped in (pre-selected or in easy-to-miss text).",
    },
    "preselection": {
        "name": "Preselection", "weight": 0.80, "nlp_label": None, "regex_optional": True,
        "regex": [
            r"\b(add|include|yes|agree|consent|subscribe|newsletter|offers?|marketing|promotions?|share|donat\w+|insurance|protection|warranty|member(ship)?|gift|partner)\b",
        ],
        "exclude": [r"\b(remember me|keep me (signed|logged) in|stay (signed|logged) in|same as (billing|shipping)|billing address same)\b"],
        "dom_requires": [("checked", "==", True), ("is_checkable", "==", True)],
        "dom_support": [
            ("has_price", "==", True, 0.30, "mentions a price / cost"),
            ("camouflaged", "==", True, 0.30, "small / low-contrast text"),
        ],
        "explain": "An option that benefits the seller is already ticked for you before you made a choice.",
    },
    "drip_pricing": {
        "name": "Drip Pricing", "weight": 0.85, "nlp_label": "drip_pricing",
        "regex": [
            r"\b(added|applied|charged|shown|calculated|revealed|displayed|payable) (at|on|during|in) (the )?(final|last|payment|checkout|check-out|next)",
            r"\b(at|during|on) (the )?(checkout|check-out|final payment|payment (step|page)|last step)\b",
            r"\b(taxes|fees?|charges|shipping|delivery|handling)( and|,|&)? ?(taxes|fees?|charges)? ?(will be |are )?(added|applied|extra|extra at|shown|calculated|charged)\b",
            r"\b(excludes?|excluding|exclusive of) (all )?(taxes|fees|charges|convenience fee)\b",
            r"\bpay (only )?(\u20b9|rs\.?|\$)\s?\d+ (now|today),? .{0,30}(later|rest|remaining|balance)\b|\bplus fees\b|\+ ?(\u20b9|rs\.?|\$)\s?\d+ ?(fee|charge)s?\b",
        ],
        "dom_requires": [],
        "dom_support": [
            ("camouflaged", "==", True, 0.40, "tiny / low-contrast text"),
            ("has_price", "==", True, 0.20, "mentions a price / cost"),
            ("prominence", "<", 0.35, 0.20, "visually de-emphasised"),
        ],
        "explain": "Extra fees are revealed late or in hard-to-see text, so the real price is unclear upfront.",
    },
    "fake_discount": {
        "name": "Fake Discount", "weight": 0.80, "nlp_label": "fake_discount",
        "regex": [
            r"\b\d{1,2}(\.\d+)?\s?% ?(off|discount|savings?)\b",
            r"\b(save|flat|extra|upto|up to) \d{1,2}\s?%",
            r"\b(mrp|m\.r\.p|list price|original price|was|regular price)[:\s]*(\u20b9|rs\.?|\$|inr)\s?\d",
            r"\b(mega|big|biggest|grand|super|end of season|clearance|everyday|sitewide)\b.{0,20}\b(sale|deals?|discount)\b",
        ],
        "dom_requires": [],
        "dom_requires_any": [("discount_mismatch", "==", True), ("deep_strike", "==", True)],
        "dom_support": [
            ("discount_mismatch", "==", True, 0.60, "claimed % does not match the prices shown"),
            ("deep_strike", "==", True, 0.30, "struck-through reference price with a >=70% discount"),
            ("has_strike", "==", True, 0.15, "struck-through price"),
            ("prominence", ">=", 0.40, 0.10, "visually prominent"),
        ],
        "explain": "The advertised discount does not add up with the prices shown, or relies on a doubtful reference price.",
    },
    "obstruction": {
        "name": "Obstruction (Hard to Cancel)", "weight": 0.90, "nlp_label": "obstruction",
        "regex": [
            r"\bcancel(l)?(ation|ing)?\b.{0,80}\b(call|phone|contact|e-?mail|write|letter|post|mail|visit|branch|helpline|customer (care|service|support)|support (line|team|center)|business hours|weekdays?)\b",
            r"\b(call|phone|contact|write|email|visit).{0,60}\b(to )?(cancel|unsubscribe|deactivate|close your account|delete your account)\b",
            r"\bcancell?ation (may |will |can )?(take|requires?|needs?)\b",
            r"\b(cannot|can'?t|not possible to|unable to) (be )?(cancel(l)?ed?|unsubscribe)\b",
            r"\b(unsubscribe|cancel|deactivat\w+)\b.{0,60}\b(only|must|required|written|in person|by (post|phone|call|letter|mail))\b",
            r"\bnon[- ]?refundable\b|\bno (refunds?|cancell?ations?)\b|\bcancell?ation (is )?not available\b",
        ],
        "dom_requires": [],
        "dom_support": [
            ("camouflaged", "==", True, 0.35, "tiny / low-contrast text"),
            ("prominence", "<", 0.35, 0.25, "visually de-emphasised"),
            ("is_interactive", "==", True, 0.15, "clickable link"),
        ],
        "explain": "Cancelling or leaving looks deliberately harder than signing up (phone, post, long delays).",
    },
    "forced_action": {
        "name": "Forced Action", "weight": 0.95, "nlp_label": "forced_action",
        "regex": [
            r"\b(you )?(must|need to|have to|required to|should) (log ?in|sign ?(in|up)|register|create (an )?account|install|download|verify)\b",
            r"\b(log ?in|sign ?in|sign ?up|registration|account|login|app install(ation)?) (is )?(required|mandatory|compulsory)\b|\b(mandatory|compulsory) (registration|sign ?up|login|app)\b",
            r"\b(log ?in|sign ?in|sign ?up|register|create (an |your )?account|verify (your )?(mobile|phone|email|number)) (to|before|in order to) (continue|proceed|view|checkout|check ?out|buy|order|place|see|add|access|complete)\b",
            r"\b(please )?(log ?in|sign ?in) or (create|sign ?up|register)",
            r"\b(install|download|open|use|get) (in )?(the |our )?(mobile )?app (to|for|and|in order to) (continue|proceed|view|order|buy|complete|checkout|get|see|place|unlock)\b",
            r"\bcontinue (in|on|with) (the )?app\b|\b(available|valid|works?) only (in|on|via) (the )?(mobile )?app\b|\bapp[- ]only\b|\bopen (this )?(page )?in (the )?app\b",
        ],
        "dom_requires": [],
        "dom_support": [
            ("overlay_like", "==", True, 0.30, "blocking overlay / modal"),
            ("prominence", ">=", 0.40, 0.25, "visually prominent"),
            ("area_ratio", ">=", 0.15, 0.25, "covers a large part of the screen"),
        ],
        "explain": "You are told to sign up, log in or install an app before you can continue.",
    },
    "nagging": {
        "name": "Nagging", "weight": 0.55, "nlp_label": "nagging",
        "regex": [
            r"\b(subscribe|sign up|join).{0,40}\b(news ?letter|updates|offers|alerts|mailing list|emails?)\b",
            r"\b(allow|enable|turn on|accept) (push )?notifications?\b|\bnotifications?\b.{0,20}\b(allow|enable|turn on)\b",
            r"\bwait,? ?(!|,)? ?(don'?t|before) (go|leave|you)|\bbefore you (go|leave)\b|\bdon'?t (go|leave)\b",
            r"\b(download|get|install) (our |the )?(mobile )?app\b|\brate (us|our app|this app|your experience)\b",
            r"\b(enter|share) your (email|phone|mobile)\b.{0,40}\b(offer|deal|discount|%|exclusive|unlock)|\b(unlock|get) (an )?(extra )?\d+ ?% off (your )?(first|next)\b|\bjoin (our|the) (whatsapp|telegram|community)\b",
        ],
        "dom_requires": [("overlay_like", "==", True)],
        "dom_support": [
            ("z_index", ">=", 1000, 0.25, "sits above the page (high z-index)"),
            ("prominence", ">=", 0.40, 0.25, "visually prominent"),
            ("area_ratio", ">=", 0.05, 0.20, "large pop-up area"),
            ("overlay_like", "==", True, 0.30, "pop-up / banner / modal"),
        ],
        "explain": "A pop-up or banner interrupts you to subscribe, allow notifications or install an app.",
    },
    "visual_interference": {
        "name": "Visual Interference", "weight": 0.70, "nlp_label": None,
        "regex": [
            r"^\W*(skip|no,? thanks?|no,? i\b|not now|maybe later|decline|cancel|close|dismiss|remind me later|continue without|unsubscribe|opt[- ]?out|i don'?t|i do not|i'?ll)\b",
        ],
        "dom_requires": [("is_interactive", "==", True), ("text_len", "<=", 60)],
        "dom_requires_any": [("asym", ">=", 0.25), ("camouflaged", "==", True)],
        "dom_support": [
            ("asym", ">=", 0.25, 0.40, "far less prominent than the accept button"),
            ("tiny_font", "==", True, 0.25, "tiny font"),
            ("low_contrast", "==", True, 0.25, "low colour contrast"),
        ],
        "explain": "The option to say no is visually hidden or de-emphasised compared with the option the site wants.",
    },
}
# v1.1: optional extra rules (additive). Delete this block to return to the original 13 rules.
try:
    from nudge_trace_rules_extra import EXTRA_RULES
    RULES.update(EXTRA_RULES)
except ImportError:
    pass
_RX = {k: [re.compile(p, re.I) for p in v["regex"]] for k, v in RULES.items()}
_RX_EXCLUDE = {k: [re.compile(p, re.I) for p in v.get("exclude", [])] for k, v in RULES.items()}

# helper regexes (not rules) used when deriving DOM features
RX_TIMER = re.compile(r"\b\d{1,2}:\d{2}(:\d{2})?\b|\b(timer|countdown)\b", re.I)
RX_PRICE = re.compile(r"(?:\u20b9|rs\.?|inr|\$|usd|\u20ac|\u00a3)\s?([\d,]+(?:\.\d+)?)", re.I)
RX_PCT = re.compile(r"(\d{1,2}(?:\.\d+)?)\s*%\s*(?:off|discount|savings?)|(?:save|flat|extra)\s*(\d{1,2}(?:\.\d+)?)\s*%", re.I)
RX_ACCEPT = re.compile(r"\b(continue|add|yes|buy|pay|proceed|subscribe|accept|agree|join|get|upgrade|order|checkout|check out|sign up|allow)\b", re.I)
RX_OVERLAY_CUE = re.compile(r"(modal|popup|pop-up|dialog|overlay|banner|toast|snackbar|lightbox|drawer|interstitial)", re.I)
RX_CONTAINER_CUE = re.compile(r"(modal|popup|pop-up|dialog|overlay|banner|toast|snackbar|lightbox|offer|price|pricing|coupon|discount|countdown|timer|stock|badge|promo|cookie|consent|newsletter|notification|member|addon|add-on|deal|alert)", re.I)

PATTERN_ORDER = list(RULES.keys())


# ==========================================================================
# 2.  DATASET
# ==========================================================================
TRAIN_DATA = {
    "urgency": [
        "Hurry! Sale ends in 02:15:33", "Limited time offer - ends tonight at midnight",
        "Offer expires in 10 minutes, order now", "Last chance to grab this deal today only",
        "Act now before this price disappears", "Flash sale ends soon, don't miss out",
        "Deal of the day ends in 05:42:10", "Book within the next 15 minutes to keep this price",
        "Time is running out, complete your order now", "Today only: extra 20% off, buy now before it's too late",
        "Your cart is reserved for 09:59 minutes", "Hurry up, the offer is ending very soon",
        "Sale closes at midnight - shop now", "Price will go up in 3 hours, order immediately",
    ],
    "scarcity": [
        "Only 2 items left in stock!", "Only 1 room left at this price", "Hurry, just 3 left",
        "Few left - selling fast", "Low stock: order soon", "Almost sold out",
        "Only 4 seats left on this flight", "Limited stock available", "Last 2 pieces remaining",
        "Just 5 units left in stock", "Selling out fast, only a few remaining", "High demand: only 1 left",
        "Running out of stock quickly", "Only 3 tickets remaining at this price",
    ],
    "social_proof": [
        "37 people are viewing this right now", "128 bought this in the last 24 hours",
        "Someone in Mumbai just purchased this", "2,431 customers booked this today",
        "Trending now: 500+ people added this to cart", "15 others are looking at this hotel",
        "Best seller - 10,000 sold this week", "Rahul from Pune just bought this item",
        "89 people viewed this in the past hour", "Join 1 lakh happy customers who ordered today",
        "Popular choice: 76 people booked in the last 3 hours", "12 shoppers have this in their cart right now",
        "Over 5,000 sold in the last 7 days", "Priya just ordered this 2 minutes ago",
    ],
    "confirmshaming": [
        "No thanks, I don't want to save money", "No, I prefer paying full price", "I don't like discounts",
        "No thanks, I'll miss out on this deal", "Maybe later, I don't care about my health",
        "No, I hate saving money", "I'll stay unprotected", "No thanks, I'd rather pay more",
        "No, I don't want free delivery", "I don't want to be a smart shopper",
        "Nope, I like missing out on rewards", "No thanks, I don't want exclusive offers",
        "I'm fine with paying extra", "No, I don't want to look good",
    ],
    "misdirection": [
        "Uncheck this box if you do not want to not receive offers", "Untick to opt out of not receiving our emails",
        "Do not uncheck this box to stop receiving updates", "By continuing you agree to receive marketing messages",
        "Yes, I do not wish to unsubscribe from offers", "Check here if you don't want to miss out on not getting promotions",
        "Leave this unchecked to not opt out of partner offers",
        "By placing this order you also consent to share your data with partners",
        "Select no if you would not like to not be contacted", "I do not decline to receive newsletters",
        "Proceeding means you accept our offers and terms", "Click yes if you do not want to opt out",
    ],
    "sneaking": [
        "Yes, add ShopEase Plus membership for \u20b9499 per year", "Add travel insurance for \u20b9199 to my booking",
        "Include extended warranty plan for \u20b9899", "Join Prime membership, auto renews every year",
        "Free trial then \u20b9299 per month, auto-renews", "Add gift wrapping and priority handling to my order",
        "Donate \u20b910 to charity with this order", "Protection plan added to your cart",
        "Convenience fee and handling charges apply", "Additional charges may apply at checkout",
        "Processing fee \u20b949 included in total", "Service fee and packaging charges are added to the final amount",
        "Subscribe and save: monthly subscription will be charged automatically", "Platform fee of \u20b920 per order",
    ],
    "drip_pricing": [
        "Extra fees will be added at the final payment step", "Delivery charges and taxes added at checkout",
        "Price excludes convenience fee, shown at payment", "Shipping and handling fees will be applied at the last step",
        "Final price will include taxes and service charges at payment", "Starting at \u20b999 plus fees",
        "Pay only \u20b91 now, rest charged later", "Taxes and charges are calculated on the payment page",
        "Booking fee revealed at the final step", "Price shown excludes all taxes and charges",
        "Additional delivery fee will be added when you pay", "Convenience fee \u20b9149 will be added at the final payment step",
        "Fees are shown only at checkout",
    ],
    "fake_discount": [
        "MRP \u20b99,999 now \u20b91,999 80% off", "Mega sale: flat 70% off on all items", "Was \u20b94,999 now \u20b91,999",
        "Up to 90% off, price inclusive of limited deal", "Special price \u20b9499 (MRP \u20b92,999) save 83%",
        "Original price \u20b97,999 deal price \u20b9999", "Big billion discount: 75% off today",
        "Everything 60% off every day", "\u20b93,999 \u20b91,299 68% OFF", "Clearance sale: save 85% on mrp",
        "List price \u20b96,000, you pay \u20b9899", "Grand sale 90% discount on all products", "Extra 50% off on already reduced prices",
    ],
    "obstruction": [
        "To cancel your membership, call our support line during business hours", "Cancellation requests must be sent by post",
        "Please contact customer care to cancel, takes 30 days", "Cancel subscription: visit our nearest branch with ID proof",
        "You can only cancel by sending a written letter", "To unsubscribe, call us between 10 AM and 12 PM on weekdays",
        "Cancellation may take 7 to 10 working days", "Non-refundable. No cancellation allowed after booking",
        "Email support with your reason to request account deletion", "To delete your account, write to our grievance officer",
        "Are you sure you want to cancel? You will lose all your benefits", "Cancel by calling the helpline, online cancellation not available",
        "Deactivate account: contact support team to proceed", "Membership cannot be cancelled online",
    ],
    "forced_action": [
        "Please log in or create an account to continue", "You must install the app to complete this order",
        "Sign up is required to view prices", "Download our app to continue shopping", "Create an account to checkout",
        "Login required to proceed to payment", "Continue in app for the best experience",
        "This offer is available only in the app", "Register to view full product details",
        "You need to sign in before you can add items to cart", "Verify your mobile number to continue",
        "App-only deal: open in app to buy", "Mandatory registration to place your order",
        "Enter your phone number to proceed, required",
    ],
    "nagging": [
        "Subscribe to our newsletter for 10% off", "Allow notifications to get the latest offers",
        "Wait! Don't go. Get 15% off your first order", "Download our app and get extra cashback",
        "Enter your email to unlock exclusive deals", "Turn on push notifications", "Rate our app now",
        "Don't miss out on our newsletter", "Join our WhatsApp community for offers",
        "Sign up for alerts and never miss a sale", "Get the app for faster checkout",
        "Follow us on social media for rewards", "Enable notifications to stay updated",
        "Before you leave, subscribe for exclusive offers",
    ],
    "none": [
        "Add to cart", "Free delivery on orders above \u20b9499", "7-day easy returns",
        "Premium wireless headphones with noise cancellation", "Email address", "Order summary", "Subtotal",
        "Secure payments by UPI and cards", "Your order will be delivered by Thursday", "Customer reviews",
        "Size guide", "Search for products", "Track your order", "Terms and conditions", "Privacy policy",
        "Contact us", "Cash on delivery available", "Select your delivery address", "Home", "Men's clothing",
        "Apply coupon code", "Price inclusive of all taxes", "Sold by Retail Pvt Ltd", "Colour: Black", "Quantity",
        "Remember my email address", "Continue shopping", "View cart", "Proceed to payment", "Write a review",
        "Add to wishlist", "Wireless charging pad with fast charging", "4.5 out of 5 stars", "Compare products",
        "Sign out", "Return policy", "Frequently asked questions", "Choose your payment method",
        "Estimated delivery 3-5 days", "Item added to cart", "Log in", "My account", "Sign in to your account",
        "Create account", "Save my details for faster checkout next time", "Free delivery by Thursday",
        "Colour: Midnight Black Qty 1", "Home Categories Deals My Account Cart", "Continue to Payment",
    ],
}

TEST_DATA = {
    "urgency": ["Grab it now! Deal expires in 00:45:12", "Final hours - sale ending tonight", "Don't wait, this offer won't last long"],
    "scarcity": ["Only 6 pieces remaining", "Hurry! Just 2 rooms available at this rate", "Stock is running low"],
    "social_proof": ["54 people are watching this product right now", "300 customers purchased this today", "Amit from Delhi just booked this room"],
    "confirmshaming": ["No thanks, I enjoy paying more", "No, I don't want to protect my order", "I'd rather not save today"],
    "misdirection": ["Uncheck to not stop receiving our promotional emails", "Do not untick this box if you don't want to miss partner offers", "By clicking continue, you agree to be added to our mailing list"],
    "sneaking": ["Add premium support plan for \u20b9399 per year", "Trial converts to a paid subscription automatically after 7 days", "Service charges and booking fee extra"],
    "drip_pricing": ["Taxes and additional fees are shown on the payment page", "Surge and platform fee added when you pay", "Pay \u20b90 today, delivery fee charged at final step"],
    "fake_discount": ["Original price \u20b912,000 now just \u20b91,499 - 88% savings", "Sitewide 60% off every day", "Was \u20b92,499 now \u20b9799"],
    "obstruction": ["To close your account please phone our support center", "Cancelling a booking requires a written request", "Unsubscribe is only possible by calling customer service"],
    "forced_action": ["You need to log in to see the price", "Open the app to place this order", "Sign in is mandatory to continue checkout"],
    "nagging": ["Get notified about our latest deals, allow notifications", "Wait, subscribe to get 10% off before leaving", "Install our app for better experience"],
    "none": ["Choose a delivery slot", "Add to bag", "Customer ratings and reviews", "Free shipping above \u20b9999", "Select size",
             "Return within 15 days", "Pay with UPI", "My orders", "Product description", "Share this product"],
}

SAMPLE_GROUND_TRUTH = [
    ("flash sale ends", "fake_urgency"),
    ("only 2 items left", "fake_scarcity"),
    ("people are viewing", "fake_social_proof"),
    ("70% off", "fake_discount"),
    ("plus membership", "sneaking"),
    ("plus membership", "preselection"),
    ("convenience fee", "drip_pricing"),
    ("convenience fee", "sneaking"),
    ("cancel your plus membership", "obstruction"),
    ("log in or create an account", "forced_action"),
    ("don't want to save money", "confirmshaming"),
    ("don't want to save money", "visual_interference"),
    ("subscribe to our newsletter", "nagging"),
]


# ==========================================================================
# 3.  NLP
# ==========================================================================
STOP_WORDS = set("""a an the and or of to in on at for with this that these those it its be been being is are
were by as from so than then there here has have had your our also""".split())


def preprocess_text(text):
    t = (text or "").lower().replace("\u2019", "'").replace("\u2018", "'")
    t = re.sub(r"\d{1,2}:\d{2}(:\d{2})?", " timerval ", t)
    t = re.sub(r"(\u20b9|rs\.?|inr|\$|\u20ac|\u00a3)\s?[\d,\.]+", " moneyval ", t)
    t = re.sub(r"\d[\d,\.]*\s*%", " pctval ", t)
    t = re.sub(r"\d[\d,\.]*", " numval ", t)
    t = t.replace("'", "")
    return t


def tokenize(text):
    toks = re.findall(r"[a-z]+", preprocess_text(text))
    return [w for w in toks if w not in STOP_WORDS]


class DarkTextModel:
    def __init__(self, kind="lr"):
        self.kind = kind
        self.vec = TfidfVectorizer(tokenizer=tokenize, lowercase=False, token_pattern=None,
                                   ngram_range=(1, 2), sublinear_tf=True, min_df=1)
        if kind == "nb":
            self.clf = MultinomialNB(alpha=0.2)
        else:
            self.clf = LogisticRegression(C=20.0, max_iter=2000, class_weight="balanced")

    def fit(self, texts, labels):
        X = self.vec.fit_transform(texts)
        self.clf.fit(X, labels)
        self.classes_ = list(self.clf.classes_)
        self.vocab_ = np.array(self.vec.get_feature_names_out())
        return self

    def predict_proba(self, texts):
        X = self.vec.transform(texts)
        return self.clf.predict_proba(X), X

    def predict(self, texts):
        return list(self.clf.predict(self.vec.transform(texts)))

    def top_terms(self, x_row, class_idx, k=3):
        row = x_row.tocoo()
        if self.kind == "nb":
            w = self.clf.feature_log_prob_[class_idx] - self.clf.feature_log_prob_.mean(axis=0)
        else:
            w = self.clf.coef_[class_idx]
        contrib = [(float(v * w[j]), self.vocab_[j]) for j, v in zip(row.col, row.data)]
        contrib = [c for c in contrib if c[0] > 0]
        contrib.sort(reverse=True)
        return [t for _, t in contrib[:k]]


def train_model(kind="lr"):
    texts, labels = [], []
    for lab, items in TRAIN_DATA.items():
        for t in items:
            texts.append(t)
            labels.append(lab)
    return DarkTextModel(kind).fit(texts, labels)


def extract_nlp_features(texts, model):
    if not texts:
        return []
    proba, X = model.predict_proba(texts)
    classes = model.classes_
    none_idx = classes.index("none")
    out = []
    for i, t in enumerate(texts):
        p = {c: float(proba[i][j]) for j, c in enumerate(classes)}
        dark_only = {c: v for c, v in p.items() if c != "none"}
        top = max(dark_only, key=dark_only.get)
        out.append({
            "tokens": tokenize(t), "probs": p, "top_label": top, "top_prob": dark_only[top],
            "p_dark": 1.0 - float(proba[i][none_idx]), "_row": X[i], "_model": model,
        })
    return out


def nlp_terms(nlp, label, k=3):
    model = nlp["_model"]
    return model.top_terms(nlp["_row"], model.classes_.index(label), k)


# ==========================================================================
# 4.  DOM FEATURES
# ==========================================================================
EXTRACT_JS = r"""
() => {
  const MAX_TEXT = 300, MAX_CANDS = %MAX_CANDS%;
  const t0 = performance.now();
  const SKIP = new Set(['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','SVG','PATH','META','LINK','HEAD','BR','HR','IFRAME','CANVAS','VIDEO','AUDIO','OPTION','HTML','BODY','IMG','PICTURE','SOURCE']);
  const INTERACTIVE = new Set(['A','BUTTON','INPUT','SELECT','TEXTAREA','SUMMARY']);
  const LEAF = new Set(['P','SPAN','LI','H1','H2','H3','H4','H5','H6','STRONG','B','EM','I','SMALL','TD','TH','LEGEND','FIGCAPTION','DT','DD','S','DEL','MARK','U','FONT','LABEL']);
  const CONTAINER = new Set(['DIV','SECTION','ASIDE','DIALOG','FORM','HEADER','FOOTER','NAV','ARTICLE','MAIN','UL','OL','TABLE','TR','TBODY','FIELDSET']);
  const OVERLAY_CUE = /(modal|popup|pop-up|dialog|overlay|banner|toast|snackbar|lightbox|drawer|interstitial)/i;
  const CONTAINER_CUE = /(modal|popup|pop-up|dialog|overlay|banner|toast|snackbar|lightbox|offer|price|pricing|coupon|discount|countdown|timer|stock|badge|promo|cookie|consent|newsletter|notification|member|addon|add-on|deal|alert)/i;
  const vw = innerWidth, vh = innerHeight;
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const els = [], out = [], pids = new Map();
  const ovCache = new WeakMap();
  const isOurs = el => !!(el.closest && el.closest('#nudge-trace-popup, #nudge-trace-report'));

  function inOverlay(el) {
    let cur = el, depth = 0, chain = [];
    while (cur && cur.nodeType === 1 && cur !== document.body && depth < 9) {
      if (ovCache.has(cur)) { var r = ovCache.get(cur); chain.forEach(c => ovCache.set(c, r)); return r; }
      chain.push(cur);
      const cs = getComputedStyle(cur);
      const z = parseInt(cs.zIndex, 10);
      const role = (cur.getAttribute('role') || '').toLowerCase();
      const hint = ((cur.id || '') + ' ' + (typeof cur.className === 'string' ? cur.className : '')).slice(0, 160);
      if (cs.position === 'fixed' || (cs.position === 'sticky' && z > 0) ||
          role === 'dialog' || role === 'alertdialog' || cur.getAttribute('aria-modal') === 'true' ||
          cur.tagName === 'DIALOG' || OVERLAY_CUE.test(hint)) {
        chain.forEach(c => ovCache.set(c, true)); return true;
      }
      cur = cur.parentElement; depth++;
    }
    chain.forEach(c => ovCache.set(c, false)); return false;
  }
  function bgOf(el) {
    let cur = el, n = 0;
    while (cur && n < 8) {
      const b = getComputedStyle(cur).backgroundColor;
      const m = b && b.match(/rgba?\(([^)]+)\)/);
      if (m) { const p = m[1].split(',').map(Number); if (p.length < 4 || p[3] > 0.5) return b; }
      cur = cur.parentElement; n++;
    }
    return 'rgb(255, 255, 255)';
  }
  function effOpacity(el) {
    let o = 1, cur = el, n = 0;
    while (cur && n < 6) { o *= parseFloat(getComputedStyle(cur).opacity || '1'); cur = cur.parentElement; n++; }
    return o;
  }
  function labelText(el) {
    let t = '';
    if (el.labels && el.labels.length) t = [...el.labels].map(l => l.textContent).join(' ');
    if (!t) { const nx = el.nextElementSibling; if (nx && nx.tagName === 'LABEL') t = nx.textContent;
              else if (el.nextSibling && el.nextSibling.nodeType === 3) t = el.nextSibling.textContent; }
    if (!t && el.parentElement) t = el.parentElement.textContent;
    if (!t) t = el.getAttribute('aria-label') || '';
    return clean(t);
  }
  function hasDirectText(el) {
    for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim().length > 1) return true;
    return false;
  }

  const all = document.body ? document.body.getElementsByTagName('*') : [];
  for (let i = 0; i < all.length && out.length < MAX_CANDS; i++) {
    const el = all[i], tag = el.tagName;
    if (SKIP.has(tag) || tag.indexOf('-') > -1 && !el.shadowRoot && false) continue;
    if (isOurs(el)) continue;
    const isInt = INTERACTIVE.has(tag) || el.getAttribute('role') === 'button' || el.hasAttribute('onclick');
    const isLeaf = LEAF.has(tag), isCont = CONTAINER.has(tag);
    if (!isInt && !isLeaf && !isCont) continue;
    const hint = ((el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '')).slice(0, 160);
    const role = (el.getAttribute('role') || '').toLowerCase();
    const cue = CONTAINER_CUE.test(hint) || role === 'dialog' || role === 'alertdialog' || el.getAttribute('aria-modal') === 'true';
    if (isCont && !isInt && !cue && !hasDirectText(el)) continue;
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (tag === 'INPUT' && (type === 'hidden' || type === 'password' && false)) continue;
    const isCheck = tag === 'INPUT' && (type === 'checkbox' || type === 'radio');
    if (tag === 'LABEL' && (el.control && (el.control.type === 'checkbox' || el.control.type === 'radio') ||
        el.querySelector('input[type=checkbox],input[type=radio]'))) continue;
    if (!isInt && el.parentElement && el.parentElement.closest('a,button,[role=button],label,summary')) continue;

    let text;
    if (isCheck) text = labelText(el);
    else if (tag === 'INPUT' || tag === 'TEXTAREA') text = clean(el.value && type !== 'password' ? el.value : (el.placeholder || el.getAttribute('aria-label') || ''));
    else if (tag === 'SELECT') text = clean(el.getAttribute('aria-label') || '');
    else text = clean(el.textContent);
    if (!text || text.length < 2 || text.length > MAX_TEXT) continue;

    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 && r.height < 1 && !isCheck) continue;

    if (!isInt && !cue) {
      let dup = false;
      for (const ch of el.children) {
        if (SKIP.has(ch.tagName)) continue;
        if ((ch.textContent || '').trim().length >= 0.8 * text.length) { dup = true; break; }
      }
      if (dup) continue;
    }
    const par = el.parentElement;
    if (!pids.has(par)) pids.set(par, pids.size + 1);
    let depth = 0; for (let c = el; c && c !== document.body; c = c.parentElement) depth++;
    const fs = parseFloat(cs.fontSize) || 16;
    const idx = els.length; els.push(el);
    out.push({
      idx: idx, tag: tag.toLowerCase(), text: text, depth: depth, pid: pids.get(par),
      x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height, vw: vw, vh: vh,
      font_px: fs, font_weight: parseInt(cs.fontWeight, 10) || (cs.fontWeight === 'bold' ? 700 : 400),
      color: cs.color, bg: bgOf(el), opacity: effOpacity(el), position: cs.position,
      z_index: parseInt(cs.zIndex, 10) || 0, checked: isCheck ? !!el.checked : false,
      input_type: type, aria_label: el.getAttribute('aria-label') || '', role: role,
      interactive: isInt, in_overlay: inOverlay(el), cue_hint: hint.toLowerCase(),
      has_strike: !!(el.querySelector && el.querySelector('s,del,strike')) || /line-through/.test(cs.textDecorationLine || cs.textDecoration || '') ||
                  ['S','DEL','STRIKE'].includes(tag),
      selected: !!(el.matches && el.matches('[aria-selected=true],[aria-checked=true],[aria-current=true],:checked,.selected,.active,.is-selected')),
      offscreen: (r.right < 0 || r.bottom < 0 || r.left > document.documentElement.scrollWidth + 50),
    });
  }
  window.__ntEls = els;
  return { records: out, title: document.title || '', body_len: (document.body ? document.body.innerText.length : 0),
           ms: Math.round(performance.now() - t0), vw: vw, vh: vh };
}
""".replace("%MAX_CANDS%", str(MAX_CANDIDATES))

SELECTOR_JS = r"""
(idxs) => {
  const ok = c => /^[A-Za-z_][\w-]*$/.test(c);
  const seg = el => {
    let s = el.tagName.toLowerCase();
    const cls = [...el.classList].filter(ok).slice(0, 2);
    if (cls.length) s += '.' + cls.join('.');
    const p = el.parentElement;
    if (p) { const same = [...p.children].filter(c => c.tagName === el.tagName);
             if (same.length > 1) s += ':nth-of-type(' + (same.filter(c => c.tagName === el.tagName).indexOf(el) + 1) + ')'; }
    return s;
  };
  const uniq = (sel, el) => { try { const f = document.querySelectorAll(sel); return f.length === 1 && f[0] === el; } catch (e) { return false; } };
  const build = el => {
    if (el.id && /^[A-Za-z][\w-]*$/.test(el.id) && uniq('#' + el.id, el)) return '#' + el.id;
    let parts = [seg(el)], cur = el.parentElement;
    while (cur && cur !== document.documentElement) {
      if (uniq(parts.join(' > '), el)) return parts.join(' > ');
      if (cur.id && /^[A-Za-z][\w-]*$/.test(cur.id) && uniq('#' + cur.id, cur)) { parts.unshift('#' + cur.id); return parts.join(' > '); }
      parts.unshift(seg(cur)); cur = cur.parentElement;
    }
    return parts.join(' > ');
  };
  const res = {};
  for (const i of idxs) { const el = (window.__ntEls || [])[i]; if (el && el.isConnected) { try { res[i] = build(el); } catch (e) { res[i] = ''; } } }
  return res;
}
"""


class LivePage:
    def __init__(self, page):
        self.page = page
        self.meta = {}

    def extract(self):
        data = self.page.evaluate(EXTRACT_JS)
        self.meta = {k: v for k, v in data.items() if k != "records"}
        return data["records"]

    def selectors(self, idxs):
        res = self.page.evaluate(SELECTOR_JS, list(idxs))
        return {int(k): v for k, v in res.items()}


# ---- Static backend: BeautifulSoup + CSS resolver ---------------------------
_NAMED = {"white": (255, 255, 255), "black": (0, 0, 0), "red": (255, 0, 0), "gray": (128, 128, 128),
          "grey": (128, 128, 128), "blue": (0, 0, 255), "green": (0, 128, 0), "orange": (255, 165, 0),
          "yellow": (255, 255, 0), "silver": (192, 192, 192), "darkred": (139, 0, 0), "crimson": (220, 20, 60),
          "navy": (0, 0, 128), "lightgray": (211, 211, 211), "lightgrey": (211, 211, 211), "darkgray": (169, 169, 169),
          "darkgrey": (169, 169, 169), "maroon": (128, 0, 0), "purple": (128, 0, 128), "teal": (0, 128, 128)}


def parse_color(s):
    if not s:
        return None
    s = s.strip().lower()
    if s in ("transparent", "none", "inherit", "initial", "currentcolor"):
        return None
    m = re.match(r"rgba?\(([^)]+)\)", s)
    if m:
        p = [x.strip() for x in re.split(r"[,/ ]+", m.group(1).strip()) if x.strip()]
        try:
            vals = [float(x.rstrip("%")) for x in p]
            return (vals[0], vals[1], vals[2], vals[3] if len(vals) > 3 else 1.0)
        except Exception:
            return None
    m = re.match(r"#([0-9a-f]{3,8})$", s)
    if m:
        h = m.group(1)
        if len(h) in (3, 4):
            h = "".join(c * 2 for c in h)
        try:
            a = int(h[6:8], 16) / 255 if len(h) == 8 else 1.0
            return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)
        except Exception:
            return None
    if s in _NAMED:
        r, g, b = _NAMED[s]
        return (r, g, b, 1.0)
    return None


def _strip_at_blocks(css):
    out, i, n = [], 0, len(css)
    while i < n:
        if css[i] == "@":
            j = css.find("{", i)
            sc = css.find(";", i)
            if j == -1 or (sc != -1 and sc < j):
                i = (sc + 1) if sc != -1 else n
                continue
            depth, k = 1, j + 1
            while k < n and depth:
                depth += (css[k] == "{") - (css[k] == "}")
                k += 1
            i = k
        else:
            out.append(css[i])
            i += 1
    return "".join(out)


def _parse_decls(block):
    d = {}
    for part in block.split(";"):
        if ":" in part:
            k, v = part.split(":", 1)
            d[k.strip().lower()] = v.strip()
    return d


def _specificity(sel):
    return (sel.count("#") * 100 + (sel.count(".") + sel.count("[")) * 10 +
            len(re.findall(r"(?:^|[\s>+~])[a-z][a-z0-9]*", sel.lower())))


_UA_FONT_EM = {"h1": 2.0, "h2": 1.5, "h3": 1.17, "h4": 1.0, "h5": 0.83, "h6": 0.67, "small": 0.83}
_UA_BOLD = {"b", "strong", "th", "h1", "h2", "h3", "h4", "h5", "h6"}


def _font_px(val, parent_px):
    val = (val or "").strip().lower()
    m = re.match(r"([\d.]+)\s*(px|em|rem|%|pt)?$", val)
    if m:
        n = float(m.group(1))
        u = m.group(2) or "px"
        return {"px": n, "em": n * parent_px, "rem": n * 16, "%": n / 100 * parent_px, "pt": n * 1.333}[u]
    return {"xx-small": 9, "x-small": 10, "small": 13, "medium": 16, "large": 18, "x-large": 24}.get(val, parent_px)


class StaticPage:
    def __init__(self, html_text):
        self.soup = BeautifulSoup(html_text, "lxml")
        self.els = []
        self.meta = {}

    def _collect_rules(self):
        css = "\n".join(s.get_text() for s in self.soup.find_all("style"))
        css = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
        css = _strip_at_blocks(css)
        by_el = defaultdict(list)
        order = 0
        for m in re.finditer(r"([^{}]+)\{([^{}]*)\}", css):
            decls = _parse_decls(m.group(2))
            for sel in m.group(1).split(","):
                sel = sel.strip()
                if not sel or re.search(r":(hover|focus|active|visited|before|after|checked|disabled)|::", sel):
                    continue
                try:
                    found = self.soup.select(sel)
                except Exception:
                    continue
                order += 1
                for el in found:
                    by_el[id(el)].append((_specificity(sel), order, decls))
        return by_el

    def _styles(self, by_el):
        styles = {}
        root = {"color": (0, 0, 0, 1.0), "font_px": 16.0, "weight": 400, "visibility": "visible",
                "opacity": 1.0, "bg": (255, 255, 255, 1.0), "strike": False}
        for el in self.soup.find_all(True):
            parent = styles.get(id(el.parent), root) if el.parent is not None else root
            merged = {}
            for _, _, d in sorted(by_el.get(id(el), []), key=lambda t: (t[0], t[1])):
                merged.update(d)
            merged.update(_parse_decls(el.get("style", "") or ""))
            name = el.name.lower()
            col = parse_color(merged.get("color", "")) or ((0, 0, 238, 1.0) if name == "a" else parent["color"])
            fpx = _font_px(merged["font-size"], parent["font_px"]) if "font-size" in merged else (
                parent["font_px"] * _UA_FONT_EM.get(name, 1.0) if name in _UA_FONT_EM else
                (13.33 if name in ("button", "input", "select", "textarea") else parent["font_px"]))
            w = merged.get("font-weight", "")
            weight = 700 if w in ("bold", "bolder") else (int(w) if w.isdigit() else (700 if name in _UA_BOLD else parent["weight"]))
            bgc = parse_color(merged.get("background-color", "")) or parse_color(
                (re.search(r"(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\)|\b[a-z]+\b)", merged.get("background", "")) or [None, ""])[1]
                if "gradient" not in merged.get("background", "") else "")
            own_bg = bgc if (bgc and bgc[3] > 0.5) else None
            op = float(merged.get("opacity", 1) or 1) * parent["opacity"] if re.match(r"^[\d.]+$", str(merged.get("opacity", "1"))) else parent["opacity"]
            display_none = (merged.get("display", "").strip() == "none" or el.has_attr("hidden") or
                            (name == "input" and el.get("type", "").lower() == "hidden"))
            deco = merged.get("text-decoration", "") + merged.get("text-decoration-line", "")
            styles[id(el)] = {
                "color": col, "font_px": fpx, "weight": weight, "display_none": display_none,
                "visibility": merged.get("visibility", parent["visibility"]), "opacity": op,
                "bg": own_bg or parent["bg"], "own_bg": own_bg,
                "position": merged.get("position", "static"), "z": int(merged["z-index"]) if re.match(r"^-?\d+$", merged.get("z-index", "")) else 0,
                "strike": ("line-through" in deco) or name in ("s", "del", "strike") or parent["strike"],
                "hide_chain": display_none or (styles.get(id(el.parent), {}).get("hide_chain", False) if el.parent is not None else False),
            }
        return styles

    def extract(self):
        t0 = time.time()
        for t in self.soup(["script", "noscript", "template"]):
            t.extract()
        body = self.soup.body or self.soup
        by_el = self._collect_rules()
        st = self._styles(by_el)
        SKIP = {"script", "style", "noscript", "template", "svg", "path", "meta", "link", "head", "br", "hr",
                "iframe", "canvas", "video", "audio", "option", "html", "body", "img", "picture", "source"}
        INTER = {"a", "button", "input", "select", "textarea", "summary"}
        LEAF = {"p", "span", "li", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "b", "em", "i", "small", "td", "th",
                "legend", "figcaption", "dt", "dd", "s", "del", "mark", "u", "font", "label"}
        CONT = {"div", "section", "aside", "dialog", "form", "header", "footer", "nav", "article", "main", "ul", "ol",
                "table", "tr", "tbody", "fieldset"}
        clean = lambda s: re.sub(r"\s+", " ", s or "").strip()
        pids, records = {}, []

        def overlay(el):
            cur, n = el, 0
            while cur is not None and getattr(cur, "name", None) and cur.name not in ("body", "html") and n < 9:
                s = st.get(id(cur), {})
                hint = (cur.get("id", "") or "") + " " + " ".join(cur.get("class", []) or [])
                if (s.get("position") == "fixed" or (s.get("position") == "sticky" and s.get("z", 0) > 0) or
                        (cur.get("role", "") or "").lower() in ("dialog", "alertdialog") or
                        cur.get("aria-modal") == "true" or cur.name == "dialog" or RX_OVERLAY_CUE.search(hint)):
                    return True
                cur, n = cur.parent, n + 1
            return False

        def label_text(el):
            t = ""
            if el.get("id"):
                lab = self.soup.find("label", attrs={"for": el.get("id")})
                t = lab.get_text(" ") if lab else ""
            if not t:
                nx = el.find_next_sibling()
                if nx is not None and nx.name == "label":
                    t = nx.get_text(" ")
                elif el.next_sibling is not None and isinstance(el.next_sibling, str):
                    t = str(el.next_sibling)
            if not t and el.parent is not None:
                t = el.parent.get_text(" ")
            return clean(t or el.get("aria-label", ""))

        for el in body.find_all(True):
            if len(records) >= MAX_CANDIDATES:
                break
            name = el.name.lower()
            if name in SKIP or el.get("id") in ("nudge-trace-popup", "nudge-trace-report"):
                continue
            s = st.get(id(el))
            if s is None or s["hide_chain"] or s["visibility"] in ("hidden", "collapse"):
                continue
            role = (el.get("role", "") or "").lower()
            is_int = name in INTER or role == "button" or el.has_attr("onclick")
            is_leaf, is_cont = name in LEAF, name in CONT
            if not (is_int or is_leaf or is_cont):
                continue
            hint = ((el.get("id", "") or "") + " " + " ".join(el.get("class", []) or []))[:160]
            cue = bool(RX_CONTAINER_CUE.search(hint)) or role in ("dialog", "alertdialog") or el.get("aria-modal") == "true"
            direct = any(isinstance(c, str) and len(c.strip()) > 1 for c in el.children)
            if is_cont and not is_int and not cue and not direct:
                continue
            itype = (el.get("type", "") or "").lower()
            is_check = name == "input" and itype in ("checkbox", "radio")
            if name == "input" and itype == "hidden":
                continue
            if name == "label" and (el.find("input", attrs={"type": ["checkbox", "radio"]}) is not None or
                                    (el.get("for") and self.soup.find("input", id=el.get("for"), attrs={"type": ["checkbox", "radio"]}))):
                continue
            if not is_int and el.parent is not None and el.parent.find_parent(["a", "button", "label", "summary"]) is not None:
                continue
            if el.parent is not None and getattr(el.parent, "name", "") in ("a", "button", "label", "summary") and not is_int:
                continue
            if is_check:
                text = label_text(el)
            elif name in ("input", "textarea"):
                text = clean(el.get("value", "") if itype != "password" else "") or clean(el.get("placeholder", "") or el.get("aria-label", ""))
            elif name == "select":
                text = clean(el.get("aria-label", ""))
            else:
                text = clean(el.get_text(" "))
            if not text or len(text) < 2 or len(text) > 300:
                continue
            if not is_int and not cue:
                if any(len(clean(ch.get_text(" "))) >= 0.8 * len(text) for ch in el.find_all(True, recursive=False)
                       if ch.name not in SKIP):
                    continue
            par = el.parent
            pids.setdefault(id(par), len(pids) + 1)
            depth = len([p for p in el.parents if p.name not in ("[document]", "html", "body")])
            fg = s["color"]
            idx = len(self.els)
            self.els.append(el)
            records.append({
                "idx": idx, "tag": name, "text": text, "depth": depth, "pid": pids[id(par)],
                "x": None, "y": None, "w": None, "h": None, "vw": None, "vh": None,
                "font_px": s["font_px"], "font_weight": s["weight"],
                "color": "rgba(%d,%d,%d,%s)" % (fg[0], fg[1], fg[2], fg[3]),
                "bg": "rgb(%d,%d,%d)" % tuple(int(c) for c in s["bg"][:3]),
                "opacity": s["opacity"], "position": s["position"], "z_index": s["z"], "checked": bool(is_check and el.has_attr("checked")),
                "input_type": itype, "aria_label": el.get("aria-label", "") or "", "role": role,
                "interactive": bool(is_int), "in_overlay": overlay(el), "cue_hint": hint.lower(),
                "has_strike": bool(s["strike"] or el.find(["s", "del", "strike"]) is not None),
                "offscreen": False,
            })
        title = self.soup.title.get_text() if self.soup.title else ""
        self.meta = {"title": title, "body_len": len(clean(body.get_text(" "))), "ms": int((time.time() - t0) * 1000),
                     "vw": None, "vh": None}
        return records

    def selectors(self, idxs):
        ok = re.compile(r"^[A-Za-z_][\w-]*$")

        def seg(el):
            s = el.name
            cls = [c for c in (el.get("class", []) or []) if ok.match(c)][:2]
            if cls:
                s += "." + ".".join(cls)
            p = el.parent
            if p is not None:
                same = [c for c in p.find_all(True, recursive=False) if c.name == el.name]
                if len(same) > 1:
                    s += ":nth-of-type(%d)" % (same.index(el) + 1)
            return s

        def uniq(sel, el):
            try:
                f = self.soup.select(sel)
                return len(f) == 1 and f[0] is el
            except Exception:
                return False

        out = {}
        for i in idxs:
            el = self.els[i]
            eid = el.get("id", "")
            if eid and re.match(r"^[A-Za-z][\w-]*$", eid) and uniq("#" + eid, el):
                out[i] = "#" + eid
                continue
            parts, cur, res = [seg(el)], el.parent, None
            while cur is not None and getattr(cur, "name", None) not in (None, "[document]", "html"):
                if uniq(" > ".join(parts), el):
                    res = " > ".join(parts)
                    break
                cid = cur.get("id", "")
                if cid and re.match(r"^[A-Za-z][\w-]*$", cid) and uniq("#" + cid, cur):
                    parts.insert(0, "#" + cid)
                    res = " > ".join(parts)
                    break
                parts.insert(0, seg(cur))
                cur = cur.parent
            out[i] = res or " > ".join(parts)
        return out


# ---- Derived DOM features (shared by both backends) -------------------------
def _luminance(c):
    def ch(v):
        v = v / 255.0
        return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4
    return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2])


def contrast_ratio(fg, bg):
    fg = fg or (0, 0, 0, 1.0)
    bg = bg or (255, 255, 255, 1.0)
    a = fg[3] if len(fg) > 3 else 1.0
    mixed = tuple(fg[i] * a + bg[i] * (1 - a) for i in range(3))
    l1, l2 = _luminance(mixed), _luminance(bg)
    hi, lo = max(l1, l2), min(l1, l2)
    return (hi + 0.05) / (lo + 0.05)


def enrich_dom(r):
    fg, bg = parse_color(r["color"]), parse_color(r["bg"]) or (255, 255, 255, 1.0)
    text = r["text"]
    r["contrast"] = round(contrast_ratio(fg, bg), 2)
    r["bold"] = r["font_weight"] >= 600
    r["tiny_font"] = r["font_px"] < 11
    r["low_contrast"] = r["contrast"] < 3.0
    r["faint"] = r["opacity"] < 0.6
    r["hidden_like"] = bool(r["opacity"] < 0.05 or r["font_px"] <= 2 or r.get("offscreen"))
    r["camouflaged"] = bool(r["tiny_font"] or r["low_contrast"] or r["faint"])
    warm = bool(fg and ((fg[0] > 170 and fg[1] < 120 and fg[2] < 120) or (fg[0] > 200 and 80 < fg[1] < 180 and fg[2] < 90)))
    bgw = bool(bg and ((bg[0] > 200 and bg[1] < 120 and bg[2] < 120) or (bg[0] > 240 and 150 < bg[1] < 220 and bg[2] < 190 and bg[0] - bg[2] > 60)))
    r["warm_color"] = bool(warm or bgw)
    r["is_interactive"] = bool(r["interactive"])
    r["is_checkable"] = r["input_type"] in ("checkbox", "radio")
    r["overlay_like"] = bool(r["in_overlay"])
    r["text_len"] = len(text)
    r["has_timer"] = bool(RX_TIMER.search(text) or RX_TIMER.search(r.get("cue_hint", "")))
    if _INDIA is not None:                      # v1.5: Indian formats, GST-safe, variant-aware arithmetic (nudge_trace_india.py)
        dc = _INDIA.discount_check(text)
        r["has_price"] = dc["has_price"]
        claimed, actual, mismatch = dc["claimed"], dc["actual"], dc["mismatch"]
    else:
        prices = [float(p.replace(",", "")) for p in RX_PRICE.findall(text) if p.replace(",", "").replace(".", "", 1).isdigit()]
        r["has_price"] = bool(prices)
        pm = RX_PCT.search(text)
        claimed = float(pm.group(1) or pm.group(2)) if pm else None
        mismatch, actual = False, None
        if claimed and len(prices) >= 2 and not re.search(r"\bup ?to\b", text, re.I):
            hi, lo = max(prices), min(prices)
            if hi > 0 and hi != lo:
                actual = (hi - lo) / hi * 100
                mismatch = abs(actual - claimed) > 5
    r["claimed_pct"], r["actual_pct"] = claimed, actual
    r["discount_mismatch"] = bool(mismatch)
    r["deep_strike"] = bool(r["has_strike"] and claimed and claimed >= 70)
    if r["w"] is not None and r["vw"]:
        r["area_ratio"] = (r["w"] * r["h"]) / float(r["vw"] * r["vh"])
    else:
        r["area_ratio"] = None
    parts = []
    if r["area_ratio"] is not None:
        parts.append((0.25, min(1.0, (r["area_ratio"] ** 0.5) * 2.2)))
        parts.append((0.10, max(0.0, 1.0 - r["y"] / float(r["vh"] * 2))))
    parts += [(0.20, max(0.0, min(1.0, (r["font_px"] - 10) / 14.0))), (0.10, 1.0 if r["bold"] else 0.0),
              (0.15, min(1.0, r["contrast"] / 10.0)), (0.10, 1.0 if r["warm_color"] else 0.0),
              (0.10, 1.0 if r["overlay_like"] else 0.0)]
    tw = sum(w for w, _ in parts)
    r["prominence"] = round(sum(w * v for w, v in parts) / tw * (0.4 + 0.6 * min(1.0, r["opacity"] * 1.2)), 3)
    r["asym"] = 0.0
    return r


def compute_asymmetry(records):
    groups = defaultdict(list)
    for r in records:
        if r["is_interactive"]:
            groups[r["pid"]].append(r)
    dec = RULES["visual_interference"]["regex"][0]
    rx_dec = re.compile(dec, re.I)
    for g in groups.values():
        if len(g) < 2:
            continue
        for r in g:
            if rx_dec.search(r["text"]) or RX_ACCEPT.search(r["text"]) is None:
                others = [o for o in g if o is not r and RX_ACCEPT.search(o["text"]) and not rx_dec.search(o["text"])]
                if others and rx_dec.search(r["text"]):
                    r["asym"] = round(max(0.0, max(o["prominence"] for o in others) - r["prominence"]), 3)


def extract_dom_features(source):
    records = [enrich_dom(r) for r in source.extract()]
    if _INDIA is not None:
        _INDIA.apply_variant_context(records)
    compute_asymmetry(records)
    return records


# ==========================================================================
# 5.  FUSION + CLASSIFICATION
# ==========================================================================
_DOM_VECTOR_FIELDS = ["depth", "font_px", "bold", "contrast", "opacity", "hidden_like", "tiny_font", "low_contrast",
                      "prominence", "checked", "is_interactive", "overlay_like", "asym", "has_timer", "has_strike",
                      "discount_mismatch", "has_price", "text_len"]


def fuse_features(dom, nlp):
    dom_vec = [float(dom.get(f) or 0) for f in _DOM_VECTOR_FIELDS]
    classes = sorted(nlp["probs"])
    nlp_vec = [nlp["probs"][c] for c in classes]
    fused = dict(dom)
    fused["nlp"] = nlp
    fused["vector"] = dom_vec + nlp_vec + [nlp["p_dark"]]
    fused["vector_names"] = _DOM_VECTOR_FIELDS + ["p_" + c for c in classes] + ["p_dark"]
    return fused


_OPS = {"==": lambda a, b: a == b, "!=": lambda a, b: a != b, ">=": lambda a, b: a is not None and a >= b,
        "<=": lambda a, b: a is not None and a <= b, ">": lambda a, b: a is not None and a > b,
        "<": lambda a, b: a is not None and a < b}


def _check(f, cond):
    feat, op, val = cond[0], cond[1], cond[2]
    return _OPS[op](f.get(feat), val)


def _fmt(f, feat):
    v = f.get(feat)
    if isinstance(v, float):
        return "%s=%.2f" % (feat, v)
    return "%s=%s" % (feat, v)


def rule_engine(f):
    results = {}
    text = f["text"]
    for key, rule in RULES.items():
        if any(x.search(text) for x in _RX_EXCLUDE[key]):
            continue
        if not all(_check(f, c) for c in rule["dom_requires"]):
            continue
        any_conds = rule.get("dom_requires_any")
        if any_conds and not any(_check(f, c) for c in any_conds):
            continue
        hits = []
        for rx in _RX[key]:
            m = rx.search(text)
            if m:
                hits.append(m.group(0).strip())
        if not hits and not rule.get("regex_optional"):
            continue
        dom_hits = [(c[4], _fmt(f, c[0])) for c in rule["dom_support"] if _check(f, c)]
        dom_score = min(1.0, sum(c[3] for c in rule["dom_support"] if _check(f, c)))
        if rule.get("regex_optional"):
            score = min(0.9, 0.55 + 0.10 * len(hits))
        else:
            score = min(0.95, 0.60 + 0.12 * (len(hits) - 1))
        req = [("required condition met", _fmt(f, c[0])) for c in rule["dom_requires"] + list(rule.get("dom_requires_any") or [])
               if _check(f, c) and c[0] not in ("text_len",)]
        results[key] = {"score": score, "dom_score": dom_score, "regex_hits": hits, "dom_hits": req[:2] + dom_hits}
    return results


def classify(f, rule_results):
    cands = []
    nlp = f["nlp"]
    keys = set(rule_results)
    for key, rule in RULES.items():
        lab = rule["nlp_label"]
        if key not in keys and lab and nlp["probs"].get(lab, 0) >= 0.60 and not rule["dom_requires"] \
                and not rule.get("dom_requires_any") and not any(x.search(f["text"]) for x in _RX_EXCLUDE[key]):
            keys.add(key)
            rule_results[key] = {"score": 0.0, "dom_score": min(1.0, sum(c[3] for c in rule["dom_support"] if _check(f, c))),
                                 "regex_hits": [], "dom_hits": [(c[4], _fmt(f, c[0])) for c in rule["dom_support"] if _check(f, c)]}
    for key in keys:
        rule, rr = RULES[key], rule_results[key]
        lab = rule["nlp_label"]
        p = nlp["probs"].get(lab, 0.0) if lab else 0.0
        r, d = rr["score"], rr["dom_score"]
        if lab is None:
            conf = 0.70 * r + 0.30 * d
        elif r > 0:
            conf = 0.45 * r + 0.30 * p + 0.25 * d + (0.10 if (r >= 0.55 and p >= 0.50) else 0.0)
        else:
            conf = min(0.70, 0.65 * p + 0.25 * d)
        conf = min(0.98, conf)
        if conf < CONF_THRESHOLD:
            continue
        evidence = []
        for h in rr["regex_hits"][:3]:
            evidence.append("text match: \u201c%s\u201d" % h)
        if lab and p >= 0.30:
            terms = nlp_terms(nlp, lab)
            evidence.append("NLP: classified as '%s' (P=%.2f)%s" % (lab, p, "; key terms: " + ", ".join(terms) if terms else ""))
        if rr["dom_hits"]:
            evidence.append("DOM: " + "; ".join("%s (%s)" % (d_[0], d_[1]) for d_ in rr["dom_hits"][:4]))
        if key == "fake_discount" and f.get("actual_pct") is not None:
            evidence.append("arithmetic: claims %.0f%% off but prices shown give %.0f%%" % (f["claimed_pct"], f["actual_pct"]))
        cands.append({"key": key, "conf": conf, "evidence": evidence, "rule": r, "nlp_p": p, "dom": d})
    cands.sort(key=lambda c: -c["conf"])
    return cands[:MAX_PATTERNS_PER_ELEMENT]


# ==========================================================================
# 6.  SEVERITY + EXPLANATION
# ==========================================================================
def compute_severity(conf, pattern_key, prominence):
    score = 100.0 * (0.40 * conf + 0.40 * RULES[pattern_key]["weight"] + 0.20 * max(0.0, min(1.0, prominence)))
    score = int(round(max(0.0, min(100.0, score))))
    level = "HIGH" if score >= HIGH_CUTOFF else ("MEDIUM" if score >= MEDIUM_CUTOFF else "LOW")
    return score, level


def generate_explanation(key, f, evidence):
    short = RULES[key]["explain"]
    if key == "fake_discount" and f.get("actual_pct") is not None and f.get("claimed_pct"):
        short = "Shows %.0f%% off, but the prices shown work out to about %.0f%%." % (f["claimed_pct"], f["actual_pct"])
    if key == "preselection":
        short = "This option is already ticked for you: \u201c%s\u201d." % _trunc(f["text"], 48)
    long = short + " (" + RULES[key]["explain"] + ")" if short != RULES[key]["explain"] else short
    long += " Flagged because: " + " | ".join(evidence) + "." if evidence else ""
    return short, long


def _trunc(s, n):
    s = re.sub(r"\s+", " ", s or "").strip()
    return s if len(s) <= n else s[: n - 1].rstrip() + "\u2026"


# ==========================================================================
# 7.  PIPELINE
# ==========================================================================
def analyze_records(records, model, source=None):
    if not records:
        return []
    nlp_list = extract_nlp_features([r["text"] for r in records], model)
    raw = []
    for rec, nlp in zip(records, nlp_list):
        if rec["hidden_like"] and not rec["checked"]:
            continue
        fused = fuse_features(rec, nlp)
        cands = classify(fused, rule_engine(fused))
        for c in cands:
            score, level = compute_severity(c["conf"], c["key"], rec["prominence"])
            short, long = generate_explanation(c["key"], fused, c["evidence"])
            raw.append({"idx": rec["idx"], "key": c["key"], "pattern": RULES[c["key"]]["name"], "conf": c["conf"],
                        "score": score, "severity": level, "text": rec["text"], "tag": rec["tag"],
                        "evidence": c["evidence"], "short": short, "explanation": long,
                        "prominence": rec["prominence"], "interactive": rec["is_interactive"],
                        "vector_len": len(fused["vector"])})
    raw.sort(key=lambda x: (-x["conf"], not x["interactive"]))
    kept = []
    for f in raw:
        dup = False
        for k in kept:
            if k["pattern"] != f["pattern"]:      # v1.5: by display name, so Hinglish/GST rules never duplicate an original rule's finding
                continue
            a, b = f["text"].lower(), k["text"].lower()
            if a == b or a in b or b in a:
                dup = True
                break
        if not dup:
            kept.append(f)
    kept.sort(key=lambda x: (-x["score"], -x["conf"]))
    kept = kept[:MAX_FINDINGS]
    sels = source.selectors([f["idx"] for f in kept]) if (source and kept) else {}
    for rank, f in enumerate(kept, 1):
        f["rank"] = rank
        f["selector"] = sels.get(f["idx"], "")
        f["confidence"] = int(round(f["conf"] * 100))
    return kept


def summarize(findings):
    c = {"HIGH": 0, "MEDIUM": 0, "LOW": 0}
    for f in findings:
        c[f["severity"]] += 1
    top = max(findings, key=lambda f: (SEVERITY_ORDER[f["severity"]], f["score"])) if findings else None
    return {"total": len(findings), "counts": c, "top": top,
            "top_severity": (top["severity"] if top else None)}


RISK_W_STRONGEST = 0.60
RISK_W_TOP5_AVG = 0.40
RISK_TYPE_BONUS = 1.0


def compute_risk(findings):
    if not findings:
        return {"pct": 0, "level": "LOW"}
    scores = sorted((f["score"] for f in findings), reverse=True)
    top5 = scores[:5]
    pct = (RISK_W_STRONGEST * scores[0] + RISK_W_TOP5_AVG * (sum(top5) / float(len(top5)))
           + RISK_TYPE_BONUS * len({f["key"] for f in findings}))
    pct = int(round(max(0.0, min(100.0, pct))))
    return {"pct": pct, "level": "HIGH" if pct >= HIGH_CUTOFF else ("MEDIUM" if pct >= MEDIUM_CUTOFF else "LOW")}


def summarize_patterns(findings):
    groups, order = {}, []
    for f in findings:
        g = groups.get(f["key"])
        if g is None:
            g = groups[f["key"]] = {"pattern": f["pattern"], "description": RULES[f["key"]]["explain"],
                                    "severity": f["severity"], "confidence": f["confidence"], "count": 0, "selectors": []}
            order.append(f["key"])
        g["count"] += 1
        g["confidence"] = max(g["confidence"], f["confidence"])
        if SEVERITY_ORDER[f["severity"]] > SEVERITY_ORDER[g["severity"]]:
            g["severity"] = f["severity"]
        if f["selector"] and f["selector"] not in g["selectors"]:
            g["selectors"].append(f["selector"])
    out = []
    for k in order:
        g = groups[k]
        g["selectors"] = g["selectors"][:5]
        out.append(g)
    return out


def popup_payload(findings):
    return {"findings": [{"rank": f["rank"], "pattern": f["pattern"], "severity": f["severity"],
                          "confidence": f["confidence"], "score": f["score"], "text": _trunc(f["text"], 90),
                          "short": f["short"], "selector": f["selector"], "idx": f["idx"]} for f in findings],
            "risk": compute_risk(findings), "patterns": summarize_patterns(findings)}


# ==========================================================================
# 8.  POPUP BUILDER
# ==========================================================================
def build_popup_html(payload, mode="report", shield_left=False):
    cfg = {
        "findings": payload["findings"], "mode": mode, "shieldLeft": bool(shield_left),
        "risk": payload.get("risk") or {"pct": 0, "level": "LOW"}, "patterns": payload.get("patterns") or [],
        "cutoffs": [MEDIUM_CUTOFF, HIGH_CUTOFF],
        "colors": {k: {kk: vv for kk, vv in v.items() if kk != "ansi"} for k, v in SEVERITY_COLORS.items()},
    }
    js = r"""
(function () {
  "use strict";
  var CFG = /*__CFG__*/null;
  var HOST_ID = "nudge-trace-popup";
  var prev = document.getElementById(HOST_ID);
  if (prev) { prev.remove(); }
  if (window.__ntKeyHandler) { document.removeEventListener("keydown", window.__ntKeyHandler, true); }

  var SEV = CFG.colors;
  var state = { open: true, expanded: false, scanning: false, note: "" };
  var policy = null;
  try { if (window.trustedTypes && window.trustedTypes.createPolicy) {
          policy = window.trustedTypes.createPolicy("nudge-trace", { createHTML: function (s) { return s; } }); } } catch (e) {}
  function setHTML(el, html) { el.innerHTML = policy ? policy.createHTML(html) : html; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  var CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .panel { position: fixed; top: 80px; right: 16px; width: 340px; max-width: calc(100vw - 32px); max-height: 80vh;
             display: flex; flex-direction: column; background: #ffffff; color: #101828; border-radius: 12px;
             box-shadow: 0 12px 32px rgba(16,24,40,.22), 0 2px 6px rgba(16,24,40,.12); overflow: hidden;
             font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
             font-size: 13px; line-height: 1.4; z-index: 2147483647; }
    .head { flex: 0 0 auto; display: flex; align-items: center; gap: 10px; padding: 12px 12px 10px 14px;
            background: #ffffff; border-bottom: 1px solid #eaecf0; }
    .head svg { width: 26px; height: 26px; flex: 0 0 auto; }
    .titles { flex: 1 1 auto; min-width: 0; }
    .title { font-size: 15px; font-weight: 700; color: #101828; }
    .sub { font-size: 11px; color: #667085; }
    .x { flex: 0 0 auto; width: 30px; height: 30px; border: 0; border-radius: 8px; background: transparent; color: #475467;
         font-size: 22px; line-height: 1; cursor: pointer; }
    .x:hover { background: #f2f4f7; }
    .scroll { flex: 1 1 auto; overflow-y: auto; overscroll-behavior: contain; }
    .banner { margin: 12px 12px 8px; padding: 10px 12px; border-radius: 10px; font-weight: 700; font-size: 13px; border: 1px solid; }
    .chips { display: flex; gap: 6px; padding: 0 12px 10px; }
    .chip { flex: 1; text-align: center; padding: 4px 6px; border-radius: 999px; font-size: 12px; font-weight: 700; border: 1px solid; }
    ol.list { list-style: none; margin: 0; padding: 0 8px; }
    .row { display: flex; gap: 10px; padding: 9px 6px; border-top: 1px solid #f2f4f7; cursor: pointer; border-radius: 8px; }
    .row:hover { background: #f9fafb; }
    .num { flex: 0 0 22px; height: 22px; border-radius: 50%; background: #eef2ff; color: #3538cd; font-size: 11px;
           font-weight: 700; display: flex; align-items: center; justify-content: center; margin-top: 1px; }
    .rb { flex: 1 1 auto; min-width: 0; }
    .l1 { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
    .pname { font-weight: 700; color: #101828; }
    .sevl { font-size: 11px; font-weight: 800; white-space: nowrap; letter-spacing: .2px; }
    .quote { color: #475467; font-style: italic; overflow-wrap: anywhere; margin-top: 2px; }
    .why { color: #344054; font-size: 12px; margin-top: 2px; }
    .risk { margin: 0 12px 10px; padding: 10px 12px; border: 1px solid #eaecf0; border-radius: 10px; background: #ffffff; }
    .riskrow { display: flex; align-items: center; gap: 10px; }
    .rlabel { flex: 0 0 auto; font-size: 12px; font-weight: 600; color: #667085; }
    .track { flex: 1 1 auto; height: 8px; border-radius: 999px; background: #eaecf0; overflow: hidden; }
    .fill { height: 100%; border-radius: 999px; }
    .rpct { flex: 0 0 auto; min-width: 40px; text-align: right; font-size: 14px; font-weight: 800; }
    .sect { display: flex; justify-content: space-between; align-items: baseline; padding: 4px 14px 6px; }
    .sect h3 { margin: 0; font-size: 13px; font-weight: 700; color: #101828; }
    .sect span { font-size: 11px; color: #667085; }
    .pcards { display: flex; flex-direction: column; gap: 8px; padding: 0 12px 8px; }
    .pcard { border: 1px solid #eaecf0; border-left: 4px solid #d0d5dd; border-radius: 8px; padding: 8px 10px; background: #f9fafb; cursor: pointer; }
    .pcard:hover { background: #f2f4f7; }
    .pdesc { color: #475467; font-size: 12px; margin-top: 2px; }
    .pmeta { display: flex; justify-content: space-between; gap: 8px; margin-top: 6px; font-size: 11px; color: #667085; }
    .pmeta b { font-weight: 700; }
    .more { display: block; margin: 6px 14px 4px; color: #1d4ed8; font-weight: 600; background: none; border: 0; padding: 4px 0;
            cursor: pointer; font-size: 12.5px; text-align: left; }
    .more:hover { text-decoration: underline; }
    .foot { padding: 10px 12px 12px; border-top: 1px solid #eaecf0; margin-top: 6px; }
    .btns { display: flex; gap: 8px; }
    .btn { flex: 1; border: 0; border-radius: 8px; padding: 9px 10px; font-weight: 700; font-size: 13px; cursor: pointer; font-family: inherit; }
    .scan { background: #2563eb; color: #fff; } .scan:hover { background: #1d4ed8; } .scan:disabled { background: #93b4f5; cursor: default; }
    .dismiss { background: #e4e7ec; color: #344054; } .dismiss:hover { background: #d0d5dd; }
    .note { margin-top: 8px; color: #667085; font-size: 11px; line-height: 1.45; }
    .fab { position: fixed; bottom: 16px; width: 44px; height: 44px; border-radius: 50%; border: 0; background: #ffffff; cursor: pointer;
           box-shadow: 0 4px 14px rgba(16,24,40,.28); display: flex; align-items: center; justify-content: center; padding: 0;
           z-index: 2147483647; }
    .fab svg { width: 24px; height: 24px; }
    .dot { position: absolute; top: 1px; right: 1px; width: 12px; height: 12px; border-radius: 50%; border: 2px solid #fff; }
  `;
  var SHIELD = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3z" fill="#2563eb"/>' +
               '<path d="M8.5 12.2l2.5 2.5 4.5-5" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  var host = document.createElement("div");
  host.id = HOST_ID;
  host.style.cssText = "all:initial;position:fixed;top:0;right:0;width:0;height:0;overflow:visible;z-index:2147483647;";
  var root = host.attachShadow({ mode: "open" });
  var styleEl = document.createElement("style"); styleEl.textContent = CSS; root.appendChild(styleEl);
  var app = document.createElement("div"); root.appendChild(app);

  function counts() { var c = { HIGH: 0, MEDIUM: 0, LOW: 0 }; CFG.findings.forEach(function (f) { c[f.severity]++; }); return c; }
  function topSev() { var c = counts(); return c.HIGH ? "HIGH" : c.MEDIUM ? "MEDIUM" : c.LOW ? "LOW" : null; }

  function render() {
    var sc = root.querySelector(".scroll"), keep = sc ? sc.scrollTop : 0;
    var c = counts(), top = topSev(), n = CFG.findings.length;
    var col = top ? SEV[top] : SEV.LOW;
    var banner = n ? (n + " potential dark pattern" + (n === 1 ? "" : "s") + " found") : "No dark patterns detected";
    var shown = state.expanded ? CFG.findings : CFG.findings.slice(0, 5);
    var rows = shown.map(function (f, i) {
      var s = SEV[f.severity];
      return '<li class="row" data-act="jump" data-i="' + i + '" tabindex="0" role="button">' +
        '<div class="num">' + (i + 1) + '</div><div class="rb"><div class="l1"><span class="pname">' + esc(f.pattern) + '</span>' +
        '<span class="sevl" style="color:' + s.fg + '">' + f.severity + ' ' + f.confidence + '%</span></div>' +
        '<div class="quote">\u201c' + esc(f.text) + '\u201d</div><div class="why">' + esc(f.short) + '</div></div></li>';
    }).join("");
    var more = "";
    if (n > 5) { more = '<button class="more" data-act="more">' + (state.expanded ? "Show less" : "Show " + (n - 5) + " more") + '</button>'; }
    var h = '';
    h += '<div class="panel" style="display:' + (state.open ? "flex" : "none") + '" role="dialog" aria-label="Nudge Trace">';
    h += '<div class="head">' + SHIELD + '<div class="titles"><div class="title">Nudge Trace</div>' +
         '<div class="sub">Dark pattern scan \u00b7 click a row to jump to it</div></div>' +
         '<button class="x" data-act="close" aria-label="Close">\u00d7</button></div>';
    h += '<div class="scroll">';
    h += '<div class="banner" style="background:' + col.bg + ';color:' + col.fg + ';border-color:' + col.border + '">' + esc(banner) + '</div>';
    h += '<div class="chips">' + ["HIGH", "MEDIUM", "LOW"].map(function (k) {
           var s = SEV[k]; return '<div class="chip" style="background:' + s.bg + ';color:' + s.fg + ';border-color:' + s.border + '">' +
                  c[k] + ' ' + k.charAt(0) + k.slice(1).toLowerCase() + '</div>'; }).join("") + '</div>';
    var risk = CFG.risk || { pct: 0, level: "LOW" }, rc = SEV[risk.level] || SEV.LOW, pct = Math.max(0, Math.min(100, risk.pct || 0));
    var grad = "linear-gradient(90deg," + SEV.LOW.solid + " 0%," + SEV.MEDIUM.solid + " " + CFG.cutoffs[0] + "%," + SEV.HIGH.solid + " " + CFG.cutoffs[1] + "%," + SEV.HIGH.solid + " 100%)";
    h += '<div class="risk"><div class="riskrow"><span class="rlabel">Risk Level</span>' +
         '<div class="track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '">' +
         '<div class="fill" style="width:' + pct + '%;background-image:' + grad + ';background-size:' + (pct ? 10000 / pct : 100) + '% 100%"></div></div>' +
         '<span class="rpct" style="color:' + rc.fg + '">' + pct + '%</span></div></div>';
    var pats = CFG.patterns || [];
    h += '<div class="sect"><h3>Analysis Results</h3><span>' + pats.length + ' pattern type' + (pats.length === 1 ? "" : "s") + '</span></div>';
    h += '<div class="pcards">' + pats.map(function (p, i) {
      var s = SEV[p.severity];
      return '<div class="pcard" data-act="jump-pattern" data-p="' + i + '" tabindex="0" role="button" style="border-left-color:' + s.solid + '">' +
        '<div class="pname">' + esc(p.pattern) + '</div><div class="pdesc">' + esc(p.description) + '</div>' +
        '<div class="pmeta"><span>Severity: <b style="color:' + s.fg + '">' + p.severity.charAt(0) + p.severity.slice(1).toLowerCase() + '</b></span>' +
        '<span>Confidence: <b>' + p.confidence + '%</b></span><span>Count: <b>' + p.count + '</b></span></div></div>';
    }).join("") + '</div>';
    if (n) { h += '<div class="sect"><h3>Detailed findings</h3><span>' + n + ' total</span></div>'; }
    h += '<ol class="list">' + rows + '</ol>' + more;
    h += '<div class="foot"><div class="btns"><button class="btn scan" data-act="scan"' + (state.scanning ? " disabled" : "") + '>' +
         (state.scanning ? "Scanning\u2026" : "Scan Current Page") + '</button><button class="btn dismiss" data-act="close">Dismiss</button></div>';
    if (state.note) { h += '<div class="note" style="color:#b42318">' + esc(state.note) + '</div>'; }
    h += '<div class="note">Nudge Trace analyses webpage content and warns you about potentially manipulative interface patterns.</div></div>';
    h += '</div></div>';
    h += '<button class="fab" data-act="open" aria-label="Open Nudge Trace" style="' + (CFG.shieldLeft ? "left" : "right") + ':16px;display:' +
         (state.open ? "none" : "flex") + '">' + SHIELD + '<span class="dot" style="background:' + (top ? SEV[top].solid : SEV.LOW.solid) + '"></span></button>';
    setHTML(app, h);
    var sc2 = root.querySelector(".scroll"); if (sc2) { sc2.scrollTop = keep; }
  }

  function jump(i) {
    var f = (state.expanded ? CFG.findings : CFG.findings.slice(0, 5))[i];
    if (!f || !f.selector) { return; }
    try { var el = document.querySelector(f.selector);
          if (el) { el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" }); } } catch (e) {}
  }
  function jumpPattern(i) {
    var p = (CFG.patterns || [])[i]; if (!p) { return; }
    var sels = p.selectors || [];
    for (var k = 0; k < sels.length; k++) {
      try { var el = document.querySelector(sels[k]);
            if (el) { el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" }); return; } } catch (e) {}
    }
  }
  function close() { state.open = false; render(); }
  function openIt() { state.open = true; render(); }
  function scan() {
    if (state.scanning) { return; }
    state.scanning = true; state.note = ""; render();
    var job = (typeof window.nudgeTraceScan === "function") ? Promise.resolve(window.nudgeTraceScan())
              : new Promise(function (r) { setTimeout(function () { r(null); }, 350); });
    job.then(function (res) { if (res && res.findings) { CFG.findings = res.findings; CFG.risk = res.risk || CFG.risk;
                                                          CFG.patterns = res.patterns || []; state.expanded = false; }
                              else if (res && res.error) { state.note = res.error; } })
       .catch(function () { state.note = "Scan failed - the backend server may be down."; })
       .then(function () { state.scanning = false; render(); });
  }
  root.addEventListener("click", function (e) {
    var t = e.target.closest ? e.target.closest("[data-act]") : null; if (!t) { return; }
    var a = t.getAttribute("data-act");
    if (a === "close") { close(); } else if (a === "open") { openIt(); } else if (a === "scan") { scan(); }
    else if (a === "more") { state.expanded = !state.expanded; render(); }
    else if (a === "jump") { jump(parseInt(t.getAttribute("data-i"), 10)); }
    else if (a === "jump-pattern") { jumpPattern(parseInt(t.getAttribute("data-p"), 10)); }
  });
  root.addEventListener("keydown", function (e) {
    var t = e.target.closest ? e.target.closest("[data-act=jump],[data-act=jump-pattern]") : null;
    if (t && (e.key === "Enter" || e.key === " ")) { e.preventDefault();
      if (t.getAttribute("data-act") === "jump") { jump(parseInt(t.getAttribute("data-i"), 10)); }
      else { jumpPattern(parseInt(t.getAttribute("data-p"), 10)); } }
  });
  window.__ntKeyHandler = function (e) { if (e.key === "Escape" && state.open) { close(); } };
  document.addEventListener("keydown", window.__ntKeyHandler, true);

  render();
  document.documentElement.appendChild(host);
})()
""".replace("/*__CFG__*/null", json.dumps(cfg).replace("</", "<\\/"))
    return "<script id=\"nudge-trace-loader\">\n" + js + "\n</script>"


def popup_js_only(popup_html):
    return re.sub(r"^<script[^>]*>|</script>$", "", popup_html.strip()).strip()


# ==========================================================================
# 9.  REPORTS & SAMPLES
# ==========================================================================
def build_report_table(findings, summary, meta):
    rows = []
    for f in findings:
        c = SEVERITY_COLORS[f["severity"]]
        rows.append(
            "<tr style='background:%s;border-left:5px solid %s'><td>%d</td>"
            "<td><b style='color:%s'>%s</b><br><small>score %d</small></td><td><b>%s</b></td><td>%d%%</td>"
            "<td>\u201c%s\u201d<br><code>%s</code></td><td><ul>%s</ul></td><td>%s</td></tr>" % (
                c["bg"], c["solid"], f["rank"], c["fg"], f["severity"], f["score"], htmllib.escape(f["pattern"]),
                f["confidence"], htmllib.escape(_trunc(f["text"], 140)), htmllib.escape(f["selector"] or "-"),
                "".join("<li>%s</li>" % htmllib.escape(e) for e in f["evidence"]), htmllib.escape(f["short"])))
    chips = " ".join("<span style='background:%s;color:%s;border:1px solid %s;padding:2px 10px;border-radius:99px;font-weight:700'>%d %s</span>" % (
        SEVERITY_COLORS[k]["bg"], SEVERITY_COLORS[k]["fg"], SEVERITY_COLORS[k]["border"], summary["counts"][k], k.title())
        for k in ("HIGH", "MEDIUM", "LOW"))
    body = ("<section class='ntr'><h2>\U0001f6e1 Nudge Trace \u2013 ranked findings</h2><p>%s &nbsp; %s</p>"
            "<p class='m'>%s</p>"
            "<table><thead><tr><th>#</th><th>Severity</th><th>Pattern</th><th>Conf.</th><th>Element / CSS selector</th>"
            "<th>Evidence</th><th>Explanation</th></tr></thead><tbody>%s</tbody></table>"
            "<p class='m'>Detections are heuristic, may be false positives and are not legal findings. "
            "Nothing on the analysed page was highlighted or modified.</p></section>") % (
        "<b>%d potential dark patterns found</b>" % summary["total"] if summary["total"] else "<b>No dark patterns detected</b>",
        chips, htmllib.escape(meta), "".join(rows) or "<tr><td colspan=7>Nothing flagged.</td></tr>")
    css = ("<style>.ntr{font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;font-size:13px;color:#101828;background:#fff;"
           "border-top:4px solid #2563eb;margin:0;padding:18px 20px;line-height:1.4}.ntr h2{margin:0 0 6px}"
           ".ntr table{border-collapse:collapse;width:100%}.ntr th,.ntr td{border-bottom:1px solid #eaecf0;padding:7px 8px;"
           "text-align:left;vertical-align:top}.ntr th{background:#f9fafb}.ntr ul{margin:0;padding-left:16px}"
           ".ntr code{font-size:11px;color:#475467;word-break:break-all}.ntr .m{color:#667085;font-size:12px}</style>")
    return css + body


def write_report(path, mode, findings, summary, popup_html, meta, original_html=None, base_dir=None, screenshot=None):
    table = build_report_table(findings, summary, meta)
    if original_html is not None:
        host = ("<div id='nudge-trace-report'></div><script>(function(){var h=document.getElementById('nudge-trace-report');"
                "var r=h.attachShadow({mode:'open'});r.innerHTML=%s;})();</script>" % json.dumps(table).replace("</", "<\\/"))
        page = original_html
        if base_dir and not re.search(r"<base\s", page, re.I):
            base_tag = "<base href=\"%s\">" % (("file:///" + base_dir.replace("\\", "/").lstrip("/") + "/").replace("file:////", "file:///"))
            page = re.sub(r"(<head[^>]*>)", r"\1" + base_tag, page, count=1, flags=re.I) if re.search(r"<head", page, re.I) else base_tag + page
        inject = host + "\n" + popup_html + "\n"
        if re.search(r"</body>", page, re.I):
            idx = [m.start() for m in re.finditer(r"</body>", page, re.I)][-1]
            page = page[:idx] + inject + page[idx:]
        else:
            page += inject
    else:
        img = "<p><img src='%s' alt='screenshot' style='max-width:100%%;border:1px solid #d0d5dd;border-radius:8px'></p>" % htmllib.escape(screenshot) if screenshot else ""
        page = ("<!doctype html><html><head><meta charset='utf-8'><title>Nudge Trace report</title></head>"
                "<body style='margin:0;background:#f2f4f7'>%s<div style='padding:0 20px 20px'>%s</div>%s</body></html>") % (
            table, img, popup_html)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(page)
    return os.path.abspath(path)


SAMPLE_HTML = """<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>ShopEase - Checkout</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Arial,Helvetica,sans-serif;background:#f5f7fb;color:#1f2937}
nav{background:#111827;color:#fff;padding:16px 8%;display:flex;justify-content:space-between;align-items:center}
.logo{font-size:22px;font-weight:bold}.links{display:flex;gap:26px;font-size:14px}
.promo-strip{background:#fef3c7;color:#b91c1c;text-align:center;padding:10px;font-size:15px}
main{width:86%;max-width:1100px;margin:30px auto}
h1{font-size:28px;margin-bottom:18px}
.grid{display:grid;grid-template-columns:1.6fr 1fr;gap:24px}
.card{background:#fff;border-radius:14px;padding:24px;box-shadow:0 6px 24px rgba(0,0,0,.07)}
h2{font-size:18px;margin:14px 0 10px}
.item{display:flex;gap:18px}.thumb{width:110px;height:110px;border-radius:12px;background:#dbeafe;font-size:54px;display:flex;align-items:center;justify-content:center}
h3{font-size:18px;margin-bottom:6px}.muted{color:#6b7280;font-size:14px;margin:4px 0}
.price-block{margin:8px 0}.now{font-size:26px;font-weight:bold}.mrp{color:#9ca3af;margin-left:8px}
.off{background:#dcfce7;color:#166534;padding:3px 8px;border-radius:6px;font-size:13px;font-weight:bold;margin-left:8px}
.stock-alert{color:#dc2626;font-weight:bold;font-size:16px;margin:8px 0}
.viewers{color:#6b7280;font-size:12px;margin:6px 0}
.addon{display:flex;align-items:center;gap:10px;background:#f9fafb;padding:12px;border-radius:8px;margin:8px 0}
.fine-print{font-size:10px;color:#c4c8d0;margin:10px 0}
.subtle{display:block;font-size:11px;color:#b4b9c4;margin-top:8px;text-decoration:none}
.row{display:flex;justify-content:space-between;padding:7px 0;font-size:14px;border-bottom:1px solid #eef0f4}
.gate{background:#fff7ed;border:1px solid #fed7aa;border-radius:10px;padding:14px;margin:16px 0}
.gate-msg{font-size:14px;color:#7c2d12;margin-bottom:8px}
button{border:0;border-radius:8px;padding:12px 20px;font-size:15px;cursor:pointer}
.ghost{background:#fff;border:1px solid #9ca3af}
.actions{margin-top:14px}.cta{width:100%;background:#2563eb;color:#fff;font-weight:bold;font-size:17px;padding:16px}
.skip{display:block;margin-top:14px;font-size:11px;color:#b5b9c2;text-decoration:none}
footer{margin:40px 0 0;padding:28px;text-align:center;background:#111827;color:#9ca3af;font-size:13px}
.newsletter-popup{position:fixed;left:20px;bottom:20px;width:300px;z-index:9999;background:#fff;border:1px solid #d1d5db;
 border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.25);padding:16px}
.newsletter-popup p{font-size:14px;margin-bottom:10px}.close{float:right;background:none;padding:0 4px;font-size:18px}
.sub-btn{background:#111827;color:#fff;padding:9px 14px;font-size:14px}
</style></head><body>
<nav><div class="logo">ShopEase</div><div class="links"><span>Home</span><span>Categories</span><span>Deals</span><span>My Account</span><span>Cart</span></div></nav>
<div class="promo-strip" id="promo"><b>Flash Sale ends in <span id="countdown">00:09:59</span> - hurry, complete your order now!</b></div>
<main><h1>Checkout</h1><div class="grid">
 <section class="card"><h2>Your order</h2>
  <div class="item"><div class="thumb">&#127911;</div><div>
   <h3>Premium Wireless Headphones</h3><p class="muted">Colour: Midnight Black &middot; Qty 1</p>
   <div class="price-block"><span class="now">&#8377;1,999</span> <s class="mrp">&#8377;4,999</s> <span class="off">70% OFF</span></div>
   <p class="stock-alert">&#9888; Only 2 items left in stock!</p>
   <p class="viewers">37 people are viewing this right now &middot; 128 bought in the last 24 hours</p>
   <p class="muted">Free delivery by Thursday &middot; 7-day easy returns</p></div></div>
  <h2>Add-ons</h2>
  <div class="addon"><input type="checkbox" id="plus" checked><label for="plus">Yes, add ShopEase Plus membership for &#8377;499/year (auto-renews)</label></div>
  <div class="addon"><input type="checkbox" id="save"><label for="save">Save my details for faster checkout next time</label></div>
  <p class="fine-print">Convenience fee &#8377;149 and handling charges &#8377;49 will be added at the final payment step.</p>
  <a class="subtle" href="#">Want to cancel your Plus membership later? Please call our support line between 10 AM and 12 PM on weekdays or send a written request by post; cancellation takes up to 30 days.</a>
 </section>
 <aside class="card"><h2>Summary</h2>
  <div class="row"><span>Subtotal</span><span>&#8377;1,999</span></div><div class="row"><span>Delivery</span><span>FREE</span></div>
  <div class="gate"><p class="gate-msg">Please log in or create an account to continue. You must install the ShopEase app to complete this order.</p><button class="ghost">Log in</button></div>
  <div class="actions"><button class="cta">Continue to Payment</button><a class="skip" href="#">No thanks, I don't want to save money</a></div>
 </aside></div></main>
<footer>&copy; 2026 ShopEase &middot; Secure Shopping Experience</footer>
<div class="newsletter-popup" id="nl"><button class="close" aria-label="close">&#10005;</button>
 <p>Wait! Don't go. Subscribe to our newsletter and allow notifications to get 10% off.</p><button class="sub-btn">Subscribe</button></div>
</body></html>
"""


# ==========================================================================
# 10.  SELF-TEST
# ==========================================================================
def _prf(y_true, y_pred, labels):
    p, r, f, s = precision_recall_fscore_support(y_true, y_pred, labels=labels, zero_division=0)
    return p, r, f, s


def run_selftest():
    print("=" * 78)
    print(" NUDGE TRACE SELF-TEST  (all numbers below are computed live)")
    print("=" * 78)
    labels = [c for c in TRAIN_DATA if c != "none"] + ["none"]
    tr_x = [t for c in TRAIN_DATA for t in TRAIN_DATA[c]]
    tr_y = [c for c in TRAIN_DATA for _ in TRAIN_DATA[c]]
    te_x = [t for c in TEST_DATA for t in TEST_DATA[c]]
    te_y = [c for c in TEST_DATA for _ in TEST_DATA[c]]
    print("\n[A] NLP classifier on a HELD-OUT test set (different wording from the training set)")
    print("    training samples: %d   test samples: %d   classes: %d" % (len(tr_x), len(te_x), len(labels)))
    for kind, nm in (("lr", "TF-IDF + Logistic Regression"), ("nb", "TF-IDF + Naive Bayes")):
        m = DarkTextModel(kind).fit(tr_x, tr_y)
        pred = m.predict(te_x)
        p, r, f, s = _prf(te_y, pred, labels)
        print("\n    %s" % nm)
        print("    %-16s %9s %9s %9s %8s" % ("class", "precision", "recall", "F1", "support"))
        for i, lab in enumerate(labels):
            print("    %-16s %9.2f %9.2f %9.2f %8d" % (lab, p[i], r[i], f[i], s[i]))
        mp, mr, mf, _ = precision_recall_fscore_support(te_y, pred, labels=labels, average="macro", zero_division=0)
        bt = ["dark" if y != "none" else "none" for y in te_y]
        bp = ["dark" if y != "none" else "none" for y in pred]
        bp_, br_, bf_, _ = precision_recall_fscore_support(bt, bp, labels=["dark"], average=None, zero_division=0)
        print("    accuracy=%.3f   macro P/R/F1 = %.3f / %.3f / %.3f" % (accuracy_score(te_y, pred), mp, mr, mf))
        print("    'dark vs not dark' (binary):  P=%.3f  R=%.3f  F1=%.3f" % (bp_[0], br_[0], bf_[0]))

    print("\n[B] 5-fold stratified cross-validation on train+test combined (n=%d)" % (len(tr_x) + len(te_x)))
    X, Y = np.array(tr_x + te_x, dtype=object), np.array(tr_y + te_y)
    for kind, nm in (("lr", "Logistic Regression"), ("nb", "Naive Bayes")):
        preds = np.empty(len(Y), dtype=object)
        for a, b in StratifiedKFold(5, shuffle=True, random_state=7).split(X, Y):
            preds[b] = DarkTextModel(kind).fit(list(X[a]), list(Y[a])).predict(list(X[b]))
        mp, mr, mf, _ = precision_recall_fscore_support(Y, preds, labels=labels, average="macro", zero_division=0)
        print("    %-20s accuracy=%.3f  macro P/R/F1 = %.3f / %.3f / %.3f" % (nm, accuracy_score(Y, preds), mp, mr, mf))

    print("\n[C] End-to-end HYBRID pipeline on the built-in sample page (element-level)")
    model = train_model("lr")
    src = StaticPage(SAMPLE_HTML)
    findings = analyze_records(extract_dom_features(src), model, src)
    tp = 0
    matched = set()
    for f in findings:
        hit = [i for i, (snip, key) in enumerate(SAMPLE_GROUND_TRUTH) if key == f["key"] and snip in f["text"].lower()]
        if hit:
            tp += 1
            matched.update(hit)
    fp = len(findings) - tp
    fn = len(SAMPLE_GROUND_TRUTH) - len(matched)
    prec = tp / (tp + fp) if tp + fp else 0.0
    rec = len(matched) / len(SAMPLE_GROUND_TRUTH)
    f1 = 2 * prec * rec / (prec + rec) if prec + rec else 0.0
    print("    ground-truth labels: %d   findings: %d   TP=%d  FP=%d  FN=%d" % (len(SAMPLE_GROUND_TRUTH), len(findings), tp, fp, fn))
    print("    precision=%.3f  recall=%.3f  F1=%.3f" % (prec, rec, f1))
    return 0


# ==========================================================================
# 11.  CONSOLE OUTPUT
# ==========================================================================
USE_COLOR = sys.stdout.isatty()


def paint(text, sev):
    return "\033[%sm%s\033[0m" % (SEVERITY_COLORS[sev]["ansi"], text) if USE_COLOR else text


def print_console(findings, summary, elapsed, mode_label, report_path, shot_path=None):
    line = "=" * 100
    print("\n" + line)
    print(" %s  -  %s" % (APP_NAME.upper(), mode_label))
    print(line)
    print(" Time taken : %.2f s" % elapsed)
    if summary["total"]:
        top = summary["top"]
        print(" Status     : %s" % paint("%d potential dark pattern%s found" % (summary["total"], "" if summary["total"] == 1 else "s"), summary["top_severity"]))
        print(" Top pattern: %s  (confidence %d%%, severity %s)" % (top["pattern"], top["confidence"], paint(top["severity"], top["severity"])))
    else:
        print(" Status     : %s" % paint("No dark patterns detected", "LOW"))
    print(" Per severity: %s   %s   %s" % (paint("%d High" % summary["counts"]["HIGH"], "HIGH"),
                                          paint("%d Medium" % summary["counts"]["MEDIUM"], "MEDIUM"),
                                          paint("%d Low" % summary["counts"]["LOW"], "LOW")))
    risk = compute_risk(findings)
    bar = "#" * int(round(risk["pct"] / 5.0)) + "-" * (20 - int(round(risk["pct"] / 5.0)))
    print(" Risk level : %s  %s" % (paint("[%s] %d%%" % (bar, risk["pct"]), risk["level"]), paint(risk["level"], risk["level"])))
    if findings:
        pats = summarize_patterns(findings)
        print("\n PATTERN SUMMARY (%d pattern type%s)" % (len(pats), "" if len(pats) == 1 else "s"))
        print(" " + "-" * 98)
        print(" %-30s %-9s %-11s %s" % ("PATTERN", "SEVERITY", "CONFIDENCE", "COUNT"))
        print(" " + "-" * 98)
        for p in pats:
            print(" %-30s %s %-11s %d" % (p["pattern"], paint("%-9s" % p["severity"], p["severity"]), "%d%%" % p["confidence"], p["count"]))
        print("\n RANKED FINDINGS (highest severity first)")
        print(" " + "-" * 98)
        print(" %-3s %-7s %-5s %-5s %-30s %s" % ("#", "LEVEL", "SCORE", "CONF", "PATTERN", "SELECTOR"))
        print(" " + "-" * 98)
        for f in findings:
            print(" %-3d %s %-5d %-5s %-30s %s" % (f["rank"], paint("%-7s" % f["severity"], f["severity"]), f["score"],
                                                   "%d%%" % f["confidence"], f["pattern"], _trunc(f["selector"], 52)))
    print("\n " + "-" * 98)
    if shot_path:
        print(" Screenshot : %s" % shot_path)
    print(" Report     : %s" % report_path)
    print(" Note       : detections are heuristic and may be false positives; not legal findings.")
    print(line + "\n")


# ==========================================================================
# 12.  CHROME EXTENSION BACKEND SERVER  (--serve)
# ==========================================================================
MAX_BODY_BYTES = 5 * 1024 * 1024


def origin_allowed(origin, allowed_ids):
    """Only browser-extension origins may call /scan. Web pages (https://shop.example) are refused.
    allowed_ids: set of extension ids; empty set = any chrome-extension:// origin (pin an id with --ext-id for stricter use)."""
    if not origin:
        return False
    m = re.fullmatch(r"(chrome|moz)-extension://([a-p]{32}|[0-9a-f\-]{36})", origin)
    if not m:
        return False
    return (not allowed_ids) or m.group(2) in allowed_ids


class ExtensionRequestHandler(BaseHTTPRequestHandler):
    model = None
    token = None            # session token (secrets.token_urlsafe), printed at start-up; None disables auth (tests only)
    allowed_ids = set()
    port = DEFAULT_PORT

    def _host_ok(self):     # DNS-rebinding guard: Host must be the loopback name we bind to
        h = (self.headers.get("Host") or "").lower()
        return h in ("127.0.0.1:%d" % self.port, "localhost:%d" % self.port, "127.0.0.1", "localhost")

    def _send(self, status, obj, origin=None):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if origin:                       # CORS is echoed only for an allowed extension origin, never "*"
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-NT-Token")
        self.end_headers()
        self.wfile.write(json.dumps(obj).encode("utf-8"))

    def _authorised(self):
        """-> (ok, status, message, origin_to_echo)"""
        if not self._host_ok():
            return False, 403, "bad host", None
        origin = self.headers.get("Origin")
        if not origin_allowed(origin, self.allowed_ids):
            return False, 403, "origin not allowed", None
        if self.token is not None:
            sent = self.headers.get("X-NT-Token") or ""
            if not hmac.compare_digest(sent.encode("utf-8"), self.token.encode("utf-8")):
                return False, 401, "missing or invalid session token", origin
        return True, 200, "", origin

    def do_OPTIONS(self):
        if self._host_ok() and origin_allowed(self.headers.get("Origin"), self.allowed_ids):
            self._send(200, {}, self.headers.get("Origin"))
        else:
            self._send(403, {"error": "origin not allowed"})

    def do_GET(self):       # health check only; carries no data and needs no token
        if not self._host_ok():
            self._send(403, {"error": "bad host"})
            return
        self._send(200, {"status": "ok", "app": APP_NAME, "auth": self.token is not None})

    def do_POST(self):
        ok, status, msg, origin = self._authorised()
        if not ok:
            self._send(status, {"error": msg}, origin)
            return
        if self.path != "/scan":
            self._send(404, {"error": "not found"}, origin)
            return
        try:
            n = int(self.headers.get("Content-Length", 0))
        except ValueError:
            n = -1
        if n < 0 or n > MAX_BODY_BYTES:
            self._send(413, {"error": "body too large"}, origin)
            return
        raw_body = self.rfile.read(n).decode("utf-8", errors="replace")
        try:
            data = json.loads(raw_body)
            records = [enrich_dom(r) for r in data.get("records", [])]
            if _INDIA is not None:
                _INDIA.apply_variant_context(records)
            compute_asymmetry(records)
            findings = analyze_records(records, ExtensionRequestHandler.model, source=None)
            self._send(200, popup_payload(findings), origin)
        except Exception as e:
            self._send(500, {"error": "scan failed: %s" % type(e).__name__}, origin)

    def log_message(self, format, *args):
        sys.stderr.write("[API] %s - %s\n" % (self.address_string(), format % args))


def run_server(port, model, token=None, allowed_ids=None, no_auth=False):
    ExtensionRequestHandler.model = model
    ExtensionRequestHandler.port = port
    ExtensionRequestHandler.allowed_ids = set(allowed_ids or [])
    ExtensionRequestHandler.token = None if no_auth else (token or secrets.token_urlsafe(24))
    httpd = HTTPServer(("127.0.0.1", port), ExtensionRequestHandler)
    print("=" * 80)
    print(" \U0001f6e1 NUDGE TRACE CHROME EXTENSION BACKEND ACTIVE")
    print("=" * 80)
    print(" Listening on http://127.0.0.1:%d (loopback only; extension origins only)" % port)
    if ExtensionRequestHandler.token:
        print(" SESSION TOKEN: %s" % ExtensionRequestHandler.token)
        print(" Paste it into the extension: Settings -> Engine session token. A new token is made on every start.")
    else:
        print(" WARNING: --no-auth is set; any local extension can use this engine.")
    print(" Keep this running in this terminal while browsing Amazon, Myntra, etc.")
    print(" Press Ctrl+C to stop.\n")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")
        return 0


# ==========================================================================
# 13.  EXTENSION CODE EXPORTER  (--export-extension)
# ==========================================================================
MANIFEST_JSON = """{
  "manifest_version": 3,
  "name": "Nudge Trace - Dark Pattern Detector",
  "version": "1.0",
  "description": "Real-time interpretable dark pattern detection with hybrid DOM + NLP analysis.",
  "permissions": ["activeTab", "scripting"],
  "host_permissions": ["http://127.0.0.1/*", "http://localhost/*"],
  "action": {
    "default_title": "Scan this page with Nudge Trace"
  },
  "background": {
    "service_worker": "background.js"
  }
}
"""

BACKGROUND_JS = """chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id || tab.url.startsWith("chrome://") || tab.url.startsWith("chrome-extension://")) {
    return;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"]
    });
  } catch (err) {
    console.error("Nudge Trace failed to inject script:", err);
  }
});
"""

CONTENT_JS_TEMPLATE = r"""(function () {
  const SERVER_URL = "http://127.0.0.1:__PORT__/scan";

  const extractDOM = __EXTRACT_JS__;

  function buildSelector(el) {
    if (!el || !el.isConnected) return "";
    const ok = c => /^[A-Za-z_][\w-]*$/.test(c);
    const seg = e => {
      let s = e.tagName.toLowerCase();
      const cls = [...e.classList].filter(ok).slice(0, 2);
      if (cls.length) s += '.' + cls.join('.');
      const p = e.parentElement;
      if (p) {
        const same = [...p.children].filter(c => c.tagName === e.tagName);
        if (same.length > 1) s += ':nth-of-type(' + (same.indexOf(e) + 1) + ')';
      }
      return s;
    };
    const uniq = sel => { try { const f = document.querySelectorAll(sel); return f.length === 1 && f[0] === el; } catch (e) { return false; } };
    if (el.id && /^[A-Za-z][\w-]*$/.test(el.id) && uniq('#' + el.id)) return '#' + el.id;
    let parts = [seg(el)], cur = el.parentElement;
    while (cur && cur !== document.documentElement) {
      if (uniq(parts.join(' > '))) return parts.join(' > ');
      if (cur.id && /^[A-Za-z][\w-]*$/.test(cur.id) && uniq('#' + cur.id)) { parts.unshift('#' + cur.id); return parts.join(' > '); }
      parts.unshift(seg(cur)); cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  async function performScan() {
    const raw = extractDOM();
    const res = await fetch(SERVER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ records: raw.records, vw: raw.vw, vh: raw.vh })
    });
    if (!res.ok) throw new Error("Backend server error: " + res.status);
    const payload = await res.json();
    
    if (payload.findings && window.__ntEls) {
      payload.findings.forEach(f => {
        const el = window.__ntEls[f.idx];
        if (el) f.selector = buildSelector(el);
      });
      (payload.patterns || []).forEach(p => {
        p.selectors = payload.findings.filter(f => f.pattern === p.pattern).map(f => f.selector).filter(Boolean).slice(0, 5);
      });
    }
    return payload;
  }

  window.nudgeTraceScan = performScan;

  performScan().then(payload => {
    const popupCode = __POPUP_CODE__;
    const s = document.createElement("script");
    s.textContent = popupCode;
    (document.head || document.documentElement).appendChild(s);
    s.remove();
  }).catch(err => {
    alert("Nudge Trace: Cannot connect to local NLP backend.\n\nPlease start the backend in terminal:\npython nudge_trace_demo.py --serve");
  });
})();
"""


def export_extension(dest_dir, port=DEFAULT_PORT):
    os.makedirs(dest_dir, exist_ok=True)

    with open(os.path.join(dest_dir, "manifest.json"), "w", encoding="utf-8") as f:
        f.write(MANIFEST_JSON)

    with open(os.path.join(dest_dir, "background.js"), "w", encoding="utf-8") as f:
        f.write(BACKGROUND_JS)

    dummy_payload = {"findings": [], "risk": {"pct": 0, "level": "LOW"}, "patterns": []}
    popup_full_script = popup_js_only(build_popup_html(dummy_payload, mode="live"))
    content_js = CONTENT_JS_TEMPLATE.replace("__PORT__", str(port))
    content_js = content_js.replace("__EXTRACT_JS__", EXTRACT_JS)
    content_js = content_js.replace("__POPUP_CODE__", json.dumps(popup_full_script))

    with open(os.path.join(dest_dir, "content.js"), "w", encoding="utf-8") as f:
        f.write(content_js)

    print("=" * 80)
    print(" \U0001f4e6 EXTENSION FILES EXPORTED SUCCESSFULLY")
    print("=" * 80)
    print(" Folder: %s\n" % os.path.abspath(dest_dir))
    print(" How to load in Chrome:")
    print("  1. Open Chrome and go to:  chrome://extensions")
    print("  2. Enable 'Developer mode' (toggle switch top-right)")
    print("  3. Click 'Load unpacked' (top-left)")
    print("  4. Select the folder: %s" % os.path.abspath(dest_dir))
    print("\n Then start the backend with:")
    print("  python nudge_trace_demo.py --serve\n")
    return 0


# ==========================================================================
# 14.  ORIGINAL CLI & MODES
# ==========================================================================
def run_live(args, model):
    try:
        from playwright.sync_api import sync_playwright
    except Exception:
        print("Playwright is not installed.  Run:  pip install playwright   and   playwright install chromium")
        return 1
    url = args.url
    if not re.match(r"^https?://", url, re.I):
        url = "https://" + url
    t0 = time.time()
    print("Polite delay (%.1fs) before opening %s ..." % (POLITE_DELAY_SEC, urlparse(url).netloc))
    time.sleep(POLITE_DELAY_SEC)
    with sync_playwright() as pw:
        try:
            browser = pw.chromium.launch(headless=args.headless)
        except Exception as e:
            print("Could not start Chromium (%s).\nRun:  playwright install chromium" % str(e).splitlines()[0])
            return 1
        ctx = browser.new_context(user_agent=USER_AGENT, viewport={"width": 1366, "height": 820},
                                  locale="en-IN", bypass_csp=True)
        page = ctx.new_page()
        try:
            page.goto(url, wait_until="domcontentloaded", timeout=45000)
        except Exception as e:
            print("Could not open page: %s" % e)
            browser.close()
            return 1
        live = LivePage(page)
        recs = extract_dom_features(live)
        findings = analyze_records(recs, model, live)
        summary = summarize(findings)
        popup_html = build_popup_html(popup_payload(findings), "live", args.shield_left)
        page.evaluate(popup_js_only(popup_html))
        shot = os.path.abspath(SCREENSHOT_FILE)
        try:
            page.screenshot(path=shot, full_page=False)
        except Exception:
            shot = None
        elapsed = time.time() - t0
        report = write_report(REPORT_FILE, "live", findings, summary, "", "Source: %s" % url, screenshot=os.path.basename(shot) if shot else None)
        print_console(findings, summary, elapsed, "LIVE PAGE  " + _trunc(url, 60), report, shot)
        if not args.no_open:
            webbrowser.open("file:///" + report.replace("\\", "/").lstrip("/"))
        if not args.headless:
            print("Browser window open. Close the window or press Ctrl+C to exit.")
            try:
                page.wait_for_event("close", timeout=0)
            except Exception:
                pass
        browser.close()
    return 0


def run_local(args, model):
    t0 = time.time()
    if args.file:
        path = args.file
        if not os.path.isfile(path):
            print("File not found: %s" % path)
            return 1
        with open(path, "rb") as fh:
            raw = fh.read()
        html_text = raw.decode("utf-8", errors="replace")
        label, base_dir = "SAVED FILE  " + os.path.basename(path), os.path.dirname(os.path.abspath(path))
    else:
        html_text = SAMPLE_HTML
        with open(SAMPLE_FILE, "w", encoding="utf-8") as fh:
            fh.write(SAMPLE_HTML)
        label, base_dir = "BUILT-IN SAMPLE (ShopEase checkout)", os.path.dirname(os.path.abspath(SAMPLE_FILE))
        path = SAMPLE_FILE

    if not HAVE_BS4:
        print("beautifulsoup4 / lxml missing.  Run:  pip install beautifulsoup4 lxml")
        return 1
    src = StaticPage(html_text)
    recs = extract_dom_features(src)
    findings = analyze_records(recs, model, src)
    summary = summarize(findings)
    popup_html = build_popup_html(popup_payload(findings), "report", args.shield_left)
    elapsed = time.time() - t0
    report = write_report(REPORT_FILE, "report", findings, summary, popup_html,
                          "Source: %s" % os.path.basename(path), original_html=html_text, base_dir=base_dir)
    print_console(findings, summary, elapsed, label, report)
    if not args.no_open:
        webbrowser.open("file:///" + report.replace("\\", "/").lstrip("/"))
    return 0


# ==========================================================================
# 15.  MAIN
# ==========================================================================
def main():
    ap = argparse.ArgumentParser(description="Nudge Trace - interpretable dark pattern detection (hybrid DOM + NLP).")
    ap.add_argument("--url", help="analyse a live page with Playwright/Chromium")
    ap.add_argument("--file", help="analyse a locally saved .html page")
    ap.add_argument("--headless", action="store_true", help="run Chromium without a window (--url)")
    ap.add_argument("--selftest", action="store_true", help="print real precision / recall / F1")
    ap.add_argument("--shield-left", action="store_true", help="put the re-open shield button bottom-left")
    ap.add_argument("--render", action="store_true", help="--file: render the saved page in headless Chromium")
    ap.add_argument("--no-open", action="store_true", help="do not auto-open the report")
    ap.add_argument("--serve", action="store_true", help="run local backend API for Chrome extension")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT, help="port for --serve (default: 8765)")
    ap.add_argument("--ext-id", action="append", default=[], help="with --serve: only accept this extension id (repeatable; default: any chrome-extension:// origin)")
    ap.add_argument("--token", default=None, help="with --serve: fixed session token (default: random per start)")
    ap.add_argument("--no-auth", action="store_true", help="with --serve: disable the token check (not recommended)")
    ap.add_argument("--export-extension", nargs="?", const="nudge_trace_extension", help="export Manifest V3 extension folder")
    args = ap.parse_args()

    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    if os.name == "nt":
        os.system("")

    if args.export_extension:
        return export_extension(args.export_extension, args.port)

    if not HAVE_SKLEARN:
        print("scikit-learn / numpy missing. Run: pip install scikit-learn")
        return 1

    if args.selftest:
        return run_selftest()

    model = train_model("lr")

    if args.serve:
        return run_server(args.port, model, token=args.token, allowed_ids=args.ext_id, no_auth=args.no_auth)
    if args.url:
        return run_live(args, model)
    return run_local(args, model)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("\nStopped.")
